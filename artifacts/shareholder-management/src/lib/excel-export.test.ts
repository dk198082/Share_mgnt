import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { exportWorkbook, type ExcelExport } from './excel-export';

const spec = (rows: ExcelExport['rows']): ExcelExport => ({
  title: 'Filtered Shareholders',
  columns: [{ label: 'Identifier' }, { label: 'Name' }, { label: 'Shares', format: 'number' }, { label: 'Issue Date', format: 'date' }],
  rows, context: ['Family Line: Example', 'Sort: name descending'],
});
async function reopen(data: ExcelExport) {
  const bytes = await exportWorkbook(data, new Date('2026-12-15T12:00:00Z'));
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  return book;
}
test('Excel preserves supplied filtered row order, identifiers, fractional shares, dates, and export context', async () => {
  const book = await reopen(spec([['0010', 'Zulu', 2.5, '2024-09-19'], ['0002', 'Alpha', 0.01, null]]));
  const data = book.getWorksheet('Data')!;
  assert.equal(data.rowCount, 3);
  assert.equal(data.getCell('A2').value, '0010');
  assert.equal(data.getCell('B2').value, 'Zulu');
  assert.equal(data.getCell('B3').value, 'Alpha');
  assert.equal(data.getCell('C2').value, 2.5);
  assert.equal(data.getCell('C3').value, 0.01);
  assert.equal((data.getCell('D2').value as Date).toISOString(), '2024-09-19T00:00:00.000Z');
  assert.equal(data.getCell('D3').value, null);
  assert.equal(data.getCell('D2').numFmt, 'yyyy-mm-dd');
  assert.equal(data.views[0].state, 'frozen');
  assert.ok(data.autoFilter);
  const notes = JSON.stringify(book.getWorksheet('Notes')!.getSheetValues());
  assert.match(notes, /Exported records: 2/);
  assert.match(notes, /Family Line: Example/);
  assert.match(notes, /Sort: name descending/);
});
test('formula-like names and identifiers are literal text without formulas or hyperlinks', async () => {
  const attacks = ['=HYPERLINK("https://example.test","Open")', '+SUM(1,2)', '-1+2', '@SUM(1,2)', '\t=1+1'];
  const book = await reopen(spec(attacks.map((text, i) => [`00${i}`, text, 1, null])));
  const sheet = book.getWorksheet('Data')!;
  attacks.forEach((text, i) => {
    const cell = sheet.getCell(i + 2, 2);
    assert.equal(cell.value, text);
    assert.equal(cell.type, ExcelJS.ValueType.String);
    assert.equal(cell.formula, undefined);
    assert.equal(cell.hyperlink, undefined);
  });
});
test('Excel preserves values beyond its 15-digit precision as text', async () => {
  const book = await reopen(spec([['001', 'Example', 1234567890123456, null], ['002', 'Large', 1e20, null]]));
  assert.equal(book.getWorksheet('Data')!.getCell('C2').value, '1234567890123456');
  assert.equal(book.getWorksheet('Data')!.getCell('C3').value, '100000000000000000000');
});
test('invalid numbers and oversized cells fail explicitly instead of creating a misleading file', async () => {
  await assert.rejects(exportWorkbook(spec([['1', 'Example', NaN, null]])), /invalid number/);
  await assert.rejects(exportWorkbook(spec([['1', 'x'.repeat(32_768), 1, null]])), /cell limit/);
  await assert.rejects(exportWorkbook(spec([['1']])), /columns do not match/);
});
test('empty workbooks retain column headings and truthful zero-row notes', async () => {
  const book = await reopen(spec([]));
  assert.equal(book.getWorksheet('Data')!.rowCount, 1);
  assert.match(JSON.stringify(book.getWorksheet('Notes')!.getSheetValues()), /Exported records: 0/);
});
