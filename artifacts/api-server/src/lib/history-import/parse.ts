import ExcelJS from "exceljs";
import { CertificateError } from "../certificates";
import { validateArchive, digest, type SourceFile } from "../legacy-import/workbooks";
import { parseShareQuantity } from "@workspace/share-quantities";

export const HISTORY_VERSION = "history-only-5";
export const HISTORY_HEADERS = [
  "legacy_transfer_id", "Recipient Name", "recipient_certificate_id", "transfer_date",
  "quantity", "Source Name", "Source Certificate ID", "Class",
  "historical_price_per_share", "lookup_certificate_id", "lookup_status",
  "evidence_reference", "transfer_group_id", "reason",
];
export type RawHistoryRow = {
  rowNumber: number; legacyTransferId: string; senderName: string; recipientCertificateId: string;
  transferDate: string; quantityText: string; recipientName: string; evidenceReference: string;
  reason: string; sourceCertificateId: string; groupId: string; shareClassText: string; formulaFields: string[];
};
const aliases: Record<string, keyof Omit<RawHistoryRow, "rowNumber" | "formulaFields">> = {
  legacytransferid: "legacyTransferId", uniqueid: "legacyTransferId",
  sendername: "senderName", sourcename: "senderName", originatorname: "senderName",
  recipientcertificateid: "recipientCertificateId", transferdate: "transferDate", quantity: "quantityText",
  recipientname: "recipientName", evidencereference: "evidenceReference", reason: "reason",
  sourcecertificateid: "sourceCertificateId", transfergroupid: "groupId", groupid: "groupId",
  class: "shareClassText", shareclass: "shareClassText",
};
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const emptyRow = (): Omit<RawHistoryRow, "rowNumber" | "formulaFields"> => ({
  legacyTransferId: "", senderName: "", recipientCertificateId: "", transferDate: "",
  quantityText: "", recipientName: "", evidenceReference: "", reason: "", sourceCertificateId: "", groupId: "", shareClassText: "",
});
export function normalizeHistoryClass(value: string): "Common" | "Preferred" | null {
  const normalized = value.trim().toLowerCase();
  return normalized === "common" ? "Common" : normalized === "preferred" ? "Preferred" : null;
}

