import assert from "node:assert/strict";
import { beforeEach, after, test } from "node:test";
import ExcelJS from "exceljs";
import express from "express";
import request from "supertest";
import {
  db, pool, legacyImportRunsTable, shareholdersTable, certificatesTable,
  certificateCountersTable, shareTransfersTable, activityTable, settingsAuditTable,
} from "@workspace/db";
import { sql, eq } from "drizzle-orm";
import { HISTORY_HEADERS, parseHistoryFile } from "./parse";
import { stageHistory, commitHistory, historyRuns, listHistoricalTransfers } from "./service";
import { listImports } from "../legacy-import/service";
import { loadCentralizedAudit } from "../centralized-audit";
import { loadHistoryPage } from "../history";
import router from "../../routes/history-import";
import directoryRouter from "../../routes/directories";
import { buildReport } from "../report-data";
import { certificateDirectory } from "../directories";
import { requireEditorForWrites } from "../../middlewares/employee";

if (process.env.HISTORY_IMPORT_TEST_CLUSTER !== "owned-disposable")
  throw new Error("Use the owned-disposable runner, never an application database.");
const actor = { id: "fictional-operator", name: "Fictional Operator" };
// Keep prior uploads covered while current templates use the revised source-G layout.
const LEGACY_HEADERS = [
  "legacy_transfer_id", "Sender Name", "recipient_certificate_id", "transfer_date",
  "quantity", "Recipient Name", "evidence_reference", "reason", "source_certificate_id", "transfer_group_id",
];
const headings = LEGACY_HEADERS.join(",");
const file = (rows: string[], headers = headings) => ({
  name: "fictional-history.csv", base64: Buffer.from([headers, ...rows].join("\r\n")).toString("base64"),
});
const valid = (id = "synthetic-1", source = "C-100", recipient = "C-101", quantity = "2.5", date = "1946-06-15") =>
  `${id},Fictional Sender,${recipient},${date},${quantity},Fictional Recipient,,,${source},`;
beforeEach(async () => {
  await db.delete(shareTransfersTable); await db.delete(activityTable);
  await db.delete(settingsAuditTable);
  await db.delete(certificatesTable); await db.delete(certificateCountersTable); await db.delete(shareholdersTable); await db.delete(legacyImportRunsTable);
  await db.insert(shareholdersTable).values([
    { id: "fictional-a", data: { name: "Fictional Sender" } }, { id: "fictional-b", data: { name: "Fictional Recipient" } },
  ]);
  await db.insert(certificatesTable).values([
    { id: "C-100", sequenceNumber: 100, shareholderId: "fictional-a", shareClass: "Common", quantity: 10, transferredQuantity: 2.5, issueDate: "1940-01-01", status: "Partially Transferred", vestingSchedule: "None", requestId: "fixture-100", issuedBy: "fictional" },
    { id: "C-101", sequenceNumber: 101, shareholderId: "fictional-b", shareClass: "Common", quantity: 2.5, issueDate: "1946-06-15", vestingSchedule: "None", requestId: "fixture-101", issuedBy: "fictional" },
    { id: "C-102", sequenceNumber: 102, shareholderId: "fictional-b", shareClass: "Common", quantity: 0.5, issueDate: "1947-06-15", vestingSchedule: "None", requestId: "fixture-102", issuedBy: "fictional" },
    { id: "C-103", sequenceNumber: 103, shareholderId: "fictional-a", shareClass: "Common", quantity: 3, issueDate: "1946-06-15", vestingSchedule: "None", requestId: "fixture-103", issuedBy: "fictional" },
    { id: "P-1", sequenceNumber: 1, shareholderId: "fictional-b", shareClass: "Preferred", quantity: 1.5, issueDate: "1946-06-15", vestingSchedule: "None", requestId: "fixture-p1", issuedBy: "fictional" },
    { id: "P-2", sequenceNumber: 2, shareholderId: "fictional-a", shareClass: "Preferred", quantity: 10, transferredQuantity: 1.5, issueDate: "1940-01-01", status: "Partially Transferred", vestingSchedule: "None", requestId: "fixture-p2", issuedBy: "fictional" },
  ]);
  await db.insert(certificateCountersTable).values([{ shareClass: "Common", lastNumber: 103 }, { shareClass: "Preferred", lastNumber: 2 }]);
});
after(async () => { await pool.end(); });

