export type ExportCell = string | number | null;
export type ExportColumn = { label: string; format?: 'date' | 'number' };
export type ExcelExport = {
  title: string;
  columns: ExportColumn[];
  rows: ExportCell[][];
  context: string[];
};

/** Explicit scalar cells only: user text is never interpreted as a formula/link. */
export async function exportWorkbook(spec: ExcelExport, generatedAt = new Date()) {
  if (!spec.columns.length || spec.rows.length > 1_048_575) throw new Error('This export exceeds Excel worksheet limits.');
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  book.title = spec.title;
  book.created = generatedAt;
  const sheet = book.addWorksheet('Data', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = spec.columns.map(c => ({
    header: c.label, width: Math.min(48, Math.max(20, c.label.length + 4)),
    style: { numFmt: c.format === 'date' ? 'yyyy-mm-dd' : c.format === 'number' ? '#,##0.##' : 'General' },
  }));
  for (const values of spec.rows) {
    if (values.length !== spec.columns.length) throw new Error('Export columns do not match the selected data.');
    sheet.addRow(values.map((value, index) => {
      if (value === null) return null;
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new Error('The export contains an invalid number.');
        // Retain large numbers as text rather than let Excel round them.
        const exceedsExcelPrecision = (Number.isInteger(value) && Math.abs(value) >= 1e15) ||
          String(value).replace(/[-.]/g, '').replace(/^0+/, '').length > 15;
        return exceedsExcelPrecision ? String(value) : value;
      }
      if (typeof value !== 'string') throw new Error('The export contains an unsupported value.');
      if (value.length > 32_767) throw new Error('A text value exceeds Excel’s cell limit. Narrow the export.');
      if (spec.columns[index].format === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        const day = new Date(`${value}T00:00:00Z`);
        if (Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value) return day;
      }
      return value; // ExcelJS writes literal strings, including =, +, -, @.
    }));
  }
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF193B40' } };
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, sheet.rowCount), column: spec.columns.length } };
  const notes = book.addWorksheet('Notes');
  notes.getColumn(1).width = 110;
  [
    spec.title, `Generated: ${generatedAt.toISOString()}`, `Exported records: ${spec.rows.length}`,
    ...spec.context,
    'Only the filtered records shown in the application are exported, in their displayed order.',
    'This is a downloaded snapshot, not a live connection. Confidential — authorized employee use only.',
    'Full SSNs, private document links, signature images, and authentication credentials are excluded (SSNs appear masked only).',
    'Text and identifiers are literal strings, never executable formulas. Dates use yyyy-mm-dd.',
  ].forEach(note => { notes.addRow([note]); });
  return book.xlsx.writeBuffer();
}
