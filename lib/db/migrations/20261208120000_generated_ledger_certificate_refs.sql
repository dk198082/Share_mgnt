-- Reviewed: Add generated ledger certificate references and relax transfer_ledger_integrity to allow unbackfilled link columns.
-- Explicitly approved: User approved syncing Shareholdermanagement with the current share_transfers schema.
-- Existing rows and certificate references are preserved without requiring data backfills.
ALTER TABLE share_transfers
  ADD COLUMN ledger_source_certificate_id text GENERATED ALWAYS AS (CASE WHEN record_kind = 'ledger' THEN source_certificate_id ELSE NULL END) STORED REFERENCES certificates(id) ON DELETE RESTRICT,
  ADD COLUMN ledger_recipient_certificate_id text GENERATED ALWAYS AS (CASE WHEN record_kind = 'ledger' THEN recipient_certificate_id ELSE NULL END) STORED REFERENCES certificates(id) ON DELETE RESTRICT;
ALTER TABLE share_transfers
  DROP CONSTRAINT transfer_ledger_integrity,
  ADD CONSTRAINT transfer_ledger_integrity CHECK (record_kind <> 'ledger' OR (
    originator_id IS NOT NULL AND recipient_id IS NOT NULL AND originator_id <> recipient_id
    AND share_class IN ('Common', 'Preferred') AND share_class IS NOT NULL
    AND (source_certificate_link_id IS NULL OR source_certificate_link_id = source_certificate_id)
    AND (recipient_certificate_link_id IS NULL OR recipient_certificate_link_id = recipient_certificate_id)));