async function unchangedSnapshot() {
  // All pre-existing application tables except expected history/audit/run writes.
  const tables = await pool.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = current_schema() ORDER BY tablename");
  const result: Record<string, unknown> = {};
  for (const { tablename } of tables.rows) {
    if (["legacy_import_runs", "shareholder_activity", "settings_audit"].includes(tablename)) continue;
    assert.match(tablename, /^[a-z_]+$/);
    result[tablename] = (await pool.query(`SELECT row_to_json(t)::text AS row FROM "${tablename}" t ${tablename === "share_transfers" ? "WHERE record_kind = 'ledger'" : ""} ORDER BY row_to_json(t)::text`)).rows;
  }
  return result;
}
test("legacy eight-column upload missing a source heading gives actionable errors without guessing from names or other sheets", async () => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("Transfers");
  sheet.addRow(LEGACY_HEADERS.slice(0, 8)); sheet.addRow(["id-1", "Fictional Sender", "C-101", "1946-06-15", 2.5, "Fictional Recipient", "", ""]);
  book.addWorksheet("Transfer_Allocations").addRows([["source_certificate_id"], ["C-100"]]);
  book.addWorksheet("Securities_Lookup").addRows([["ignored"], [{ formula: "1+1" }]]);
  const upload = { name: "fictional.xlsx", base64: Buffer.from(await book.xlsx.writeBuffer()).toString("base64") };
  const run = await stageHistory(upload, actor);
  assert.equal(run.rejectedCount, 1); assert.match(run.rows[0].messages[0].message, /column G/);
  assert.equal(run.rows[0].sourceCertificateId, ""); assert.equal(run.rows[0].senderName, "Fictional Sender");
});
test("Excel includes both names and IDs, old actual dates, decimals, optional blanks; ignores extra worksheets", async () => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("Transfers"); sheet.addRow(LEGACY_HEADERS);
  sheet.addRow(["id-1", "Fictional Sender", "C-101", new Date("1946-06-15T00:00:00Z"), 2.5, "Fictional Recipient", "", "", "C-100"]);
  book.addWorksheet("Transfer_Allocations").addRows([["not", "used"], ["bad"]]);
  const parsed = await parseHistoryFile({ name: "fictional.xlsx", base64: Buffer.from(await book.xlsx.writeBuffer()).toString("base64") });
  assert.equal(parsed.rows[0].transferDate, "1946-06-15"); assert.equal(parsed.rows[0].quantityText, "2.5");
  assert.equal(parsed.rows[0].sourceCertificateId, "C-100"); assert.equal(parsed.rows.length, 1);
});
test("revised A-H headings preserve recipient B, source F and source certificate G, with ignored price/lookup columns", async () => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("Transfers"); sheet.addRow(HISTORY_HEADERS);
  sheet.addRow(["revised-1", "Fictional Recipient", "C-101", "1946-06-15", 2.5,
    "Fictional Sender", "C-100", "Common",
    { formula: "1/0", result: { error: "#DIV/0!" } }, "unused-certificate", { error: "#N/A" },
    "Evidence", "group-1", "Historical reason"]);
  const run = await stageHistory({ name: "fictional-revised.xlsx", base64: Buffer.from(await book.xlsx.writeBuffer()).toString("base64") }, actor);
  assert.equal(run.readyCount, 1); assert.equal(run.rejectedCount, 0);
  const row = run.rows[0];
  assert.equal(row.recipientName, "Fictional Recipient"); assert.equal(row.senderName, "Fictional Sender");
  assert.equal(row.sourceCertificateId, "C-100"); assert.equal(row.recipientCertificateId, "C-101");
  assert.equal(row.reason, "Historical reason"); assert.equal(row.evidenceReference, "Evidence"); assert.equal(row.groupId, "group-1");
  assert.equal(row.shareClass, "Common");
  await commitHistory(run.id, actor, false, false);
  const [record] = await listHistoricalTransfers();
  assert.equal(record.originatorId, "fictional-a"); assert.equal(record.recipientId, "fictional-b");
  const csv = await stageHistory(file([
    "revised-2,Fictional Recipient,missing-recipient,1946-06-15,118.5,Fictional Sender,missing-source,Preferred,,,",
  ], HISTORY_HEADERS.slice(0, 11).join(",")), actor);
  assert.equal(csv.readyCount, 1); assert.equal(csv.rows[0].sourceCertificateId, "missing-source");
  assert.equal(csv.rows[0].senderName, "Fictional Sender"); assert.equal(csv.rows[0].recipientName, "Fictional Recipient");
  assert.equal(csv.rows[0].linkStatus, "unlinked");
  assert.equal(csv.rows[0].shareClass, "Preferred");
  await commitHistory(csv.id, actor, false, false);
  assert.equal((await listHistoricalTransfers()).find(r => r.legacyTransferId === "revised-2")!.shareClass, "Preferred");
});
test("column H Class saves Common and Preferred for unlinked Excel records without changing holdings", async () => {
  const before = await unchangedSnapshot(), book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Transfers"); sheet.addRow(HISTORY_HEADERS.slice(0, 8));
  sheet.addRow(["class-common", "Fictional Recipient", "missing-recipient", "1946-06-15", 10, "Fictional Sender", "missing-source", "Common"]);
  sheet.addRow(["class-preferred", "Fictional Recipient", "missing-recipient-2", "1946-06-15", 118.5, "Fictional Sender", "missing-source-2", " Preferred "]);
  const run = await stageHistory({ name: "fictional-class.xlsx", base64: Buffer.from(await book.xlsx.writeBuffer()).toString("base64") }, actor);
  assert.equal(run.readyCount, 2); assert.deepEqual(run.rows.map(r => r.shareClass), ["Common", "Preferred"]);
  await commitHistory(run.id, actor, false, false);
  const records = await listHistoricalTransfers();
  assert.equal(records.find(r => r.legacyTransferId === "class-common")!.shareClass, "Common");
  assert.equal(records.find(r => r.legacyTransferId === "class-preferred")!.shareClass, "Preferred");
  assert.ok(records.every(r => r.linkStatus === "unlinked" && r.reason === ""));
  assert.deepEqual(await unchangedSnapshot(), before);
});
test("supplied Class overrides current certificate classes without comparison and participates in duplicate protection", async () => {
  const make = (value: string) => file([`class-override,Fictional Recipient,C-101,1946-06-15,2.5,Fictional Sender,P-2,${value}`], HISTORY_HEADERS.slice(0, 8).join(","));
  const run = await stageHistory(make("preferred"), actor);
  assert.equal(run.readyCount, 1); assert.equal(run.warningCount, 0); assert.equal(run.rows[0].shareClass, "Preferred");
  await commitHistory(run.id, actor, false, false);
  assert.equal((await listHistoricalTransfers())[0].shareClass, "Preferred");
  assert.equal((await stageHistory(make("Preferred"), actor)).skippedCount, 1);
  const conflict = await stageHistory(make("Common"), actor);
  assert.equal(conflict.rejectedCount, 1); assert.equal((await listHistoricalTransfers()).length, 1);
});
test("blank Class retains certificate fallback and earlier no-Class duplicate fingerprints", async () => {
  const old = await stageHistory(file([valid("blank-class")]), actor);
  await commitHistory(old.id, actor, false, false);
  const headers = HISTORY_HEADERS.slice(0, 8).join(",");
  const repeat = await stageHistory(file(["blank-class,Fictional Recipient,C-101,1946-06-15,2.5,Fictional Sender,C-100,"], headers), actor);
  assert.equal(repeat.skippedCount, 1); assert.equal(repeat.rows[0].shareClass, "Common");
  const unlinked = await stageHistory(file(["unknown-class,Fictional Recipient,missing-recipient,1946-06-15,2.5,Fictional Sender,missing-source,"], headers), actor);
  assert.equal(unlinked.readyCount, 1); assert.equal(unlinked.rows[0].shareClass, null);
});
test("reviews made before the Class mapping change must be staged again", async () => {
  const run = await stageHistory(file([valid()]), actor);
  const [stored] = await db.select().from(legacyImportRunsTable).where(eq(legacyImportRunsTable.id, run.id));
  await db.update(legacyImportRunsTable).set({ payload: { ...stored.payload, version: "history-only-4" } }).where(eq(legacyImportRunsTable.id, run.id));
  await assert.rejects(commitHistory(run.id, actor, false, false), /importer changed/i);
  assert.equal((await listHistoricalTransfers()).length, 0);
});
test("invalid or formula Class gives a field error instead of silently replacing the supplied class", async () => {
  const headers = HISTORY_HEADERS.slice(0, 8).join(",");
  const invalid = await stageHistory(file(["invalid-class,Fictional Recipient,C-101,1946-06-15,2.5,Fictional Sender,C-100,Other"], headers), actor);
  assert.equal(invalid.rejectedCount, 1); assert.ok(invalid.rows[0].messages.some(m => m.field === "Class"));
  await assert.rejects(commitHistory(invalid.id, actor, false, false));
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("Transfers"); sheet.addRow(HISTORY_HEADERS.slice(0, 8));
  sheet.addRow(["formula-class", "", "missing-recipient", "1946-06-15", 2.5, "", "missing-source", { formula: '"Common"', result: "Common" }]);
  const formula = await stageHistory({ name: "fictional-formula-class.xlsx", base64: Buffer.from(await book.xlsx.writeBuffer()).toString("base64") }, actor);
  assert.equal(formula.rejectedCount, 1); assert.ok(formula.rows[0].messages.some(m => m.field === "Class"));
});
test("staging makes no history or ledger changes; commit saves links and truthful import attribution only", async () => {
  const before = await unchangedSnapshot(), run = await stageHistory(file([valid()]), actor);
  assert.equal(run.readyCount, 1); assert.equal(run.warningCount, 0);
  assert.equal((await db.select().from(shareTransfersTable)).length, 0);
  assert.deepEqual(await unchangedSnapshot(), before);
  const committed = await commitHistory(run.id, actor, false, false);
  assert.equal(committed.status, "committed");
  const [record] = await listHistoricalTransfers();
  const [canonical] = await db.select().from(shareTransfersTable);
  assert.equal(canonical.id, record.id); assert.equal(canonical.recordKind, "imported");
  assert.equal(canonical.originatorName, record.senderName);
  assert.equal((await pool.query("SELECT to_regclass('public.historical_transfers') AS retired")).rows[0].retired, null);
  assert.equal(record.sourceCertificateId, "C-100"); assert.equal(record.recipientCertificateId, "C-101");
  assert.equal(record.quantity, 2.5); assert.equal(record.transferDate, "1946-06-15"); assert.equal(record.importedBy, actor.id);
  assert.equal(record.originatorId, "fictional-a"); assert.equal(record.recipientId, "fictional-b");
  assert.deepEqual(await unchangedSnapshot(), before);
  const events = await db.select().from(activityTable);
  assert.equal(events.length, 2); assert.ok(events.every(e => e.actor === actor.id && /history only/.test(e.action)));
  const audit = await loadCentralizedAudit({ category: "transfers" });
  assert.equal(audit.entries.length, 2); assert.ok(audit.entries.every(e => e.actorId === actor.id));
  const page = await db.transaction(tx => loadHistoryPage(tx, "fictional-a"));
  assert.equal(page.entries.length, 1);
  assert.equal((await listHistoricalTransfers("fictional-b")).length, 1);
  assert.equal((await listHistoricalTransfers("unrelated")).length, 0);
});
test("old initial-import run listing excludes history reviews", async () => {
  const run = await stageHistory(file([valid()]), actor);
  assert.equal((await listImports(actor)).length, 0);
  assert.equal((await historyRuns())[0].id, run.id);
});
test("valid-only commit requires explicit choice; corrected rejected rows can be imported later without duplicating accepted rows", async () => {
  const before = await unchangedSnapshot();
  const run = await stageHistory(file([valid(), valid("synthetic-2", "", "C-102", "0.5", "1947-06-15")]), actor);
  assert.equal(run.readyCount, 1); assert.equal(run.rejectedCount, 1);
  await assert.rejects(commitHistory(run.id, actor, true, false), /valid rows only/);
  await commitHistory(run.id, actor, true, true);
  const later = await stageHistory(file([valid(), valid("synthetic-2", "C-100", "C-102", "0.5", "1947-06-15")]), actor);
  assert.equal(later.skippedCount, 1); assert.equal(later.readyCount, 1); assert.equal(later.warningCount, 0);
  await commitHistory(later.id, actor, true, false);
  assert.equal((await listHistoricalTransfers()).length, 2); assert.deepEqual(await unchangedSnapshot(), before);
});
test("repeat commit and simultaneous retries are idempotent; exact duplicate rows and re-uploads skip", async () => {
  const run = await stageHistory(file([valid(), valid()]), actor);
  assert.equal(run.readyCount, 1); assert.equal(run.skippedCount, 1);
  const both = await Promise.all([commitHistory(run.id, actor, true, false), commitHistory(run.id, actor, true, false)]);
  assert.ok(both.every(r => r.status === "committed")); assert.equal((await listHistoricalTransfers()).length, 1);
  assert.equal((await db.select().from(activityTable)).length, 2);
  const retry = await stageHistory(file([valid()]), actor);
  assert.equal(retry.readyCount, 0); assert.equal(retry.skippedCount, 1);
});
test("conflicting stable IDs block rather than overwrite; no movement cross-reference comparison is required", async () => {
  const run = await stageHistory(file([valid()]), actor); await commitHistory(run.id, actor, true, false);
  const conflict = await stageHistory(file([valid("synthetic-1", "C-100", "C-101", "1")]), actor);
  assert.equal(conflict.rejectedCount, 1); assert.match(conflict.rows[0].messages.map(m => m.message).join(), /different details/);
  const duplicate = await stageHistory(file([valid("other-id")]), actor);
  assert.equal(duplicate.readyCount, 1); assert.equal(duplicate.warningCount, 0);
  const internal = await stageHistory(file([valid("conflict"), valid("conflict", "C-100", "C-102", "0.5")]), actor);
  assert.equal(internal.rejectedCount, 2);
});
test("quantity, chronology, name, same-owner and coverage comparisons are not performed", async () => {
  const run = await stageHistory(file([valid("warning", "C-100", "C-103", "1.25", "1935-01-01")]), actor);
  assert.equal(run.readyCount, 1); assert.equal(run.rejectedCount, 0); assert.equal(run.warningCount, 0);
  await commitHistory(run.id, actor, false, false);
  assert.equal((await listHistoricalTransfers()).length, 1);
  const events = await db.select().from(activityTable); assert.equal(events.length, 1);
});
test("missing references and class differences are allowed; identical IDs, invalid dates and precision still have field errors", async () => {
  const run = await stageHistory(file([
    valid("missing", "C-404"), valid("class", "C-100", "P-1"), valid("same", "C-100", "C-100"),
    valid("date", "C-100", "C-101", "2.5", "1946-02-30"), valid("fraction", "C-100", "C-101", "1.001"),
  ]), actor);
  assert.equal(run.readyCount, 2); assert.equal(run.rejectedCount, 3); assert.equal(run.warningCount, 0);
  assert.ok(run.rows.filter(r => r.status === "rejected").every(r => r.messages.some(m => m.severity === "error" && m.field && m.message)));
});
test("Preferred fractional history commits without changing either class ledger", async () => {
  const before = await unchangedSnapshot();
  const run = await stageHistory(file([valid("preferred", "P-2", "P-1", "1.5")]), actor);
  await commitHistory(run.id, actor, true, false);
  assert.equal((await listHistoricalTransfers())[0].shareClass, "Preferred"); assert.deepEqual(await unchangedSnapshot(), before);
});
test("changes to current quantities do not trigger a comparison or block historical import", async () => {
  const run = await stageHistory(file([valid()]), actor);
  await db.update(certificatesTable).set({ quantity: 3 }).where(eq(certificatesTable.id, "C-101"));
  await commitHistory(run.id, actor, false, false);
  assert.equal((await listHistoricalTransfers()).length, 1);
});
test("certificate ownership cannot silently relink history even when linked names are identical", async () => {
  const run = await stageHistory(file([valid()]), actor);
  await db.insert(shareholdersTable).values({ id: "fictional-c", data: { name: "Fictional Recipient" } });
  await db.update(certificatesTable).set({ shareholderId: "fictional-c" }).where(eq(certificatesTable.id, "C-101"));
  await assert.rejects(commitHistory(run.id, actor, true, false), /changed since review/);
  assert.equal((await listHistoricalTransfers()).length, 0);
});
test("matching movements under distinct IDs do not require cross-reference checks", async () => {
  const run = await stageHistory(file([valid("piece-a"), valid("piece-b")]), actor);
  assert.equal(run.readyCount, 2); assert.equal(run.rejectedCount, 0);
  assert.ok(run.rows.every(r => r.messages.length === 0));
});
test("multi-source rows may reference one recipient, optional groups and supplied names are retained", async () => {
  const rows = [
    valid("part-a", "C-100", "C-101", "1.25") + "family-group",
    valid("part-b", "C-103", "C-101", "1.25") + "family-group",
  ];
  const run = await stageHistory(file(rows), actor);
  assert.equal(run.readyCount, 2);
  await commitHistory(run.id, actor, true, false);
  const history = await listHistoricalTransfers();
  assert.equal(history.length, 2); assert.ok(history.every(r => r.recipientCertificateId === "C-101" && r.groupId === "family-group"));
});
test("both missing certificates import as unlinked history without guessing shareholders from matching names", async () => {
  const before = await unchangedSnapshot();
  const run = await stageHistory(file([valid("missing-both", "legacy-absent-source", "legacy-absent-recipient", "118.5")]), actor);
  assert.equal(run.readyCount, 1); assert.equal(run.warningCount, 0); assert.equal(run.rows[0].linkStatus, "unlinked");
  await commitHistory(run.id, actor, false, false);
  const [record] = await listHistoricalTransfers();
  assert.equal(record.sourceCertificateId, "legacy-absent-source"); assert.equal(record.recipientCertificateId, "legacy-absent-recipient");
  assert.equal(record.senderName, "Fictional Sender"); assert.equal(record.recipientName, "Fictional Recipient");
  assert.equal(record.sourceCertificateLinkId, null); assert.equal(record.recipientCertificateLinkId, null);
  assert.equal(record.originatorId, null); assert.equal(record.recipientId, null); assert.equal(record.shareClass, null);
  assert.equal(record.quantity, 118.5); assert.equal(record.linkStatus, "unlinked");
  assert.equal((await db.select().from(activityTable)).length, 0);
  assert.equal((await listHistoricalTransfers("fictional-a")).length, 0);
  assert.equal((await listHistoricalTransfers("fictional-b")).length, 0);
  const audit = await loadCentralizedAudit({ category: "transfers" });
  assert.equal(audit.entries.length, 1); assert.equal(audit.entries[0].shareholderId, null);
  assert.equal(audit.entries[0].actorId, actor.id); assert.equal(audit.entries[0].targetId, record.id);
  assert.equal((await loadCentralizedAudit({ category: "administration" })).entries.length, 0);
  assert.equal((await loadCentralizedAudit({ before: audit.entries[0].id, category: "transfers" })).entries.length, 0);
  assert.deepEqual(await unchangedSnapshot(), before);
  await commitHistory(run.id, actor, false, false);
  assert.equal((await db.select().from(settingsAuditTable)).length, 1);
  const repeat = await stageHistory(file([valid("missing-both", "legacy-absent-source", "legacy-absent-recipient", "118.5")]), actor);
  assert.equal(repeat.skippedCount, 1);
});
test("one missing certificate attaches an event only to the known side; mixed batches remain atomic", async () => {
  const before = await unchangedSnapshot();
  const run = await stageHistory(file([
    valid("partial-source", "missing-source", "C-101"),
    valid("partial-recipient", "C-100", "missing-recipient"),
    valid("normal"),
  ]), actor);
  assert.equal(run.readyCount, 3); assert.equal(run.warningCount, 0);
  assert.deepEqual(run.rows.map(r => r.linkStatus), ["partial", "partial", "linked"]);
  await commitHistory(run.id, actor, false, false);
  const partials = (await listHistoricalTransfers()).filter(r => r.linkStatus === "partial");
  assert.equal(partials.length, 2);
  assert.equal(partials.find(r => r.legacyTransferId === "partial-source")!.originatorId, null);
  assert.equal(partials.find(r => r.legacyTransferId === "partial-recipient")!.recipientId, null);
  assert.equal((await listHistoricalTransfers("fictional-a")).length, 2);
  assert.equal((await listHistoricalTransfers("fictional-b")).length, 2);
  assert.equal((await db.select().from(activityTable)).length, 4);
  assert.deepEqual(await unchangedSnapshot(), before);
});
test("class differences are not blockers and never invent one authoritative share class", async () => {
  const run = await stageHistory(file([valid("different-classes", "C-100", "P-1", "118.5")]), actor);
  assert.equal(run.readyCount, 1); assert.equal(run.warningCount, 0);
  await commitHistory(run.id, actor, false, false);
  const [record] = await listHistoricalTransfers();
  assert.equal(record.shareClass, null); assert.equal(record.linkStatus, "linked"); assert.equal(record.quantity, 118.5);
});
test("blank names on missing certificates stay blank instead of creating fictional identities", async () => {
  const input = "blank-names,,legacy-recipient,1920-01-01,0.25,,,,legacy-source,";
  const run = await stageHistory(file([input]), actor);
  assert.equal(run.readyCount, 1); assert.equal(run.warningCount, 0);
  await commitHistory(run.id, actor, false, false);
  const [record] = await listHistoricalTransfers();
  assert.equal(record.senderName, ""); assert.equal(record.recipientName, "");
  assert.equal(record.originatorId, null); assert.equal(record.recipientId, null);
});
test("failure in a mixed linked/unlinked batch rolls back global and shareholder audit as well as history", async () => {
  const run = await stageHistory(file([
    valid("unlinked-first", "missing-source", "missing-recipient"), valid("linked-second"),
  ]), actor);
  await db.execute(sql.raw(`CREATE FUNCTION fail_synthetic_mixed_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.legacy_transfer_id = 'linked-second' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$`));
  await db.execute(sql.raw(`CREATE TRIGGER fail_mixed_history BEFORE INSERT ON share_transfers FOR EACH ROW EXECUTE FUNCTION fail_synthetic_mixed_history()`));
  try {
    await assert.rejects(commitHistory(run.id, actor, false, false));
    assert.equal((await listHistoricalTransfers()).length, 0);
    assert.equal((await db.select().from(settingsAuditTable)).length, 0);
    assert.equal((await db.select().from(activityTable)).length, 0);
    assert.equal((await historyRuns())[0].status, "ready");
  } finally {
    await db.execute(sql.raw("DROP TRIGGER fail_mixed_history ON share_transfers; DROP FUNCTION fail_synthetic_mixed_history()"));
  }
});
test("Azure-mode run cannot be committed from Preview, and incomplete review warnings remain enforced", async () => {
  const run = await stageHistory(file([valid()]), actor);
  const [stored] = await db.select().from(legacyImportRunsTable).where(eq(legacyImportRunsTable.id, run.id));
  await db.update(legacyImportRunsTable).set({ report: { ...stored.report, mode: "azure" } }).where(eq(legacyImportRunsTable.id, run.id));
  await assert.rejects(commitHistory(run.id, actor, true, true), /environment changed/);
  assert.equal((await listHistoricalTransfers()).length, 0);
});
test("database failure rolls back all selected history rows, audit entries and run completion", async () => {
  const before = await unchangedSnapshot();
  const run = await stageHistory(file([valid("fail-1"), valid("fail-2", "C-100", "C-102", "0.5", "1947-06-15")]), actor);
  await db.execute(sql.raw(`CREATE FUNCTION fail_synthetic_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.legacy_transfer_id = 'fail-2' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$`));
  await db.execute(sql.raw(`CREATE TRIGGER fail_history BEFORE INSERT ON share_transfers FOR EACH ROW EXECUTE FUNCTION fail_synthetic_history()`));
  try {
    await assert.rejects(commitHistory(run.id, actor, true, false));
    assert.equal((await listHistoricalTransfers()).length, 0); assert.equal((await db.select().from(activityTable)).length, 0);
    assert.equal((await historyRuns())[0].status, "ready"); assert.deepEqual(await unchangedSnapshot(), before);
  } finally {
    await db.execute(sql.raw("DROP TRIGGER fail_history ON share_transfers; DROP FUNCTION fail_synthetic_history()"));
  }
});
test("CSV quoting, blank lines, text IDs and formula/error cells are handled without evaluating formulas", async () => {
  const parsed = await parseHistoryFile(file(['"0001","Fictional, Sender",C-101,1946-06-15,2.50,"Fictional Recipient","Evidence with\nnewline","Reason ""quoted""",C-100,']));
  assert.equal(parsed.rows[0].legacyTransferId, "0001"); assert.equal(parsed.rows[0].senderName, "Fictional, Sender");
  assert.match(parsed.rows[0].evidenceReference, /\n/);
  await assert.rejects(parseHistoryFile(file(['"unclosed'])), /unclosed/);
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("Transfers"); sheet.addRow(LEGACY_HEADERS);
  sheet.addRow(["f", "Fictional Sender", "C-101", "1946-06-15", { formula: "1+1", result: 2 }, "Fictional Recipient", "", "", "C-100"]);
  const run = await stageHistory({ name: "formula.xlsx", base64: Buffer.from(await book.xlsx.writeBuffer()).toString("base64") }, actor);
  assert.equal(run.rejectedCount, 1); assert.ok(run.rows[0].messages.some(m => /formula/.test(m.message)));
});
function application(role: "editor" | "viewer" | null) {
  const app = express(); app.use(express.json({ limit: "8mb" }));
  app.use((req, _res, next) => {
    if (role) req.user = { id: actor.id, firstName: "Fictional", lastName: "Operator", email: null, emailVerified: false, profileImageUrl: null, role };
    next();
  });
  app.use("/api", requireEditorForWrites); app.use("/api", router); app.use("/api", directoryRouter);
  return app;
}
test("API blocks anonymous/read-only writes, permits read-only history/template reads, and enforces data-boundary confirmation", async () => {
  assert.equal((await request(application(null)).get("/api/historical-transfers")).status, 401);
  assert.equal((await request(application("viewer")).post("/api/settings/transfer-history-import/analyze").send({})).status, 403);
  assert.equal((await request(application("viewer")).get("/api/historical-transfers")).status, 200);
  const template = await request(application("viewer")).get("/api/settings/transfer-history-import/template?format=csv");
  assert.equal(template.status, 200);
  assert.equal(template.text.replace(/^\uFEFF/, "").split(/\r?\n/)[0], HISTORY_HEADERS.join(","));
  const wrong = await request(application("editor")).post("/api/settings/transfer-history-import/analyze").send({ file: file([valid()]), syntheticOnly: false });
  assert.equal(wrong.status, 400);
  const staged = await request(application("editor")).post("/api/settings/transfer-history-import/analyze").send({ file: file([valid()]), syntheticOnly: true });
  assert.equal(staged.status, 201); assert.equal(staged.body.readyCount, 1);
  const committed = await request(application("editor")).post(`/api/settings/transfer-history-import/runs/${staged.body.id}/commit`)
    .send({ syntheticOnly: true, acknowledgeWarnings: true, allowPartial: false });
  assert.equal(committed.status, 200); assert.equal(committed.body.status, "committed");
  const listed = await request(application("viewer")).get("/api/historical-transfers?shareholderId=fictional-a");
  assert.equal(listed.body.length, 1); assert.equal(listed.body[0].legacyTransferId, "synthetic-1");
  const unified = await request(application("viewer")).get("/api/transfers");
  assert.equal(unified.status, 200); assert.equal(unified.body.length, 1);
  assert.equal(unified.body[0].id, listed.body[0].id); assert.equal(unified.body[0].recordKind, "imported");
  const detail = await request(application("viewer")).get(`/api/transfers/${unified.body[0].id}`);
  assert.equal(detail.status, 200); assert.equal(detail.body.originatorName, "Fictional Sender");
});
test("unlinked imports open in the original transfer API without false links or changes to balance reports and certificate lineage", async () => {
  await db.update(certificatesTable).set({ transferredQuantity: 0 });
  const holders = await db.select().from(shareholdersTable), certificates = await db.select().from(certificatesTable);
  const generated = new Date("2026-12-02T00:00:00Z");
  const before = buildReport("detailed-cap-table", { holders, certificates, transfers: [] }, {}, actor.id, generated);
  const lineage = certificateDirectory(certificates, holders, []);
  const run = await stageHistory(file([valid("report-evidence", "C-100", "missing-recipient", "118.5")]), actor);
  await commitHistory(run.id, actor, false, false);
  const transfers = await db.select().from(shareTransfersTable);
  assert.deepEqual(buildReport("detailed-cap-table", { holders, certificates, transfers }, {}, actor.id, generated), before);
  assert.deepEqual(certificateDirectory(certificates, holders, transfers), lineage);
  const list = await request(application("viewer")).get("/api/transfers");
  assert.equal(list.status, 200); assert.equal(list.body[0].recipientId, null);
  const detail = await request(application("viewer")).get(`/api/transfers/${list.body[0].id}`);
  assert.equal(detail.status, 200); assert.equal(detail.body.recipientCertificateId, "missing-recipient");
  assert.equal(detail.body.recipientCertificateLinkId, null);
});
test("ledger constraints protect original certificate references without requiring backfilled link columns", async () => {
  const row = { id: "bad-ledger", sourceCertificateId: "C-100", recipientCertificateId: "C-101",
    originatorId: "fictional-a", recipientId: "fictional-b", originatorName: "Fictional Sender",
    recipientName: "Fictional Recipient", shareClass: "Common" as const, quantity: 1, transferDate: "1946-06-15",
    requestId: "bad-ledger", requestFingerprint: "fixture", recordedBy: actor.id };
  await assert.rejects(db.insert(shareTransfersTable).values({ ...row, sourceCertificateId: "missing" }));
  await assert.rejects(db.insert(shareTransfersTable).values({ ...row, recipientCertificateId: "missing" }));
  await assert.rejects(db.insert(shareTransfersTable).values({ ...row, sourceCertificateLinkId: "C-103" }));
  await assert.rejects(db.insert(shareTransfersTable).values({ ...row,
    sourceCertificateLinkId: "C-100", recipientCertificateLinkId: "C-101", recipientId: "fictional-a" }));
  assert.equal((await db.select().from(shareTransfersTable)).length, 0);
  await db.insert(shareTransfersTable).values(row);
  const detail = await request(application("viewer")).get(`/api/transfers/${row.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.sourceCertificateLinkId, "C-100");
  assert.equal(detail.body.recipientCertificateLinkId, "C-101");
  await assert.rejects(db.delete(certificatesTable).where(eq(certificatesTable.id, "C-100")));
  await assert.rejects(db.delete(certificatesTable).where(eq(certificatesTable.id, "C-101")));
});
