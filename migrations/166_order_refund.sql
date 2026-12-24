CREATE TABLE IF NOT EXISTS gm_cancel_refund (
 order_no text PRIMARY KEY, member_id text NOT NULL,
 origin text NOT NULL CHECK(origin IN ('GPAY','BANK')),
 method text NOT NULL CHECK(method IN ('BANK','GPAY','NONE')),
 cash bigint NOT NULL CHECK(cash>=0), points bigint NOT NULL CHECK(points>=0),
 deposit bigint NOT NULL CHECK(deposit>=0),
 state text NOT NULL CHECK(state IN ('REVIEW','BANK_PENDING','QUEUED','DONE')),
 request_ref text, attempts integer NOT NULL DEFAULT 0,
 retry_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(origin<>'GPAY' OR method<>'BANK')
);
CREATE TABLE IF NOT EXISTS gm_cancel_bank_proof(
 bank_transaction_id bigint PRIMARY KEY,order_no text NOT NULL REFERENCES gm_cancel_refund(order_no)
);
