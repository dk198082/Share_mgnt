import { pgTable, text, numeric, date, timestamp, check, index, uniqueIndex, jsonb } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { shareholdersTable } from "./shareholders";
import { certificatesTable } from "./certificates";
import { legacyImportRunsTable } from "./legacy-imports";

export const shareTransfersTable = pgTable("share_transfers", {
  id: text("id").primaryKey(),
  recordKind: text("record_kind").$type<"ledger" | "imported">().notNull().default("ledger"),
  sourceCertificateId: text("source_certificate_id").notNull(),
  sourceCertificateLinkId: text("source_certificate_link_id").references(() => certificatesTable.id, { onDelete: "restrict" }),
  sources: jsonb("sources").$type<{ certificateId: string; quantity: number }[]>(),
  recipientCertificateId: text("recipient_certificate_id").notNull(),
  recipientCertificateLinkId: text("recipient_certificate_link_id").references(() => certificatesTable.id, { onDelete: "restrict" }),
  // Publish copies schema, not backfilled development values. Generated ledger
  // references protect existing rows immediately without a data migration.
  ledgerSourceCertificateId: text("ledger_source_certificate_id")
    .generatedAlwaysAs(sql`CASE WHEN "record_kind" = 'ledger' THEN "source_certificate_id" ELSE NULL END`)
    .references(() => certificatesTable.id, { onDelete: "restrict" }),
  ledgerRecipientCertificateId: text("ledger_recipient_certificate_id")
    .generatedAlwaysAs(sql`CASE WHEN "record_kind" = 'ledger' THEN "recipient_certificate_id" ELSE NULL END`)
    .references(() => certificatesTable.id, { onDelete: "restrict" }),
  originatorId: text("originator_id").references(() => shareholdersTable.id, { onDelete: "restrict" }),
  recipientId: text("recipient_id").references(() => shareholdersTable.id, { onDelete: "restrict" }),
  originatorName: text("originator_name").notNull(),
  recipientName: text("recipient_name").notNull(),
  shareClass: text("share_class").$type<"Common" | "Preferred">(),
  quantity: numeric("quantity", { precision: 15, scale: 2, mode: "number" }).notNull(),
  transferDate: date("transfer_date", { mode: "string" }).notNull(),
  reason: text("reason").notNull().default(""),
  attachments: jsonb("attachments").$type<{ name: string; objectPath: string; size: number }[]>().notNull().default([]),
  pricePerShare: text("price_per_share"),
  requestId: text("request_id").notNull().unique(),
  requestFingerprint: text("request_fingerprint").notNull(),
  recordedBy: text("recorded_by").notNull(),
  legacyTransferId: text("legacy_transfer_id").unique(),
  importRunId: text("import_run_id").references(() => legacyImportRunsTable.id, { onDelete: "restrict" }),
  sourceFilename: text("source_filename"),
  importedByName: text("imported_by_name"),
  evidenceReference: text("evidence_reference").notNull().default(""),
  groupId: text("group_id").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  check("transfer_record_kind", sql`${t.recordKind} IN ('ledger', 'imported')`),
  check("transfer_ledger_integrity", sql`${t.recordKind} <> 'ledger' OR (
    ${t.originatorId} IS NOT NULL AND ${t.recipientId} IS NOT NULL AND ${t.originatorId} <> ${t.recipientId}
    AND ${t.shareClass} IN ('Common', 'Preferred') AND ${t.shareClass} IS NOT NULL
    AND (${t.sourceCertificateLinkId} IS NULL OR ${t.sourceCertificateLinkId} = ${t.sourceCertificateId})
    AND (${t.recipientCertificateLinkId} IS NULL OR ${t.recipientCertificateLinkId} = ${t.recipientCertificateId}))`),
  check("transfer_import_integrity", sql`${t.recordKind} <> 'imported' OR (
    ${t.legacyTransferId} IS NOT NULL AND ${t.importRunId} IS NOT NULL AND ${t.sourceFilename} IS NOT NULL
    AND ${t.importedByName} IS NOT NULL AND ${t.sourceCertificateId} <> ${t.recipientCertificateId})`),
  uniqueIndex("transfer_ledger_recipient_unique").on(t.recipientCertificateId).where(sql`${t.recordKind} = 'ledger'`),
  check("transfer_positive_quantity", sql`${t.quantity} > 0::numeric AND ${t.quantity} <= 1000000000000::numeric`),
  index("transfer_originator_index").on(t.originatorId),
  index("transfer_recipient_index").on(t.recipientId),
]);
export const insertShareTransferSchema = createInsertSchema(shareTransfersTable);
export type ShareTransferRow = typeof shareTransfersTable.$inferSelect;
