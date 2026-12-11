# SECURITY.md — Modelo de Ameaças e Regras do Projeto NEXXO PAY

## 1. Modelo de Ameaças (Resumo)

| Ativo | Ameaça Principal | Mitigação |
|-------|------------------|-----------|
| **Identidade do usuário** | Replay de assinatura SIWE, roubo de sessão | Nonce de uso único (5 min), consumo atômico no banco, JWT com `jti` único, expiração 30 min, validação de `iss`/`aud` |
| **Autorização de gasto** | Frontend autoriza débito sem assinatura da carteira | **Regra inegociável:** JWT só identifica. Todo débito exige assinatura EIP-712 com valor explícito gerada pela carteira do usuário |
| **Chaves privadas** | Vazamento via código, logs, localStorage | App **nunca** solicita, armazena ou processa chaves privadas/seed phrases. Custódia 100% na carteira externa |
| **RPC/Node** | Ponto único de falha, MITM | Fallback de 3 RPCs Polygon com retry (2x) e timeout (8s) |
| **Rate limiting / DoS** | Enumeração de endereços, brute-force de nonce | Sliding window: 10 req/min (auth), 100 req/min (default) por IP |
| **Injeção SQL** | Via parâmetros de query | Template tags `sql\`` do `@neondatabase/serverless` (prepared statements) |
| **XSS / Injeção de conteúdo** | Via mensagens SIWE, dados de usuário | Validação estrita de campos SIWE, `Content-Security-Policy` no frontend, escape em outputs |
| **Dependências vulneráveis** | Supply chain attack | `npm audit --omit=dev` no CI, revisão mensal, `package-lock.json` comitado |
| **Dados sensíveis em logs** | JWT, assinaturas, nonces | Logs estruturados sem dados sensíveis; `authorization` header redactado |

## 2. Regras do Projeto (O que NUNCA fazer)

### 🔴 NUNCA - Autenticação e Sessão
- Aceitar login sem mensagem SIWE gerada pelo servidor (challenge)
- Permitir reuse de nonce (consumo deve ser atômico: `UPDATE ... WHERE consumed_at IS NULL`)
- Emitir JWT sem `jti` único, `iss: nexxo-pay`, `aud: nexxo-pay-frontend`
- Usar algoritmo `none` ou `alg` não validado no JWT
- Estender expiração do JWT além de 30 min sem revisão de segurança
- Logar JWT, nonces, assinaturas ou chaves em qualquer nível de log

### 🔴 NUNCA - Autorização de Gasto
- Permitir que o frontend decida "saldo suficiente" e execute débito
- Executar `sendTransaction`, `writeContract`, `approve`, `transfer` sem assinatura EIP-712 explícita do usuário com o valor
- Armazenar ou transmitir `privateKey`, `mnemonic`, `seed phrase` em qualquer formato
- Hardcodar endereços de contratos ou Chain IDs fora de `src/config/`

### 🔴 NUNCA - Banco de Dados
- Executar SQL bruto com interpolação de strings (sempre usar `sql\`` template tags)
- Rodar migrações não-idempotentes em produção
- Desativar `ON CONFLICT` ou constraints de unicidade em `wallets`, `auth_nonces`

### 🔴 NUNCA - Frontend / Build
- Comitar `bun.lock`, `yarn.lock`, `pnpm-lock.yaml` (apenas `package-lock.json`)
- Incluir segredos (`NEXXO_JWT_SECRET`, `DATABASE_URL`, `WALLETCONNECT_PROJECT_ID`) no código ou no repo
- Desativar `Content-Security-Policy` ou `X-Content-Type-Options: nosniff`
- Usar `eval`, `new Function`, `dangerouslySetInnerHTML` com dados não sanitizados

### 🔴 NUNCA - Dependências
- Atualizar dependências de major version sem testar build + testes + lint
- Ignorar achados `npm audit --omit=dev` high/critical sem plano de mitigação documentado

## 3. Checklist Antes de Dinheiro Real (Produção)

### Infraestrutura e Deploy
- [ ] `DATABASE_URL` aponta para Neon PostgreSQL de produção (não local/dev)
- [ ] `NEXXO_JWT_SECRET` ≥ 32 chars aleatórios, armazenado apenas no secrets manager da Vercel
- [ ] `NEXXO_APP_ORIGIN` = URL exata do frontend de produção (ex: `https://app.nexxo.pay`)
- [ ] `VITE_WALLETCONNECT_PROJECT_ID` válido e configurado no Reown Cloud
- [ ] HTTPS obrigatório (HSTS, certificado válido)
- [ ] Headers de segurança: `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`
- [ ] Rate limiting ativo e monitorado (alertas em picos anômalos)
- [ ] Logs de auditoria (`auth_audit`, `payment_events`) retidos ≥ 1 ano, imutáveis

### Banco de Dados
- [ ] Migrações 0001 e 0002 aplicadas e validadas (rodam 2x sem erro)
- [ ] Índices em `auth_nonces(nonce, address)`, `wallets(chain_id, address)` únicos, `rate_limits(key, window_start)`
- [ ] Backup automático diário + point-in-time recovery testado
- [ ] `auth_nonces` com TTL (limpeza automática de expirados/consumidos)

### Autenticação
- [ ] Challenge SIWE valida: domínio, URI, chainId (137), statement exato, versão "1", nonce, issuedAt ≤ now, expirationTime > now
- [ ] Verify consome nonce atomicamente, valida assinatura via `viem.verifyMessage`, loga em `auth_audit`
- [ ] JWT rejeita: expirado, `aud` errada, `iss` errada, assinatura inválida, `alg: none`, claims obrigatórias ausentes
- [ ] Sessão de 30 min (configurável), refresh requer novo challenge SIWE

### Web3 / Carteira
- [ ] Apenas redes em `src/config/chains.ts` com `enabled: true`
- [ ] Apenas ativos em `src/config/assets.ts` com `enabled: true`
- [ ] RPC Polygon: 3 endpoints com fallback, retry 2x, timeout 8s
- [ ] `PaymentWalletWatcher` cancela cotação em troca de conta/rede no estado `QUOTED`
- [ ] Erros de carteira (ex: código 4001) tratados com mensagem amigável, sem detalhes técnicos

### Pagamentos (quando implementado)
- [ ] Máquina de estados respeita invariante: `REFUNDING` só após falha confirmada de liquidação Pix
- [ ] Timeout de rede/PSP → `PIX_PENDING` (nunca `REFUNDING` automático)
- [ ] Idempotência: `payment_id` único, webhook PSP processado uma vez
- [ ] Valores em centavos (BRL) e unidades atômicas BigInt (cripto) — **zero float**
- [ ] Assinatura EIP-712 com valor explícito para cada débito de token

### Monitoramento e Resposta a Incidentes
- [ ] Alertas: taxa de erro 5xx > 1%, latência p99 > 2s, tentativas de login falhas > 100/min
- [ ] Runbook: rotação de `NEXXO_JWT_SECRET`, revogação de sessões, bloqueio de IP suspeito
- [ ] Contato de segurança: `security@nexxo.pay` (ou equivalente)

## 4. Relato de Vulnerabilidades

Envie relatos para `security@nexxo.pay` (ou abra issue privada no GitHub). Inclua:
- Descrição da vulnerabilidade
- Passos para reproduzir
- Impacto estimado
- Sugestão de mitigação (se houver)

Tempo de resposta alvo: 48h para triagem, 7 dias para correção de severidade alta/crítica.