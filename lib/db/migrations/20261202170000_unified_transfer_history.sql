-- Reviewed: Consolidate imported evidence into the original share_transfers table.
-- Explicitly approved: User chose one transfer table and view; preserve all rows and live-transfer safeguards.
-- No holdings, certificate quantities, counters, approvals or historical actor records are changed.
-- Apply only through the separately authorized Azure release process.
ALTER TABLE share_transfers
  ADD COLUMN record_kind text NOT NULL DEFAULT 'ledger',
  ADD COLUMN source_certificate_link_id text REFERENCES certificates(id) ON DELETE RESTRICT,
  ADD COLUMN recipient_certificate_link_id text REFERENCES certificates(id) ON DELETE RESTRICT,
  ADD COLUMN legacy_transfer_id text UNIQUE,
  ADD COLUMN import_run_id text REFERENCES legacy_import_runs(id) ON DELETE RESTRICT,
  ADD COLUMN source_filename text,
  ADD COLUMN imported_by_name text,
  ADD COLUMN evidence_reference text NOT NULL DEFAULT '',
  ADD COLUMN group_id text NOT NULL DEFAULT '';
UPDATE share_transfers SET source_certificate_link_id = source_certificate_id,
  recipient_certificate_link_id = recipient_certificate_id;
ALTER TABLE share_transfers
  DROP CONSTRAINT IF EXISTS share_transfers_source_certificate_id_fkey,
  DROP CONSTRAINT IF EXISTS share_transfers_recipient_certificate_id_fkey,
  DROP CONSTRAINT IF EXISTS share_transfers_source_certificate_id_certificates_id_fk,
  DROP CONSTRAINT IF EXISTS share_transfers_recipient_certificate_id_certificates_id_fk,
  DROP CONSTRAINT IF EXISTS share_transfers_recipient_certificate_id_unique,
  DROP CONSTRAINT IF EXISTS share_transfers_recipient_certificate_id_key,
  DROP CONSTRAINT transfer_different_owners,
  ALTER COLUMN originator_id DROP NOT NULL,
  ALTER COLUMN recipient_id DROP NOT NULL,
  ALTER COLUMN share_class DROP NOT NULL,
  ADD CONSTRAINT transfer_record_kind CHECK (record_kind IN ('ledger', 'imported')),
  ADD CONSTRAINT transfer_ledger_integrity CHECK (record_kind <> 'ledger' OR (
    originator_id IS NOT NULL AND recipient_id IS NOT NULL AND originator_id <> recipient_id
    AND share_class IS NOT NULL AND share_class IN ('Common', 'Preferred')
    AND source_certificate_link_id IS NOT NULL AND source_certificate_link_id = source_certificate_id
    AND recipient_certificate_link_id IS NOT NULL AND recipient_certificate_link_id = recipient_certificate_id)),
  ADD CONSTRAINT transfer_import_integrity CHECK (record_kind <> 'imported' OR (
    legacy_transfer_id IS NOT NULL AND import_run_id IS NOT NULL AND source_filename IS NOT NULL
    AND imported_by_name IS NOT NULL AND source_certificate_id <> recipient_certificate_id));
CREATE UNIQUE INDEX transfer_ledger_recipient_unique ON share_transfers(recipient_certificate_id) WHERE record_kind = 'ledger';

INSERT INTO share_transfers (
  id, record_kind, source_certificate_id, recipient_certificate_id, source_certificate_link_id, recipient_certificate_link_id,
  originator_id, recipient_id, originator_name, recipient_name, share_class, quantity, transfer_date, reason,
  legacy_transfer_id, import_run_id, source_filename, imported_by_name, evidence_reference, group_id,
  request_id, request_fingerprint, recorded_by, created_at
)
SELECT id, 'imported', source_certificate_id, recipient_certificate_id, source_certificate_link_id, recipient_certificate_link_id,
  originator_id, recipient_id, sender_name, recipient_name, share_class, quantity, transfer_date, reason,
  legacy_transfer_id, run_id, source_filename, imported_by_name, evidence_reference, group_id,
  'history-migrated:' || id, fingerprint, imported_by, imported_at
FROM historical_transfers;

-- Verify every source field, including IDs and attribution, before retiring the old table.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM historical_transfers h LEFT JOIN share_transfers t ON t.id = h.id
    WHERE t.id IS NULL OR t.record_kind <> 'imported' OR
      jsonb_build_array(t.source_certificate_id, t.recipient_certificate_id, t.source_certificate_link_id,
        t.recipient_certificate_link_id, t.originator_id, t.recipient_id, t.originator_name, t.recipient_name,
        t.share_class, t.quantity, t.transfer_date, t.reason, t.legacy_transfer_id, t.import_run_id,
        t.source_filename, t.imported_by_name, t.evidence_reference, t.group_id, t.request_fingerprint, t.recorded_by, t.created_at)
      IS DISTINCT FROM jsonb_build_array(h.source_certificate_id, h.recipient_certificate_id, h.source_certificate_link_id,
        h.recipient_certificate_link_id, h.originator_id, h.recipient_id, h.sender_name, h.recipient_name,
        h.share_class, h.quantity, h.transfer_date, h.reason, h.legacy_transfer_id, h.run_id,
        h.source_filename, h.imported_by_name, h.evidence_reference, h.group_id, h.fingerprint, h.imported_by, h.imported_at)
  ) THEN RAISE EXCEPTION 'Unified history verification failed; no source history may be dropped'; END IF;
END $$;
DROP TABLE historical_transfers;
