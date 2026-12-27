BEGIN;
CREATE TABLE IF NOT EXISTS gm_dispatch_payment (
 shop text PRIMARY KEY,card_profile bigint REFERENCES gm_dispatch_profile(id),issuer text,last4 text,
 money_profile bigint REFERENCES gm_dispatch_profile(id),preferred text,
 revision bigint NOT NULL DEFAULT 1,
 CHECK ((card_profile IS NULL AND issuer IS NULL AND last4 IS NULL) OR
 (card_profile IS NOT NULL AND issuer IS NOT NULL AND last4 IS NOT NULL AND last4 ~ '^[0-9]{4}$')),
 CHECK ((preferred IS NULL AND card_profile IS NULL AND money_profile IS NULL) OR
 (preferred IS NOT NULL AND ((preferred='CARD' AND card_profile IS NOT NULL) OR (preferred='MONEY' AND money_profile IS NOT NULL))))
);
CREATE TABLE IF NOT EXISTS gm_dispatch_card_tax (
 job_id bigint PRIMARY KEY REFERENCES gm_dispatch_job(id), vendor_no text UNIQUE NOT NULL,
 taxable bigint NOT NULL CHECK(taxable>=0),non_taxable bigint NOT NULL CHECK(non_taxable>=0),
 vat bigint NOT NULL CHECK(vat>=0),total bigint NOT NULL CHECK(total>0 AND total=taxable+non_taxable+vat),
 recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gm_dispatch_certificate (
 shop text NOT NULL, owner_id text NOT NULL, registration text NOT NULL CHECK(registration ~ '^[0-9]{10}$'),
 revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (shop,owner_id)
);
COMMIT;
