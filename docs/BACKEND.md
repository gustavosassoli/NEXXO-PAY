# Backend do NEXXO PAY (MVP)

O frontend nunca deve decidir se um Pix foi pago, nem aceitar um endereço de carteira como identidade sem prova criptográfica. A API usa uma assinatura da carteira para criar uma sessão curta e armazena o estado operacional no PostgreSQL.

## Modelo de Sessão

**A sessão (JWT) só identifica o usuário, nunca autoriza gasto.**  
Qualquer operação que mova ativos (débito de USDC/USDT/ETH) exigirá uma assinatura EIP-712 própria, com o valor explícito, gerada pela carteira do usuário no momento da confirmação do pagamento. O JWT apenas prova "quem é" o usuário autenticado.

- JWT HS256, expiração 7 dias (configurável via `NEXXO_JWT_SECRET`)
- Claims: `sub` (userId), `wallet` (endereço checksum), `iss: nexxo-pay`, `aud: nexxo-pay-frontend`, `jti`, `iat`, `exp`
- Header: `Authorization: Bearer <token>`
- Rate limit no endpoint de verificação: 10 req/min por IP
- Rate limit padrão: 100 req/min por IP

## O que persiste

- `users` e `wallets`: a identidade é vinculada ao endereço Polygon, não ao e-mail declarado pelo navegador;
- `auth_nonces`: desafios de uso único e curta duração (5 min) para evitar replay;
- `payments` e `payment_events`: histórico/auditoria da máquina de estados;
- `asset_positions`: cache de saldos observados. O débito só pode usar saldo confirmado on-chain;
- `rate_limits`: janela deslizante para proteção contra abuso;
- `auth_audit`: log de tentativas de login (sucesso/falha) com IP e user-agent;
- `schema_migrations`: controle de migrações idempotentes aplicadas.

## Provisionamento

1. Crie um banco PostgreSQL no Neon e guarde a URL em `DATABASE_URL` na Vercel.
2. Execute `db/schema.sql` no console SQL do banco (migrações 0001 e 0002 são idempotentes e podem ser rodadas múltiplas vezes sem erro).
3. Gere um segredo aleatório de pelo menos 32 caracteres para `NEXXO_JWT_SECRET`.
4. Defina `NEXXO_APP_ORIGIN` como a URL final do app.
5. Faça deploy e valide `GET /api/health`.

## Endpoints

| Método | Rota | Finalidade | Rate Limit |
| --- | --- | --- | --- |
| POST | `/api/auth/challenge` | Cria mensagem SIWE e nonce para assinatura da carteira. | 10 req/min |
| POST | `/api/auth/verify` | Valida a assinatura SIWE, cria/recupera o usuário e retorna sessão JWT. | 10 req/min |
| GET | `/api/me/overview` | Retorna perfil, posições já indexadas e histórico do usuário autenticado. | 100 req/min |
| GET | `/api/health` | Verificação de disponibilidade sem dados sensíveis. | 100 req/min |

### Detalhes dos Endpoints

#### POST /api/auth/challenge
**Body:** `{ "address": "0x..." }`  
**Validações:** endereço checksum válido, método POST obrigatório.  
**Resposta 200:** `{ "message": "...", "nonce": "...", "expiresAt": "..." }`  
**Resposta 400:** `{ "error": "Endereço de carteira inválido." }`  
**Resposta 405:** `{ "error": "Método não permitido." }`

#### POST /api/auth/verify
**Body:** `{ "message": "...", "signature": "0x...", "address": "0x..." }`  
**Validações:**  
- Mensagem SIWE com domínio, URI, chainId (137), statement, versão, nonce, issuedAt, expirationTime corretos
- Nonce não consumido, não expirado, pertence ao endereço
- Assinatura válida para o endereço (via `viem.verifyMessage`)
- Endereço na mensagem confere com o assinado
**Resposta 200:** `{ "token": "eyJ...", "expiresIn": 1800 }`  
**Resposta 400:** `{ "error": "Nonce inválido, já consumido ou expirado." }` / `{ "error": "Assinatura inválida." }` / `{ "error": "Mensagem SIWE expirada." }`  
**Resposta 401:** `{ "error": "Assinatura inválida." }`

#### GET /api/me/overview
**Header:** `Authorization: Bearer <jwt>`  
**Validações:** JWT válido, não expirado, issuer/audience corretos, claims obrigatórias presentes.  
**Resposta 200:** `{ "profile": { "id": "...", "display_name": null, "wallet_address": "0x..." }, "positions": [...], "activities": [...] }`  
**Resposta 401:** `{ "error": "Token expirado." }` / `{ "error": "Audience inválida." }` / `{ "error": "Issuer inválido." }` / `{ "error": "Assinatura do token inválida." }` / `{ "error": "Algoritmo não permitido." }` / `{ "error": "Sessão inválida ou expirada." }`

#### GET /api/health
**Resposta 200:** `{ "status": "ok", "timestamp": "..." }`

## Próximas integrações obrigatórias

1. O cliente assina o challenge com a carteira e envia o JWT em `Authorization: Bearer`.
2. Um indexador consulta USDC, USDT e ETH de cada carteira e atualiza `asset_positions`.
3. O `PaymentService` passa a criar e acompanhar pagamentos pela API; o PSP só é chamado após a confirmação on-chain.
4. Relatórios são gerados a partir de `payments` e `payment_events`, não de dados da interface.