-- NEXXO PAY — Migração 0001: Schema inicial (idempotente)
-- Seguro para rodar em banco já criado com db/schema.sql
-- Cada bloco usa DO $$ ... EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 1) Extensão pgcrypto
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 2) Tabela users
DO $$ BEGIN
  CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    display_name TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
EXCEPTION WHEN duplicate_table THEN NULL; END $$;

-- 3) Tabela wallets
DO $$ BEGIN
  CREATE TABLE wallets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    address TEXT NOT NULL,
    chain_id INTEGER NOT NULL,
    is_primary BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (chain_id, address)
  );
EXCEPTION WHEN duplicate_table THEN NULL; END $$;

-- 4) Índice único: uma primary wallet por usuário
DO $$ BEGIN
  CREATE UNIQUE INDEX wallets_one_primary_per_user
    ON wallets (user_id) WHERE is_primary;
EXCEPTION WHEN duplicate_index THEN NULL; END $$;

-- 5) Tabela auth_nonces
DO $$ BEGIN
  CREATE TABLE auth_nonces (
    nonce TEXT PRIMARY KEY,
    address TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
EXCEPTION WHEN duplicate_table THEN NULL; END $$;

-- 6) Tipo payment_status
DO $$ BEGIN
  CREATE TYPE payment_status AS ENUM (
    'CREATED', 'QUOTED', 'AWAITING_CRYPTO', 'CRYPTO_CONFIRMED',
    'PAYING_PIX', 'PIX_PENDING', 'COMPLETED', 'REFUNDING',
    'REFUNDED', 'EXPIRED', 'FAILED'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 7) Tabela payments
DO $$ BEGIN
  CREATE TABLE payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    wallet_id UUID NOT NULL REFERENCES wallets(id),
    idempotency_key TEXT NOT NULL UNIQUE,
    status payment_status NOT NULL,
    asset_symbol TEXT NOT NULL,
    asset_decimals SMALLINT NOT NULL,
    asset_amount NUMERIC(78, 0) NOT NULL,
    pix_amount_cents BIGINT NOT NULL,
    fee_amount_cents BIGINT NOT NULL DEFAULT 0,
    pix_txid TEXT,
    pix_end_to_end_id TEXT,
    crypto_tx_hash TEXT,
    merchant_name TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
EXCEPTION WHEN duplicate_table THEN NULL; END $$;

-- 8) Tabela payment_events
DO $$ BEGIN
  CREATE TABLE payment_events (
    id BIGSERIAL PRIMARY KEY,
    payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
    status payment_status NOT NULL,
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
EXCEPTION WHEN duplicate_table THEN NULL; END $$;

-- 9) Tabela asset_positions
DO $$ BEGIN
  CREATE TABLE asset_positions (
    wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
    chain_id INTEGER NOT NULL,
    asset_symbol TEXT NOT NULL,
    decimals SMALLINT NOT NULL,
    amount NUMERIC(78, 0) NOT NULL,
    block_number BIGINT,
    observed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (wallet_id, chain_id, asset_symbol)
  );
EXCEPTION WHEN duplicate_table THEN NULL; END $$;

-- 10) Índices
DO $$ BEGIN
  CREATE INDEX payments_user_created_idx ON payments (user_id, created_at DESC);
EXCEPTION WHEN duplicate_index THEN NULL; END $$;

DO $$ BEGIN
  CREATE INDEX payment_events_payment_idx ON payment_events (payment_id, created_at);
EXCEPTION WHEN duplicate_index THEN NULL; END $$;