import { getAddress, isAddress, sha256 } from 'viem';
import { createSiweMessage, generateSiweNonce } from 'viem/siwe';
import { sql } from '../_lib/db.js';
import { badRequest, json } from '../_lib/http.js';
import { withErrorHandler } from '../_lib/handler.js';

const CHAIN_ID = 137;
const STATEMENT = 'Entrar no NEXXO PAY. Esta assinatura não autoriza nenhum pagamento.';
const EXPIRATION_MINUTES = 5;

async function handler(request: Request): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);

  const body = await request.json().catch(() => null);
  const address = body?.address;
  if (typeof address !== 'string' || !isAddress(address)) {
    return badRequest('Endereço de carteira inválido.');
  }

  let normalizedAddress: string;
  try {
    normalizedAddress = getAddress(address);
  } catch {
    return badRequest('Endereço de carteira inválido.');
  }
  const origin = process.env.NEXXO_APP_ORIGIN || new URL(request.url).origin;
  const nonce = generateSiweNonce();
  const now = new Date();
  const expirationTime = new Date(now.getTime() + EXPIRATION_MINUTES * 60_000);

  const siweMessage = createSiweMessage({
    domain: new URL(origin).host,
    uri: origin,
    address: normalizedAddress,
    statement: STATEMENT,
    version: '1',
    chainId: CHAIN_ID,
    nonce,
    issuedAt: now,
    expirationTime,
  });

  const messageString = JSON.stringify(siweMessage);
  const messageHash = await sha256(new TextEncoder().encode(messageString));

  await sql`DELETE FROM auth_nonces WHERE expires_at < now() OR consumed_at IS NOT NULL`;
  await sql`
    INSERT INTO auth_nonces (nonce, address, expires_at, message_hash)
    VALUES (${nonce}, ${normalizedAddress}, ${expirationTime}, ${messageHash})
  `;

  return json({ message: siweMessage, nonce, expiresAt: expirationTime, chainId: CHAIN_ID });
}

export default { fetch: withErrorHandler(handler) };
