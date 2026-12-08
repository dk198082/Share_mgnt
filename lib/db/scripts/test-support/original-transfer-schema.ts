// Pre-consolidation schema used only to exercise the production migration.
import { pgTable, text, numeric, date, timestamp, check, index, jsonb } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { certificatesTable, shareholdersTable } from "../../src/schema/index";

export const originalShareTransfers = pgTable("share_transfers", {
  id: text("id").primaryKey(),
  sourceCertificateId: text("source_certificate_id").notNull().references(() => certificatesTable.id, { onDelete: "restrict" }),
  sources: jsonb("sources"),
  recipientCertificateId: text("recipient_certificate_id").notNull().unique().references(() => certificatesTable.id, { onDelete: "restrict" }),
  originatorId: text("originator_id").notNull().references(() => shareholdersTable.id, { onDelete: "restrict" }),
  recipientId: text("recipient_id").notNull().references(() => shareholdersTable.id, { onDelete: "restrict" }),
  originatorName: text("originator_name").notNull(),
  recipientName: text("recipient_name").notNull(),
  shareClass: text("share_class").notNull(),
  quantity: numeric("quantity", { precision: 15, scale: 2 }).notNull(),
  transferDate: date("transfer_date").notNull(),
  reason: text("reason").notNull().default(""),
  attachments: jsonb("attachments").notNull().default([]),
  pricePerShare: text("price_per_share"),
  requestId: text("request_id").notNull().unique(),
  requestFingerprint: text("request_fingerprint").notNull(),
  recordedBy: text("recorded_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  check("transfer_different_owners", sql`${t.originatorId} <> ${t.recipientId}`),
  check("transfer_positive_quantity", sql`${t.quantity} > 0::numeric AND ${t.quantity} <= 1000000000000::numeric`),
  index("transfer_originator_index").on(t.originatorId),
  index("transfer_recipient_index").on(t.recipientId),
]);
