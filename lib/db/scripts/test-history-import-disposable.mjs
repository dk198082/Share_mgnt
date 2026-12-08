import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import * as definitions from "../src/schema/index.ts";
import { startDisposablePostgres } from "./test-support/disposable-postgres.mjs";
import { originalShareTransfers } from "./test-support/original-transfer-schema.ts";

// Never accepts a database URL or inherits the application's credentials.
const postgres = await startDisposablePostgres();
try {
  const client = await postgres.connect("migration_test_history_import");
  await client.query("SET search_path TO public");
  const baseline = { ...definitions, shareTransfersTable: originalShareTransfers };
  for (const statement of await generateMigration(generateDrizzleJson({}), generateDrizzleJson(baseline))) await client.query(statement);
  // Exercise the exact reviewed Azure release SQL, not just a schema push.
  await client.query(await readFile(new URL("../migrations/20261202120000_historical_transfers.sql", import.meta.url), "utf8"));
  // An existing committed row must survive the reference relaxation unchanged.
  await client.query(`
    INSERT INTO shareholders (id, data) VALUES ('migration-fixture-owner', '{"name":"Fictional migration owner"}');
    INSERT INTO certificates (id, sequence_number, shareholder_id, share_class, quantity, issue_date, vesting_schedule, request_id, issued_by)
      VALUES ('C-9000', 9000, 'migration-fixture-owner', 'Common', 2.5, '1940-01-01', 'None', 'migration-fixture-9000', 'fictional'),
             ('C-9001', 9001, 'migration-fixture-owner', 'Common', 2.5, '1941-01-01', 'None', 'migration-fixture-9001', 'fictional');
    INSERT INTO legacy_import_runs (id, fingerprint, status, operator_id, operator_name, payload, report)
      VALUES ('migration-fixture-run', 'migration-fixture-fingerprint', 'committed', 'fictional', 'Fictional operator', '{}', '{}');
    INSERT INTO historical_transfers (id, legacy_transfer_id, fingerprint, source_certificate_id, recipient_certificate_id,
      originator_id, recipient_id, sender_name, recipient_name, share_class, quantity, transfer_date,
      run_id, source_filename, imported_by, imported_by_name)
      VALUES ('migration-fixture-history', 'migration-fixture-legacy-id', 'fictional-fingerprint', 'C-9000', 'C-9001',
      'migration-fixture-owner', 'migration-fixture-owner', 'Fictional migration owner', 'Fictional migration owner',
      'Common', 2.5, '1941-01-01', 'migration-fixture-run', 'fictional.csv', 'fictional', 'Fictional operator');
  `);
  const oldRecord = (await client.query("SELECT * FROM historical_transfers WHERE id = 'migration-fixture-history'")).rows[0];
  await client.query(await readFile(new URL("../migrations/20261202160000_unlinked_historical_transfers.sql", import.meta.url), "utf8"));
  const { source_certificate_link_id, recipient_certificate_link_id, ...preserved } =
    (await client.query("SELECT * FROM historical_transfers WHERE id = 'migration-fixture-history'")).rows[0];
  assert.deepEqual(preserved, oldRecord);
  assert.equal(source_certificate_link_id, "C-9000"); assert.equal(recipient_certificate_link_id, "C-9001");
  await client.query(`
    INSERT INTO shareholders (id, data) VALUES ('migration-fixture-recipient', '{"name":"Fictional migration recipient"}');
    INSERT INTO certificates (id, sequence_number, shareholder_id, share_class, quantity, issue_date, vesting_schedule, request_id, issued_by)
      VALUES ('C-9002', 9002, 'migration-fixture-recipient', 'Common', 1, '1942-01-01', 'None', 'migration-fixture-9002', 'fictional');
    INSERT INTO share_transfers (id, source_certificate_id, recipient_certificate_id, originator_id, recipient_id,
      originator_name, recipient_name, share_class, quantity, transfer_date, request_id, request_fingerprint, recorded_by)
      VALUES ('migration-fixture-ledger', 'C-9000', 'C-9002', 'migration-fixture-owner', 'migration-fixture-recipient',
      'Fictional migration owner', 'Fictional migration recipient', 'Common', 1, '1942-01-01',
      'migration-fixture-ledger-request', 'fictional-ledger-fingerprint', 'fictional-original-actor');
  `);
  const oldLedger = (await client.query("SELECT * FROM share_transfers WHERE id = 'migration-fixture-ledger'")).rows[0];
  await client.query(await readFile(new URL("../migrations/20261202170000_unified_transfer_history.sql", import.meta.url), "utf8"));
  const ledger = (await client.query("SELECT * FROM share_transfers WHERE id = 'migration-fixture-ledger'")).rows[0];
  for (const key of Object.keys(oldLedger)) assert.deepEqual(ledger[key], oldLedger[key], `Original ledger field ${key} must remain unchanged`);
  assert.equal(ledger.record_kind, "ledger"); assert.equal(ledger.source_certificate_link_id, "C-9000");
  assert.equal(ledger.recipient_certificate_link_id, "C-9002");
  const moved = (await client.query("SELECT * FROM share_transfers WHERE id = 'migration-fixture-history'")).rows[0];
  assert.equal(moved.record_kind, "imported"); assert.equal(moved.originator_name, oldRecord.sender_name);
  assert.equal(moved.quantity, oldRecord.quantity); assert.equal(moved.created_at.toISOString(), oldRecord.imported_at.toISOString());
  assert.equal(moved.request_fingerprint, oldRecord.fingerprint); assert.equal(moved.recorded_by, oldRecord.imported_by);
  assert.equal((await client.query("SELECT to_regclass('public.historical_transfers') AS old_table")).rows[0].old_table, null);
  // Separately exercise the schema-only Publish path. Reviewed SQL above has
  // an UPDATE backfill; Publish's schema diff intentionally does not.
  // This reset is confined to the private cluster created by this runner.
  await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  for (const statement of await generateMigration(generateDrizzleJson({}), generateDrizzleJson(baseline))) await client.query(statement);
  await client.query(`
    INSERT INTO shareholders (id, data) VALUES
      ('publish-sender', '{"name":"Fictional sender"}'),
      ('publish-recipient', '{"name":"Fictional recipient"}');
    INSERT INTO certificates (id, sequence_number, shareholder_id, share_class, quantity, issue_date,
      vesting_schedule, request_id, issued_by)
    SELECT 'C-' || n, n, CASE WHEN n = 9100 THEN 'publish-sender' ELSE 'publish-recipient' END,
      'Common', 1, '1942-01-01', 'None', 'publish-certificate-' || n, 'fictional'
    FROM generate_series(9100, 9112) AS n;
    INSERT INTO share_transfers (id, source_certificate_id, recipient_certificate_id, originator_id, recipient_id,
      originator_name, recipient_name, share_class, quantity, transfer_date, request_id, request_fingerprint, recorded_by)
    SELECT 'publish-transfer-' || n, 'C-9100', 'C-' || n, 'publish-sender', 'publish-recipient',
      'Fictional sender', 'Fictional recipient', 'Common', 1, '1942-01-01',
      'publish-request-' || n, 'fictional-fingerprint-' || n, 'fictional-original-actor'
    FROM generate_series(9101, 9112) AS n;
  `);
  const beforePublish = (await client.query("SELECT * FROM share_transfers ORDER BY id")).rows;
  const publishStatements = await generateMigration(generateDrizzleJson(baseline), generateDrizzleJson(definitions));
  assert.ok(publishStatements.some(s => s.includes("GENERATED ALWAYS AS")), "Publish must calculate ledger references");
  assert.ok(publishStatements.every(s => !/^\s*(UPDATE|DELETE|TRUNCATE)\b/i.test(s)), "No data backfill or deletion required");
  await client.query("BEGIN");
  for (const statement of publishStatements) await client.query(statement);
  await client.query("COMMIT");
  const afterPublish = (await client.query("SELECT * FROM share_transfers ORDER BY id")).rows;
  assert.equal(afterPublish.length, 12);
  for (const [i, row] of afterPublish.entries()) {
    for (const key of Object.keys(beforePublish[i])) assert.deepEqual(row[key], beforePublish[i][key], `Publish preserves ${key}`);
    assert.equal(row.source_certificate_link_id, null);
    assert.equal(row.recipient_certificate_link_id, null);
    assert.equal(row.ledger_source_certificate_id, row.source_certificate_id);
    assert.equal(row.ledger_recipient_certificate_id, row.recipient_certificate_id);
  }
  console.log("Schema-only Publish regression passed: 12 original transfers preserved without a backfill.");
  await client.end();
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [
    "--import", "tsx", "--test", "--test-concurrency=1", "src/lib/history-import/import.test.ts",
  ], {
    cwd: new URL("../../../artifacts/api-server/", import.meta.url),
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "development",
      DATABASE_PROVIDER: "replit", HISTORY_IMPORT_TEST_CLUSTER: "owned-disposable",
      DATABASE_URL: `postgresql://migration_test_admin@localhost/fictional_migration_test?host=${encodeURIComponent(postgres.directory)}&sslmode=disable`,
    }, timeout: 120000, maxBuffer: 2 * 1024 * 1024,
  });
  process.stdout.write(stdout); process.stderr.write(stderr);
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout);
  if (error.stderr) process.stderr.write(error.stderr);
  throw error;
} finally { await postgres.close(); }
