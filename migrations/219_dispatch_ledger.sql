BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE IF NOT EXISTS gm_dispatch_wallet(
 id bigserial PRIMARY KEY,shop text NOT NULL,member_id text NOT NULL,login text NOT NULL,
 balance bigint CHECK(balance>=0),checked_at timestamptz, UNIQUE(shop,member_id,login)
);
CREATE TABLE IF NOT EXISTS gm_dispatch_tx(
 wallet bigint NOT NULL REFERENCES gm_dispatch_wallet, fingerprint text NOT NULL,
 occurred timestamp NOT NULL, method text NOT NULL CHECK(method IN ('MONEY','TRANSFER','CARD')),
 kind text NOT NULL CHECK(kind IN ('TOPUP','WITHDRAW','PAY','REFUND','CANCEL')),
 delta bigint NOT NULL CHECK(delta<>0),remaining bigint CHECK(remaining>=0),vendor text,
 profile_id bigint NOT NULL REFERENCES gm_dispatch_profile,position int NOT NULL,
 PRIMARY KEY(wallet,fingerprint)
);
CREATE INDEX IF NOT EXISTS gm_tx_time ON gm_dispatch_tx(wallet,occurred DESC,position);
CREATE INDEX IF NOT EXISTS gm_tx_vendor ON gm_dispatch_tx(wallet,vendor);
COMMIT;
