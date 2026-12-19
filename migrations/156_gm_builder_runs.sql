-- Apply once, before the new Builder. No DDL on request paths.
CREATE TABLE IF NOT EXISTS public.builder_run_tickets (
  token_hash text PRIMARY KEY,
  scope jsonb NOT NULL,
  batch jsonb NOT NULL DEFAULT '[]'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_used timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.builder_run_tickets FROM PUBLIC;
CREATE INDEX IF NOT EXISTS builder_run_tickets_last_used ON public.builder_run_tickets(last_used);