function csvRows(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], field = "", quoted = false, endedQuote = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { quoted = false; endedQuote = true; }
      else field += c;
    } else if (c === '"' && !field && !endedQuote) quoted = true;
    else if (c === ",") { row.push(field); field = ""; endedQuote = false; }
    else if (c === "\r" || c === "\n") {
      row.push(field); rows.push(row); row = []; field = ""; endedQuote = false;
      if (c === "\r" && text[i + 1] === "\n") i++;
    } else {
      if (c === '"' || endedQuote) throw new CertificateError(400, "CSV contains malformed quoting. Save it as a standard comma-separated UTF-8 file.");
      field += c;
    }
    if (field.length > 10000 || row.length > 100 || rows.length > 5001)
      throw new CertificateError(400, "Use at most 5,000 transfer rows and cells of at most 10,000 characters.");
  }
  if (quoted) throw new CertificateError(400, "CSV contains an unclosed quoted field.");
  if (field || row.length || endedQuote) rows.push([...row, field]);
  return rows;
}
function scalar(v: ExcelJS.CellValue): { text: string; formula: boolean } {
  if (v instanceof Date) return { text: Number.isFinite(v.getTime()) ? v.toISOString().slice(0, 10) : "", formula: false };
  if (v && typeof v === "object") {
    if ("formula" in v || "sharedFormula" in v || "error" in v) return { text: "", formula: true };
    if ("richText" in v) return { text: v.richText.map(p => p.text).join("").trim(), formula: false };
    if ("text" in v) return { text: v.text.trim(), formula: false };
    return { text: "", formula: true };
  }
  return { text: v == null ? "" : String(v).trim(), formula: false };
}
export function historyFingerprint(row: RawHistoryRow) {
  // Stable source facts, independent of row order or current shareholder names.
  const facts: (string | number)[] = [
    row.legacyTransferId, row.sourceCertificateId, row.recipientCertificateId,
    row.senderName, row.recipientName, row.transferDate,
    parseShareQuantity(row.quantityText) ?? row.quantityText, row.evidenceReference, row.reason, row.groupId,
  ];
  // Preserve fingerprints of older files without a Class heading/value.
  if (row.shareClassText) facts.push("shareClass", normalizeHistoryClass(row.shareClassText) ?? row.shareClassText.trim().toLowerCase());
  return digest(JSON.stringify(facts));
}
export async function parseHistoryFile(file: SourceFile) {
  if (!/^[^/\\\u0000-\u001f]+\.(xlsx|csv)$/i.test(file.name) || file.name.length > 255 ||
      !file.base64 || file.base64.length > 7_000_000 || file.base64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(file.base64))
    throw new CertificateError(400, "Choose one plain-named XLSX or UTF-8 CSV file, at most 5 MB.");
  const bytes = Buffer.from(file.base64, "base64");
  if (!bytes.length || bytes.length > 5 * 1024 * 1024 || bytes.toString("base64") !== file.base64)
    throw new CertificateError(400, "Invalid file encoding or file exceeds 5 MB.");
  const rows: RawHistoryRow[] = [];
  const consume = (headings: string[], values: (n: number) => { cells: { text: string; formula: boolean }[] }, rowCount: number) => {
    if (rowCount > 5001 || headings.length > 100) throw new CertificateError(400, "Use at most 5,000 transfer rows and 100 columns.");
    const fields = headings.map(h => aliases[key(h)]);
    const selected = fields.filter(Boolean);
    if (new Set(selected).size !== selected.length) throw new CertificateError(400, "A recognized column heading appears more than once.");
    for (const required of ["legacyTransferId", "recipientCertificateId", "transferDate", "quantityText"])
      if (!selected.includes(required as typeof selected[number])) throw new CertificateError(400, `Missing required column: ${required}. Download the history-only template.`);
    // Missing source heading deliberately gives row-level errors rather than
    // requiring edits to a legacy worksheet before a review is possible.
    for (let n = 2; n <= rowCount; n++) {
      const { cells } = values(n);
      const data = emptyRow(), formulaFields: string[] = [];
      fields.forEach((field, i) => {
        if (!field) return;
        const cell = cells[i] ?? { text: "", formula: false };
        if (cell.text.length > 10000) throw new CertificateError(400, `Row ${n} contains a field over 10,000 characters.`);
        data[field] = cell.text.trim();
        if (cell.formula) formulaFields.push(headings[i]);
      });
      if (Object.values(data).every(v => !v) && !formulaFields.length) continue;
      rows.push({ rowNumber: n, ...data, formulaFields });
    }
  };
  if (/\.csv$/i.test(file.name)) {
    const text = new TextDecoder("utf-8", { fatal: true });
    let data: string[][];
    try { data = csvRows(text.decode(bytes).replace(/^\uFEFF/, "")); }
    catch (e) { if (e instanceof CertificateError) throw e; throw new CertificateError(400, "Save CSV files using UTF-8 encoding."); }
    consume(data[0] ?? [], n => ({ cells: (data[n - 1] ?? []).map(text => ({ text, formula: false })) }), data.length);
  } else {
    validateArchive(bytes);
    const book = new ExcelJS.Workbook();
    try { await book.xlsx.load(bytes as unknown as ExcelJS.Buffer); }
    catch { throw new CertificateError(400, "The XLSX workbook could not be read. Save a standard Excel workbook and try again."); }
    const sheets = book.worksheets.filter(s => s.name.trim().toLowerCase() === "transfers");
    if (sheets.length !== 1) throw new CertificateError(400, "Supply exactly one worksheet named Transfers.");
    const sheet = sheets[0];
    const headings: string[] = [];
    sheet.getRow(1).eachCell({ includeEmpty: true }, c => headings.push(scalar(c.value).text));
    consume(headings, n => {
      const cells = headings.map((_, i) => {
        const c = sheet.getRow(n).getCell(i + 1);
        // Excel serial dates are accepted only in the date column.
        if (aliases[key(headings[i])] === "transferDate" && typeof c.value === "number" && Number.isInteger(c.value)) {
          const offset = book.properties.date1904 ? 24107 : 25569;
          const d = new Date((c.value - offset) * 86400000);
          return { text: Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : "", formula: false };
        }
        return scalar(c.value);
      });
      return { cells };
    }, sheet.rowCount);
  }
  if (!rows.length) throw new CertificateError(400, "The Transfers sheet or CSV has no populated transfer rows.");
  return { rows, sha256: digest(bytes), bytes };
}
