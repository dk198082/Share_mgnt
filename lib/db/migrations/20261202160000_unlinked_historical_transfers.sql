-- Reviewed: Preserve supplied historical certificate IDs separately from optional application links.
-- Explicitly approved: User chose to allow unlinked history because the Pulley export may omit historical certificates.
-- Existing history is preserved and linked metadata is backfilled; no current ledger tables are changed.
-- Production execution remains a separate authorized Azure release operation.
ALTER TABLE historical_transfers
  ADD COLUMN source_certificate_link_id text REFERENCES certificates(id) ON DELETE RESTRICT,
  ADD COLUMN recipient_certificate_link_id text REFERENCES certificates(id) ON DELETE RESTRICT;

-- Existing history was required to reference both real certificates.
UPDATE historical_transfers SET source_certificate_link_id = source_certificate_id,
  recipient_certificate_link_id = recipient_certificate_id;

-- Accommodate both the reviewed SQL migration and Drizzle-generated FK names.
ALTER TABLE historical_transfers
  DROP CONSTRAINT IF EXISTS historical_transfers_source_certificate_id_fkey,
  DROP CONSTRAINT IF EXISTS historical_transfers_recipient_certificate_id_fkey,
  DROP CONSTRAINT IF EXISTS historical_transfers_source_certificate_id_certificates_id_fk,
  DROP CONSTRAINT IF EXISTS historical_transfers_recipient_certificate_id_certificates_id_fk,
  ALTER COLUMN originator_id DROP NOT NULL,
  ALTER COLUMN recipient_id DROP NOT NULL,
  ALTER COLUMN share_class DROP NOT NULL;
