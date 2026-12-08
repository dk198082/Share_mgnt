import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import {
  db, certificatesTable, shareholdersTable, shareTransfersTable, legacyImportRunsTable, settingsAuditTable,
} from "@workspace/db";
import { AnalyzeHistoryImportResponse as RunSchema, type HistoryImportRun, type HistoryImportRow } from "@workspace/api-zod";
import { CertificateError, type Transaction } from "../certificates";
import { change, recordActivity } from "../audit";
import { requireImportAccess, type ImportActor } from "../legacy-import/access";
import { digest, type SourceFile } from "../legacy-import/workbooks";
import { SharePointStoredObjectFile } from "../sharepoint-storage";
import { assessHistory, type HistoryTarget } from "./assess";
import { HISTORY_VERSION, historyFingerprint, parseHistoryFile, type RawHistoryRow } from "./parse";

type StoredRun = typeof legacyImportRunsTable.$inferSelect;
type Payload = { version: string; mode: "preview" | "azure"; raw: RawHistoryRow[]; bindings: [string, string, string][] };
const bindings = (targets: HistoryTarget[]): [string, string, string][] => targets
  .map(c => [c.id, c.shareholderId, c.shareClass] as [string, string, string]).sort((a, b) => a[0].localeCompare(b[0]));
function present(run: StoredRun): HistoryImportRun {
  return RunSchema.parse({
    ...run.report, id: run.id, status: run.status, operatorName: run.operatorName,
    createdAt: run.createdAt.toISOString(), committedAt: run.committedAt?.toISOString() ?? null,
  });
}
function counts(rows: HistoryImportRow[]) {
  return {
    readyCount: rows.filter(r => r.status === "ready").length,
    rejectedCount: rows.filter(r => r.status === "rejected").length,
    skippedCount: rows.filter(r => r.status === "skipped").length,
    warningCount: rows.filter(r => r.status === "ready").reduce((n, r) => n + r.messages.filter(m => m.severity === "warning").length, 0),
  };
}
async function assess(tx: Transaction, raw: RawHistoryRow[]) {
  const ids = [...new Set(raw.flatMap(r => [r.sourceCertificateId, r.recipientCertificateId]).filter(Boolean))];
  const targetRows = ids.length ? await tx.select({
    certificate: certificatesTable, owner: shareholdersTable.data,
  }).from(certificatesTable).innerJoin(shareholdersTable, eq(certificatesTable.shareholderId, shareholdersTable.id))
    .where(inArray(certificatesTable.id, ids)) : [];
  const targets: HistoryTarget[] = targetRows.map(r => ({ ...r.certificate, ownerName: String(r.owner.name ?? "") }));
  const existing = await tx.select().from(shareTransfersTable).where(eq(shareTransfersTable.recordKind, "imported"));
  const saved = existing.map(r => ({ legacyTransferId: r.legacyTransferId!, fingerprint: r.requestFingerprint }));
  const rows = assessHistory(raw, targets, saved);
  return { rows, targets, saved };
}
async function retain(file: SourceFile, sha: string, bytes: Buffer, mode: "preview" | "azure") {
  if (mode === "preview") return null;
  const path = `uploads/history-import-${sha}`, stored = new SharePointStoredObjectFile(path);
  if (!(await stored.exists())[0]) await stored.save(bytes, {
    contentType: /\.csv$/i.test(file.name) ? "text/csv" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const [saved] = await stored.download();
  if (digest(saved) !== sha) throw new CertificateError(409, "SharePoint source verification failed. No history was committed.");
  return `/objects/${path}`;
}
async function verifySource(run: HistoryImportRun) {
  if (run.mode !== "azure") return;
  if (!/^\/objects\/uploads\/history-import-[a-f0-9]{64}$/.test(run.objectPath ?? "") || !/^[a-f0-9]{64}$/.test(run.sha256))
    throw new CertificateError(409, "Retained source information is incomplete. Stage this file again.");
  const [bytes] = await new SharePointStoredObjectFile(run.objectPath!.slice("/objects/".length)).download();
  if (digest(bytes) !== run.sha256) throw new CertificateError(409, "SharePoint source verification failed. No history was committed.");
}
export async function stageHistory(file: SourceFile, actor: ImportActor) {
  const mode = requireImportAccess(actor);
  const parsed = await parseHistoryFile(file);
  const { rows, targets } = await db.transaction(tx => assess(tx, parsed.rows));
  const objectPath = await retain(file, parsed.sha256, parsed.bytes, mode);
  requireImportAccess(actor);
  const id = `history-import-${randomUUID()}`;
  const report = { mode, filename: file.name, sha256: parsed.sha256, objectPath, rows, ...counts(rows) };
  const [run] = await db.insert(legacyImportRunsTable).values({
    id, fingerprint: digest(id), status: rows.some(r => r.status === "ready") ? "ready" : "blocked",
    operatorId: actor.id, operatorName: actor.name, report,
    payload: { version: HISTORY_VERSION, mode, raw: parsed.rows, bindings: bindings(targets) } satisfies Payload,
  }).returning();
  return present(run);
}
export async function historyRuns() {
  const runs = await db.select().from(legacyImportRunsTable).where(like(legacyImportRunsTable.id, "history-import-%"))
    .orderBy(desc(legacyImportRunsTable.createdAt)).limit(50);
  return runs.map(present);
}
export async function listHistoricalTransfers(shareholderId?: string) {
  const rows = await db.select().from(shareTransfersTable).where(and(eq(shareTransfersTable.recordKind, "imported"), shareholderId ? or(
    eq(shareTransfersTable.originatorId, shareholderId), eq(shareTransfersTable.recipientId, shareholderId),
  ) : undefined)).orderBy(desc(shareTransfersTable.transferDate), desc(shareTransfersTable.id));
  return rows.map(r => ({
    id: r.id, legacyTransferId: r.legacyTransferId!, sourceCertificateId: r.sourceCertificateId,
    recipientCertificateId: r.recipientCertificateId, sourceCertificateLinkId: r.sourceCertificateLinkId,
    recipientCertificateLinkId: r.recipientCertificateLinkId, originatorId: r.originatorId, recipientId: r.recipientId,
    senderName: r.originatorName, recipientName: r.recipientName, shareClass: r.shareClass, quantity: r.quantity,
    transferDate: r.transferDate, reason: r.reason, evidenceReference: r.evidenceReference, groupId: r.groupId,
    runId: r.importRunId!, sourceFilename: r.sourceFilename!, importedBy: r.recordedBy, importedByName: r.importedByName!,
    importedAt: r.createdAt.toISOString(),
    linkStatus: r.sourceCertificateLinkId && r.recipientCertificateLinkId ? "linked" as const
      : r.sourceCertificateLinkId || r.recipientCertificateLinkId ? "partial" as const : "unlinked" as const,
  }));
}
export async function commitHistory(id: string, actor: ImportActor, acknowledgeWarnings: boolean, allowPartial: boolean) {
  const mode = requireImportAccess(actor);
  const [prior] = await db.select().from(legacyImportRunsTable).where(and(eq(legacyImportRunsTable.id, id), like(legacyImportRunsTable.id, "history-import-%")));
  if (!prior) throw new CertificateError(404, "History import run not found.");
  const priorReport = present(prior);
  if (priorReport.mode !== mode) throw new CertificateError(409, "The import environment changed. Stage the file again in the current environment.");
  if (prior.status === "committed") return priorReport;
  // Network integrity checks precede the database transaction and its locks.
  await verifySource(priorReport);
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('history-only-import', 0))`);
    const [run] = await tx.select().from(legacyImportRunsTable).where(eq(legacyImportRunsTable.id, id)).for("update");
    if (!run) throw new CertificateError(404, "History import run not found.");
    if (run.status === "committed") return present(run);
    const payload = run.payload as unknown as Payload;
    if (payload.version !== HISTORY_VERSION || payload.mode !== mode)
      throw new CertificateError(409, "The importer changed. Stage the file again before committing.");
    const ids = [...new Set(payload.raw.flatMap(r => [r.sourceCertificateId, r.recipientCertificateId]).filter(Boolean))].sort();
    if (ids.length) await tx.select({ id: certificatesTable.id }).from(certificatesTable)
      .where(inArray(certificatesTable.id, ids)).orderBy(certificatesTable.id).for("share");
    const assessed = await assess(tx, payload.raw);
    const summary = counts(assessed.rows);
    // Deterministic comparison independent of JSONB property ordering.
    const signature = (rows: HistoryImportRow[]) => JSON.stringify(rows.map(r => [
      r.rowNumber, r.status, r.senderName, r.recipientName, r.linkStatus, r.shareClass,
      r.messages.map(m => [m.severity, m.field, m.value, m.message]),
    ]));
    if (signature(assessed.rows) !== signature(present(run).rows) || JSON.stringify(bindings(assessed.targets)) !== JSON.stringify(payload.bindings))
      throw new CertificateError(409, "Records changed since review. Stage the file again to review the current results; no history was saved.");
    if (!summary.readyCount) throw new CertificateError(400, "There are no new valid rows to commit. Exact repeats are skipped.");
    if (summary.rejectedCount && !allowPartial) throw new CertificateError(400, "Explicitly accept importing valid rows only, or correct the rejected rows first.");
    if (summary.warningCount && !acknowledgeWarnings) throw new CertificateError(400, "Review and acknowledge the warnings before committing.");
    requireImportAccess(actor);
    const target = new Map(assessed.targets.map(c => [c.id, c]));
    for (const row of assessed.rows.filter(r => r.status === "ready")) {
      const raw = payload.raw.find(r => r.rowNumber === row.rowNumber)!;
      const source = target.get(row.sourceCertificateId), recipient = target.get(row.recipientCertificateId);
      const record: typeof shareTransfersTable.$inferInsert = {
        id: `historical-${randomUUID()}`, recordKind: "imported", legacyTransferId: row.legacyTransferId,
        requestFingerprint: historyFingerprint(raw), requestId: `history-import:${digest(row.legacyTransferId)}`,
        sourceCertificateId: row.sourceCertificateId, recipientCertificateId: row.recipientCertificateId,
        sourceCertificateLinkId: source?.id ?? null, recipientCertificateLinkId: recipient?.id ?? null,
        originatorId: source?.shareholderId ?? null, recipientId: recipient?.shareholderId ?? null,
        originatorName: row.senderName, recipientName: row.recipientName,
        shareClass: row.shareClass ?? null,
        quantity: row.quantity!, transferDate: row.transferDate,
        reason: row.reason, evidenceReference: row.evidenceReference, groupId: row.groupId,
        importRunId: id, sourceFilename: String(run.report.filename), recordedBy: actor.id, importedByName: actor.name,
      };
      await tx.insert(shareTransfersTable).values(record);
      const changes = [
        change("Historical transfer ID", null, row.legacyTransferId),
        change("Historical transfer date", null, row.transferDate),
        change("Source certificate as supplied", null, row.sourceCertificateId), change("Recipient certificate as supplied", null, row.recipientCertificateId),
        change("Certificate links at import", null, row.linkStatus ?? "unlinked"),
        change("Sender name as supplied", null, row.senderName), change("Recipient name as supplied", null, row.recipientName),
        change("Historical share quantity (no balance change)", null, row.quantity!),
        change("Historical share class", null, row.shareClass ?? null),
        change("Source file", null, String(run.report.filename)), change("Import run", null, id),
        ...(row.reason ? [change("Reason", null, row.reason)] : []),
        ...(row.evidenceReference ? [change("Evidence/reference", null, row.evidenceReference)] : []),
        ...(row.groupId ? [change("Transfer group", null, row.groupId)] : []),
      ];
      // A missing side is not attached to a shareholder guessed from a name.
      const owners = new Map([source, recipient].filter((c): c is HistoryTarget => !!c).map(c => [c.shareholderId, c.ownerName]));
      for (const [ownerId, ownerName] of owners) {
        await recordActivity(tx, { shareholderId: ownerId, name: ownerName, actor: actor.id,
          action: `Historical transfer recorded — ${row.transferDate} — ${row.sourceCertificateId} to ${row.recipientCertificateId} (history only)`, changes });
      }
      // Fully unlinked rows still have a durable, company-wide import audit event.
      if (!owners.size) await tx.insert(settingsAuditTable).values({
        id: randomUUID(), actorId: actor.id, actorName: actor.name,
        action: "Historical transfer recorded (unlinked)", targetId: record.id, outcome: "succeeded", changes,
        detail: "History only; no shareholder could be linked by certificate ID. Current holdings were not changed.",
        completedAt: new Date(),
      });
    }
    const [completed] = await tx.update(legacyImportRunsTable).set({
      status: "committed", committedBy: actor.id, committedAt: new Date(),
      report: { ...run.report, ...summary, rows: assessed.rows },
    }).where(eq(legacyImportRunsTable.id, id)).returning();
    return present(completed);
  });
}
