-- A sale stays with its original seller. HQ allocates one operator per supplier work item.
CREATE TABLE IF NOT EXISTS gm_dispatch_assignment(
 work_id bigint PRIMARY KEY REFERENCES gm_auto_order_work(work_id),
 member_id text NOT NULL REFERENCES gm_dispatch_grant(member_id),
 shop text NOT NULL, assigned_by text NOT NULL, assigned_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gm_dispatch_assignment_owner ON gm_dispatch_assignment(member_id,shop);
