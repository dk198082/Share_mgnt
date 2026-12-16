import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { exportWorkbook, type ExcelExport } from '@/lib/excel-export';

export function ExportExcelButton({ data, disabled = false }: { data: ExcelExport; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function download() {
    if (busy || disabled || !data.rows.length) return;
    // Freeze the view at click time; polling/filter changes cannot change this file.
    const snapshot = { ...data, columns: [...data.columns], rows: data.rows.map(row => [...row]), context: [...data.context] };
    setBusy(true);
    setError('');
    try {
      const bytes = await exportWorkbook(snapshot);
      const blob = new Blob([new Uint8Array(bytes)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${data.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The export could not be created. Please retry.');
    } finally { setBusy(false); }
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <Button type="button" variant="outline" size="sm" onClick={download}
        disabled={busy || disabled || !data.rows.length} data-testid="button-export-excel">
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
        {busy ? 'Preparing Excel…' : `Export to Excel (${data.rows.length})`}
      </Button>
      {error && <p role="alert" className="max-w-sm text-xs text-destructive" data-testid="text-export-error">{error}</p>}
    </div>
  );
}
