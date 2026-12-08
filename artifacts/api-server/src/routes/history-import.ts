import { Router, type IRouter } from "express";
import ExcelJS from "exceljs";
import {
  AnalyzeHistoryImportBody, AnalyzeHistoryImportResponse, CommitHistoryImportBody, CommitHistoryImportResponse,
  ListHistoricalTransfersResponse, ListHistoryImportRunsResponse, DownloadHistoryImportTemplateQueryParams,
  ListHistoricalTransfersQueryParams,
} from "@workspace/api-zod";
import { CertificateError } from "../lib/certificates";
import { requireEmployee, requireEditor } from "../middlewares/employee";
import { importActor, requireImportAccess } from "../lib/legacy-import/access";
import { HISTORY_HEADERS } from "../lib/history-import/parse";
import { stageHistory, commitHistory, historyRuns, listHistoricalTransfers } from "../lib/history-import/service";

const router: IRouter = Router();
router.use("/settings/transfer-history-import", requireEmployee);
router.get("/historical-transfers", requireEmployee, async (req, res): Promise<void> => {
  const params = ListHistoricalTransfersQueryParams.safeParse(req.query);
  if (!params.success) { res.status(400).json({ error: "Invalid shareholder filter." }); return; }
  res.json(ListHistoricalTransfersResponse.parse(await listHistoricalTransfers(params.data.shareholderId)));
});
router.get("/settings/transfer-history-import/runs", async (_req, res): Promise<void> => {
  res.json(ListHistoryImportRunsResponse.parse(await historyRuns()));
});
router.post("/settings/transfer-history-import/analyze", requireEditor, async (req, res): Promise<void> => {
  const actor = importActor(req), mode = requireImportAccess(actor);
  const input = AnalyzeHistoryImportBody.strict().safeParse(req.body);
  if (!input.success || input.data.syntheticOnly !== (mode === "preview")) {
    res.status(400).json({ error: "Select one XLSX or CSV file and confirm the current environment's data boundary." }); return;
  }
  res.status(201).json(AnalyzeHistoryImportResponse.parse(await stageHistory(input.data.file, actor)));
});
router.post("/settings/transfer-history-import/runs/:id/commit", requireEditor, async (req, res): Promise<void> => {
  const actor = importActor(req), mode = requireImportAccess(actor);
  const input = CommitHistoryImportBody.strict().safeParse(req.body);
  const id = String(req.params.id);
  if (!/^history-import-[a-f0-9-]{36}$/.test(id)) { res.status(400).json({ error: "Invalid history import run ID." }); return; }
  if (!input.success || input.data.syntheticOnly !== (mode === "preview")) {
    res.status(400).json({ error: "Confirm the data boundary and review choices before committing." }); return;
  }
  res.json(CommitHistoryImportResponse.parse(await commitHistory(id, actor, input.data.acknowledgeWarnings, input.data.allowPartial)));
});
router.get("/settings/transfer-history-import/template", async (req, res): Promise<void> => {
  const input = DownloadHistoryImportTemplateQueryParams.safeParse(req.query);
  if (!input.success) { res.status(400).json({ error: "Choose xlsx or csv." }); return; }
  if (input.data.format === "csv") {
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", 'attachment; filename="Historical_Transfers_Template.csv"');
    res.send("\uFEFF" + HISTORY_HEADERS.join(",") + "\r\n"); return;
  }
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("Transfers");
  sheet.addRow(HISTORY_HEADERS);
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.columns.forEach(column => { column.width = 28; column.numFmt = "@"; });
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF214E43" } };
  const instructions = book.addWorksheet("Instructions");
  for (const line of [
    "History-only import: does not execute transfers or change balances, certificates, counters, approvals or emails.",
    "Columns A-H match the revised Transfers worksheet: ID, Recipient Name, recipient certificate, date, quantity, Source Name, Source Certificate ID, Class.",
    "Source Certificate ID is in G. Columns are matched by heading, not position; the previous layout is still supported.",
    "I-K (historical_price_per_share, lookup_certificate_id, lookup_status) are ignored. Optional evidence_reference is at L and transfer_group_id at M.",
    "Class at H accepts Common or Preferred and is kept even when certificates are missing or have a different current class. Blank Class uses linked certificates when possible; otherwise it remains unknown. Optional reason is at N.",
    "Required: legacy_transfer_id, source_certificate_id, recipient_certificate_id, transfer_date, quantity.",
    "Names are retained as supplied; blanks use the linked certificate shareholder's name. Certificate IDs determine the shareholder links.",
    "Missing historical certificates are allowed. Their supplied IDs and names are saved as unlinked history; no current records are created or changed.",
    "No name, class, share-total or chronology comparisons against current certificates. Duplicate-ID protection and basic field checks remain.",
    "One row per source-to-recipient movement, with a stable unique legacy_transfer_id per row. Group related rows with transfer_group_id if desired.",
    "Dates: YYYY-MM-DD (including old dates). Quantity: positive, up to 2 decimal places.",
    "reason, evidence_reference and transfer_group_id are optional. No prices or allocation worksheet required.",
    "Only the Transfers worksheet is read. Lookup sheets and Transfer_Allocations are ignored.",
    "Review warnings, correct rejected rows or explicitly select valid rows only. Exact repeats are skipped; changed Unique IDs are never overwritten.",
    "Real files must remain in approved Azure/SharePoint. Use fictional data only in Replit.",
  ]) instructions.addRow([line]);
  instructions.getColumn(1).width = 125;
  res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.set("Content-Disposition", 'attachment; filename="Historical_Transfers_Template.xlsx"');
  res.send(Buffer.from(await book.xlsx.writeBuffer()));
});
const historyError: import("express").ErrorRequestHandler = (error, req, res, _next) => {
  if (error instanceof CertificateError) { res.status(error.status).json({ error: error.message }); return; }
  const databaseCode = (error as { cause?: { code?: unknown }; code?: unknown })?.cause?.code ?? (error as { code?: unknown })?.code;
  const safeCode = typeof databaseCode === "string" && /^[0-9A-Z]{5}$/.test(databaseCode) ? databaseCode : undefined;
  req.log.error({ errorType: error instanceof Error ? error.name : "Error", databaseCode: safeCode }, "Historical transfer import failed");
  res.status(safeCode === "42P01" ? 503 : 500).json({
    error: safeCode === "42P01"
      ? "Unified transfer history storage is not installed. IT must apply the reviewed transfer-history database migrations before using this feature."
      : "Historical transfer operation failed. No partial history commit was saved. Check run history and the server log before retrying.",
  });
};
router.use("/settings/transfer-history-import", historyError);
router.use("/historical-transfers", historyError);
export default router;
