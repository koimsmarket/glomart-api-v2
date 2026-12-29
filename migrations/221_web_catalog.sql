CREATE TABLE IF NOT EXISTS gm_web_catalog(
 id uuid PRIMARY KEY, fingerprint text NOT NULL UNIQUE, task jsonb NOT NULL, shops text[] NOT NULL,
 state text NOT NULL DEFAULT 'waiting', worker text, shop text, ticket uuid, lease_until timestamptz,
 attempts integer NOT NULL DEFAULT 0, created timestamptz NOT NULL DEFAULT now(),
 expires timestamptz NOT NULL DEFAULT now()+interval '105 seconds', result jsonb
);
CREATE INDEX IF NOT EXISTS gm_web_catalog_pending ON gm_web_catalog(state,created);
CREATE INDEX IF NOT EXISTS gm_web_catalog_expiry ON gm_web_catalog(expires);
CREATE TABLE IF NOT EXISTS gm_web_catalog_device(
 browser_hash text PRIMARY KEY,shop text NOT NULL,seen timestamptz NOT NULL DEFAULT now()
);
