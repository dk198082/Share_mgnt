import type { CertificateRow } from "@workspace/db";
import type { HistoryImportRow, HistoryImportMessage } from "@workspace/api-zod";
import { parseShareQuantity } from "@workspace/share-quantities";
import { historyFingerprint, normalizeHistoryClass, type RawHistoryRow } from "./parse";

export type HistoryTarget = Pick<CertificateRow, "id" | "shareholderId" | "shareClass" | "quantity" | "transferredQuantity" | "issueDate"> & { ownerName: string };
export type ExistingHistory = { legacyTransferId: string; fingerprint: string };
export function assessHistory(raw: RawHistoryRow[], targets: HistoryTarget[], existing: ExistingHistory[]) {
  const certificates = new Map(targets.map(c => [c.id, c]));
  const saved = new Map(existing.map(t => [t.legacyTransferId, t]));
  const fingerprints = new Map<string, Set<string>>();
  for (const r of raw) {
    const set = fingerprints.get(r.legacyTransferId) ?? new Set<string>();
    set.add(historyFingerprint(r)); fingerprints.set(r.legacyTransferId, set);
  }
  const seen = new Set<string>();
  const rows: HistoryImportRow[] = raw.map(r => {
    const messages: HistoryImportMessage[] = [];
    const message = (severity: "warning" | "error", field: string, value: string, text: string) =>
      messages.push({ severity, field, value, message: text });
    const error = (field: string, value: string, text: string) => message("error", field, value, text);
    const quantity = parseShareQuantity(r.quantityText);
    for (const [field, value] of [
      ["legacy_transfer_id", r.legacyTransferId], ["source_certificate_id", r.sourceCertificateId],
      ["recipient_certificate_id", r.recipientCertificateId],
    ]) {
      if (!value) error(field, value, field === "source_certificate_id"
        ? "Source Certificate ID is required (column G in the current template). Names cannot identify a specific source certificate."
        : "A value is required.");
      if (value.length > 255) error(field, value.slice(0, 256), "Use at most 255 characters.");
    }
    for (const [field, value, limit] of [
      ["Sender Name", r.senderName, 500], ["Recipient Name", r.recipientName, 500],
      ["reason", r.reason, 2000], ["evidence_reference", r.evidenceReference, 2000], ["transfer_group_id", r.groupId, 255],
    ] as const) if (value.length > limit) error(field, value.slice(0, 256), `Use at most ${limit} characters.`);
    for (const field of r.formulaFields) error(field, "", "Replace the formula or Excel error with a plain value; formulas are not evaluated.");
    if (quantity === null) error("quantity", r.quantityText, "Enter a positive quantity with at most 2 decimals, no greater than 1,000,000,000,000.");
    const date = new Date(`${r.transferDate}T00:00:00Z`);
    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(r.transferDate) && !r.transferDate.startsWith("0000") &&
      Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === r.transferDate;
    if (!validDate) error("transfer_date", r.transferDate, "Use a valid calendar date in YYYY-MM-DD format.");
    const source = certificates.get(r.sourceCertificateId), recipient = certificates.get(r.recipientCertificateId);
    const suppliedClass = normalizeHistoryClass(r.shareClassText);
    if (r.shareClassText && !suppliedClass)
      error("Class", r.shareClassText, "Use Common or Preferred, or leave blank to use a linked certificate's class when available.");
    const shareClass = suppliedClass ?? (source && recipient && source.shareClass !== recipient.shareClass
      ? null : source?.shareClass ?? recipient?.shareClass ?? null);
    // Exact-ID matches are optional navigation links, not cross-reference validation.
    // Do not compare names, classes, quantities, chronology or cumulative coverage.
    if (r.sourceCertificateId && r.sourceCertificateId === r.recipientCertificateId)
      error("recipient_certificate_id", r.recipientCertificateId, "Source and recipient certificates must be different.");
    const fingerprint = historyFingerprint(r), prior = saved.get(r.legacyTransferId);
    if ((fingerprints.get(r.legacyTransferId)?.size ?? 0) > 1 || (prior && prior.fingerprint !== fingerprint))
      error("legacy_transfer_id", r.legacyTransferId, "This Unique ID has different details in this file or previously imported history. Use a distinct stable ID or correct the row.");
    const duplicate = prior?.fingerprint === fingerprint || seen.has(r.legacyTransferId);
    seen.add(r.legacyTransferId);
    return {
      rowNumber: r.rowNumber, legacyTransferId: r.legacyTransferId, sourceCertificateId: r.sourceCertificateId,
      recipientCertificateId: r.recipientCertificateId, senderName: r.senderName || source?.ownerName || "",
      recipientName: r.recipientName || recipient?.ownerName || "", transferDate: r.transferDate, quantity,
      shareClass, reason: r.reason, evidenceReference: r.evidenceReference, groupId: r.groupId,
      linkStatus: source && recipient ? "linked" : source || recipient ? "partial" : "unlinked",
      status: messages.some(m => m.severity === "error") ? "rejected" : duplicate ? "skipped" : "ready", messages,
    };
  });
  return rows;
}
