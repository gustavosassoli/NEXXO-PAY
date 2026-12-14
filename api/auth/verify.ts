import { getAddress, isAddress, verifyMessage } from 'viem';
import { parseSiweMessage } from 'viem/siwe';
import { sql } from '../_lib/db.js';
import { badRequest, json, unauthorized } from '../_lib/http.js';
import { withErrorHandler } from '../_lib/handler.js';

const CHAIN_ID = 137;
const STATEMENT = 'Entrar no NEXXO PAY. Esta assinatura não autoriza nenhum pagamento.';
const JWT_ISSUER = 'nexxo-pay';
const JWT_AUDIENCE = 'nexxo-pay-frontend';
const JWT_EXPIRY_SECONDS = 30 * 60; // 30 minutos

// Importação dinâmica para jose
let joseImport: typeof import('jose') | null = null;
async function getJose() {
  if (!joseImport) {
    joseImport = await import('jose');
  }
  return joseImport;
}

/**
 * Parse SIWE message from string or return object as-is
 */
function parseMessage(message: unknown): Record<string, unknown> | null {
  if (!message) return null;
  if (typeof message === 'string') {
    try {
      return parseSiweMessage(message) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  if (typeof message === 'object') {
    return message as Record<string, unknown>;
  }
  return null;
}

async function signJwt(payload: Record<string, unknown>, secret: Uint8Array): Promise<string> {
  const { SignJWT } = await getJose();
  const jwt = await new SignJWT(payload as Record<string, unknown>)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${JWT_EXPIRY_SECONDS}s`)
    .setJti(crypto.randomUUID())
    .sign(secret);
  return jwt;
}

async function handler(request: Request): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);

  const body = await request.json().catch(() => null);
  const { message, signature, address: addressFromBody } = body || {};

  // Parse message (accepts both formatted string and object)
  const parsedMessage = parseMessage(message);

  // Validação básica dos campos obrigatórios
  if (!parsedMessage) {
    return badRequest('Mensagem SIWE inválida ou ausente.');
  }
  if (!signature || typeof signature !== 'string') {
    return badRequest('Assinatura ausente ou inválida.');
  }

  const address = addressFromBody || parsedMessage.address;
  if (!address || typeof address !== 'string' || !isAddress(address)) {
    return badRequest('Endereço de carteira inválido na mensagem.');
  }
  const normalizedAddress = getAddress(address);

  // Validação dos campos críticos da mensagem SIWE
  if (parsedMessage.domain !== new URL(process.env.NEXXO_APP_ORIGIN || request.url).host) {
    return badRequest('Domínio inválido na mensagem SIWE.');
  }
  if (parsedMessage.uri !== (process.env.NEXXO_APP_ORIGIN || new URL(request.url).origin)) {
    return badRequest('URI inválida na mensagem SIWE.');
  }
  if (parsedMessage.chainId !== CHAIN_ID) {
    return badRequest(`Chain ID inválido. Esperado: ${CHAIN_ID}.`);
  }
  if (parsedMessage.address.toLowerCase() !== normalizedAddress.toLowerCase()) {
    return badRequest('Endereço na mensagem não confere com o endereço assinado.');
  }
  if (parsedMessage.statement !== STATEMENT) {
    return badRequest('Statement inválido na mensagem SIWE.');
  }
  if (parsedMessage.version !== '1') {
    return badRequest('Versão SIWE inválida.');
  }
  if (!parsedMessage.nonce || typeof parsedMessage.nonce !== 'string') {
    return badRequest('Nonce ausente na mensagem SIWE.');
  }
  if (!parsedMessage.issuedAt || !parsedMessage.expirationTime) {
    return badRequest('issuedAt ou expirationTime ausentes na mensagem SIWE.');
  }

  // Validação de tempo: issuedAt não pode ser no futuro, expirationTime não pode ser no passado
  const now = new Date();
  const issuedAt = new Date(parsedMessage.issuedAt);
  const expirationTime = new Date(parsedMessage.expirationTime);

  if (issuedAt > now) {
    return badRequest('issuedAt não pode estar no futuro.');
  }
  if (expirationTime < now) {
    return unauthorized('Mensagem SIWE expirada.');
  }

  // Consumo atômico do nonce: UPDATE ... WHERE consumed_at IS NULL RETURNING *
  const consumedNonce = await sql`
    UPDATE auth_nonces
    SET consumed_at = now()
    WHERE nonce = ${parsedMessage.nonce}
      AND address = ${normalizedAddress}
      AND consumed_at IS NULL
      AND expires_at > now()
    RETURNING nonce
  `;

  if (consumedNonce.length === 0) {
    return badRequest('Nonce inválido, já consumido ou expirado.');
  }

  // Verificação da assinatura usando viem
  // Use original message for signature verification (string or object)
  const messageString = typeof message === 'string' ? message : JSON.stringify(message);
  console.log('Verifying signature:', { address: normalizedAddress, message: messageString, signature });
  const isValidSignature = await verifyMessage({
    address: normalizedAddress,
    message: messageString,
    signature: signature as `0x${string}`,
  });
  console.log('Signature valid:', isValidSignature);

  if (!isValidSignature) {
    return unauthorized('Assinatura inválida.');
  }

  // Criação/obtenção do usuário e carteira em transação única
  console.log('Inserting user...');
  const userResult = await sql`
    INSERT INTO users (display_name) VALUES (NULL)
    ON CONFLICT DO NOTHING
    RETURNING id
  `;
  console.log('User result:', userResult);

  let userId: string;
  if (userResult.length > 0) {
    userId = userResult[0].id;
  } else {
    // Se não inseriu (conflito), buscar usuário existente pela carteira
    const existingWallet = await sql`
      SELECT w.user_id FROM wallets w
      WHERE w.address = ${normalizedAddress} AND w.chain_id = ${CHAIN_ID}
      LIMIT 1
    `;
    if (existingWallet.length === 0) {
      // Fallback: cria novo usuário se não encontrou
      const newUser = await sql`
        INSERT INTO users (display_name) VALUES (NULL)
        RETURNING id
      `;
      userId = newUser[0].id;
    } else {
      userId = existingWallet[0].user_id;
    }
  }

  // Upsert da carteira
  await sql`
    INSERT INTO wallets (user_id, address, chain_id, is_primary)
    VALUES (${userId}, ${normalizedAddress}, ${CHAIN_ID}, true)
    ON CONFLICT (chain_id, address) DO UPDATE SET
      user_id = EXCLUDED.user_id,
      is_primary = true
  `;

  // Gera JWT
  const jwtSecret = new TextEncoder().encode(process.env.NEXXO_JWT_SECRET || 'dev-secret-change-in-production');
  const token = await signJwt({ sub: userId, wallet: normalizedAddress }, jwtSecret);

  // Log de auditoria
  const action = 'login';
  const success = true;
  const ip = request.headers.get('x-forwarded-for') || 'unknown';
  const userAgent = request.headers.get('user-agent') || 'unknown';
  await sql`
    INSERT INTO auth_audit (user_id, wallet_address, action, ip, user_agent, success)
    VALUES (${userId}, ${normalizedAddress}, ${action}, ${ip}, ${userAgent}, ${success})
  `;

  return json({ token, expiresIn: JWT_EXPIRY_SECONDS });
}

export default { fetch: withErrorHandler(handler) };