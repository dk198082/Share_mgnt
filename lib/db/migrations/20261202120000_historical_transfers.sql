-- Reviewed: Additive history-only storage matching the historical transfer import schema.
-- Production execution remains a separate authorized Azure release operation.
-- No changes to existing balances, certificates or counters.
CREATE TABLE historical_transfers (
  id text PRIMARY KEY,
  legacy_transfer_id text NOT NULL UNIQUE,
  fingerprint text NOT NULL,
  source_certificate_id text NOT NULL REFERENCES certificates(id) ON DELETE RESTRICT,
  recipient_certificate_id text NOT NULL REFERENCES certificates(id) ON DELETE RESTRICT,
  originator_id text NOT NULL REFERENCES shareholders(id) ON DELETE RESTRICT,
  recipient_id text NOT NULL REFERENCES shareholders(id) ON DELETE RESTRICT,
  sender_name text NOT NULL,
  recipient_name text NOT NULL,
  share_class text NOT NULL,
  quantity numeric(15,2) NOT NULL,
  transfer_date date NOT NULL,
  reason text NOT NULL DEFAULT '',
  evidence_reference text NOT NULL DEFAULT '',
  group_id text NOT NULL DEFAULT '',
  run_id text NOT NULL REFERENCES legacy_import_runs(id) ON DELETE RESTRICT,
  source_filename text NOT NULL,
  imported_by text NOT NULL,
  imported_by_name text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT historical_transfer_positive_quantity CHECK (quantity > 0 AND quantity <= 1000000000000),
  CONSTRAINT historical_transfer_different_certificates CHECK (source_certificate_id <> recipient_certificate_id),
  CONSTRAINT historical_transfer_class CHECK (share_class IN ('Common', 'Preferred'))
);
CREATE INDEX historical_transfer_originator_index ON historical_transfers(originator_id);
CREATE INDEX historical_transfer_recipient_index ON historical_transfers(recipient_id);
CREATE INDEX historical_transfer_date_index ON historical_transfers(transfer_date);
