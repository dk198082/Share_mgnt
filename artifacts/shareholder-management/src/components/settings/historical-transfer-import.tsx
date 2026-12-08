import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Lock, Upload, X } from 'lucide-react';
import {
  useGetLegacyImportStatus, useListHistoryImportRuns, useAnalyzeHistoryImport, useCommitHistoryImport,
  getGetLegacyImportStatusQueryKey, getListHistoryImportRunsQueryKey, getListHistoricalTransfersQueryKey,
  type HistoryImportRun,
} from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { useCanWrite } from '@/lib/authorization';
import { Note, LoadError, PanelHead } from './common';
import { downloadCsv, fmtQty } from '@/components/historical-transfer-history';

const MAX = 5 * 1024 * 1024;
const when = (s: string | null) => (s ? new Date(s).toLocaleString() : '—');
const errMsg = (e: unknown, fb: string) => {
  if (e && typeof e === 'object') {
    const d = (e as { data?: unknown }).data;
    if (d && typeof d === 'object' && 'error' in d && typeof (d as { error: unknown }).error === 'string') return (d as { error: string }).error;
    if ('message' in e) { const m = String((e as { message: unknown }).message); if (m) return m.includes('Failed to fetch') ? 'Network error: the server could not be reached. Check your connection and retry.' : m; }
  }
  return fb;
};
function readBase64(file: File) {
  return new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result); res(s.slice(s.indexOf(',') + 1)); };
    r.onerror = () => rej(new Error(`Could not read ${file.name}.`));
    r.readAsDataURL(file);
  });
}
const PILL: Record<string, string> = {
  ready: 'border-primary/25 bg-primary/[0.06] text-primary', blocked: 'border-destructive/30 bg-destructive/5 text-destructive',
  committed: 'border-border bg-muted text-foreground', rejected: 'border-destructive/30 bg-destructive/5 text-destructive', skipped: 'border-border bg-muted text-muted-foreground',
};
const Pill = ({ s, id }: { s: string; id: string }) => <span className={cn('inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-medium capitalize', PILL[s])} data-testid={id}>{s}</span>;

export function HistoricalTransferImportPanel() {
  const canWrite = useCanWrite();
  const qc = useQueryClient();
  const status = useGetLegacyImportStatus({ query: { queryKey: getGetLegacyImportStatusQueryKey(), staleTime: 10000, refetchInterval: 30000 } });
  const runs = useListHistoryImportRuns({ query: { queryKey: getListHistoryImportRunsQueryKey(), staleTime: 10000, refetchInterval: 30000 } });
  const analyze = useAnalyzeHistoryImport();
  const commit = useCommitHistoryImport();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [attest, setAttest] = useState(false);
  const [reading, setReading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [ackWarn, setAckWarn] = useState(false);
  const [ackPartial, setAckPartial] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [commitErr, setCommitErr] = useState<string | null>(null);

  const enabled = status.data?.enabled === true;
  const syntheticOnly = status.data?.requiresSyntheticData !== false;
  const writable = enabled && canWrite;
  const lower = file?.name.toLowerCase() ?? '';
  const fileProblem = !file ? null : !(lower.endsWith('.xlsx') || lower.endsWith('.csv')) ? 'Only a single .xlsx or .csv file is accepted.' : file.size > MAX ? `File is ${(file.size / 1048576).toFixed(2)} MB; the limit is 5 MB.` : file.size === 0 ? 'File is empty.' : null;
  const runList = runs.data ?? [];
  const sel = runList.find((r) => r.id === selId) ?? null;
  const busy = reading || analyze.isPending;

  const pick = (f: File | null) => { setFile(f); setAttest(false); setErr(null); analyze.reset(); };
  const select = (id: string | null) => { setSelId(id); setAckWarn(false); setAckPartial(false); setCommitErr(null); };

  const stage = async () => {
    if (!writable || !file || fileProblem || !attest || busy) return;
    setErr(null); setReading(true);
    let base64: string;
    try { base64 = await readBase64(file); } catch (e) { setErr(errMsg(e, 'Could not read the file.')); setReading(false); return; }
    setReading(false);
    try {
      const run = await analyze.mutateAsync({ data: { file: { name: file.name, base64 }, syntheticOnly } });
      qc.setQueryData<HistoryImportRun[]>(getListHistoryImportRunsQueryKey(), (o) => [run, ...(o ?? []).filter((r) => r.id !== run.id)]);
      qc.invalidateQueries({ queryKey: getListHistoryImportRunsQueryKey() });
      select(run.id); setFile(null); setAttest(false);
    } catch (e) { setErr(errMsg(e, 'Validation request failed. Nothing was staged.')); }
  };

  const doCommit = async () => {
    if (!sel || commit.isPending) return;
    setCommitErr(null);
    try {
      const run = await commit.mutateAsync({ id: sel.id, data: { syntheticOnly, acknowledgeWarnings: ackWarn || sel.warningCount === 0, allowPartial: ackPartial } });
      qc.setQueryData<HistoryImportRun[]>(getListHistoryImportRunsQueryKey(), (o) => (o ?? []).map((r) => (r.id === run.id ? run : r)));
      setConfirm(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: getListHistoryImportRunsQueryKey() }),
        qc.invalidateQueries({ queryKey: getListHistoricalTransfersQueryKey() }),
        qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && /audit|history|activity|transfers|certificates/.test(q.queryKey[0] as string) }),
      ]);
    } catch (e) { setConfirm(false); setCommitErr(errMsg(e, 'Commit failed. No history rows were confirmed.')); }
  };

  return (
    <div className="space-y-8" data-testid="panel-historical-transfer-import">
      <PanelHead n="05" title="Historical transfer import" sub="Add past transfers as history-only records so ownership lineage is readable. Balances are never touched."
        actions={<div className="flex gap-2">
          <Button variant="outline" size="sm" asChild><a href="/api/settings/transfer-history-import/template?format=xlsx" download data-testid="link-history-template-xlsx"><Download className="mr-2 h-3.5 w-3.5" />XLSX template</a></Button>
          <Button variant="outline" size="sm" asChild><a href="/api/settings/transfer-history-import/template?format=csv" download data-testid="link-history-template-csv"><Download className="mr-2 h-3.5 w-3.5" />CSV template</a></Button>
        </div>} />

      <Note>
        <p className="mb-2">Missing historical certificates are allowed. Both certificate IDs and supplied names are kept; only exact IDs already in the app create shareholder links. No name, class, share-total or chronology comparisons are required. Unlinked records remain visible in Transfer History and Reports, not under a guessed shareholder.</p>
        <p className="font-medium text-foreground">File layout</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          <li>One .xlsx or .csv file, 5 MB maximum.</li>
          <li>Only the <span className="font-mono">Transfers</span> worksheet is read. The revised layout has <strong>Recipient Name in B</strong>, <strong>Source Name in F</strong>, <strong>Source Certificate ID in G</strong> and <strong>Class in H</strong>. Columns are matched by heading, so the previous layout still works.</li>
          <li><strong>Class</strong> accepts Common or Preferred and is kept even for unlinked records. If blank, class comes from linked certificates when possible; otherwise it remains Unknown. A supplied class is not compared against today's certificates.</li>
          <li>Price and lookup columns I–K are ignored. Optional <span className="font-mono">evidence_reference</span> and <span className="font-mono">transfer_group_id</span> can follow them in L–M, and <span className="font-mono">reason</span> in N.</li>
          <li>Source lookup sheets and <span className="font-mono">Transfer_Allocations</span> are not read.</li>
          <li>Exact duplicates of already-recorded history are skipped safely. Example synthetic row: T-0001, C-101 to C-205, 1,250.5 shares, 2009-04-17.</li>
        </ul>
      </Note>
      {!canWrite && <Note>Read-only access. Staging or committing requires the Shareholder Management Read / Write entitlement. Past runs remain viewable.</Note>}

      {status.isLoading ? <Skeleton className="h-16 w-full" /> : status.isError ? (
        <LoadError message={errMsg(status.error, 'Could not load import availability.')} onRetry={() => status.refetch()} testId="error-history-import-status" />
      ) : (
        <div className={cn('flex items-start gap-3 rounded-md border px-4 py-3 text-sm', enabled ? 'border-border bg-card' : 'border-accent/30 bg-accent/5')} data-testid="text-history-import-status">
          {enabled ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" /> : <Lock className="mt-0.5 h-4 w-4 shrink-0 text-accent" />}
          <div><span className="font-medium">{enabled ? 'Upload available' : 'Upload disabled'}</span><span className="ml-2 font-mono text-[11px] uppercase text-muted-foreground">{status.data?.environment}</span>
            <p className="text-foreground/75">{status.data?.message}{!enabled && ' Already recorded history remains readable.'}</p></div>
        </div>
      )}

      <section className={cn('rounded-lg border border-card-border bg-card p-5 md:p-6', !writable && 'opacity-60')} aria-disabled={!writable}>
        <h3 className="font-display text-lg">1. Select file</h3>
        <input ref={inputRef} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" aria-label="History file"
          disabled={!writable || busy} onChange={(e) => { pick(e.target.files?.[0] ?? null); e.target.value = ''; }} data-testid="input-history-file" />
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={!writable || busy} onClick={() => inputRef.current?.click()} data-testid="button-choose-history-file"><FileSpreadsheet className="mr-2 h-4 w-4" />{file ? 'Choose different file' : 'Choose file'}</Button>
          {file && <><span className="text-sm" data-testid="text-history-file">{file.name} <span className="tnum font-mono text-xs text-muted-foreground">{(file.size / 1024).toFixed(1)} KB</span></span>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => pick(null)} aria-label="Clear file" data-testid="button-clear-history-file"><X className="h-4 w-4" /></Button></>}
        </div>
        {fileProblem && <p role="alert" className="mt-3 flex items-center gap-2 text-sm text-destructive" data-testid="text-history-file-error"><AlertCircle className="h-4 w-4" />{fileProblem}</p>}
        <label className="mt-5 flex items-start gap-3 text-sm">
          <Checkbox checked={attest} disabled={!writable || busy} onCheckedChange={(v) => setAttest(v === true)} className="mt-0.5" data-testid="checkbox-history-attest" />
          <span>{syntheticOnly ? 'I confirm this file is fully synthetic sample data and contains no real personal information.' : 'I am authorized to process this real transfer history in Azure and have approval to stage it for review.'}</span>
        </label>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button disabled={!writable || !file || !!fileProblem || !attest || busy} onClick={stage} data-testid="button-stage-history">
            <Upload className="mr-2 h-4 w-4" />{reading ? 'Reading file…' : analyze.isPending ? 'Validating…' : 'Stage and validate'}
          </Button>
          <span className="text-xs text-muted-foreground">Creates a review run only.</span>
        </div>
        {err && <p role="alert" className="mt-3 flex items-center gap-2 text-sm text-destructive" data-testid="text-history-stage-error"><AlertCircle className="h-4 w-4 shrink-0" />{err}</p>}
      </section>

      {sel && <RunReview run={sel} writable={writable} ackWarn={ackWarn} setAckWarn={setAckWarn} ackPartial={ackPartial} setAckPartial={setAckPartial}
        committing={commit.isPending} commitErr={commitErr} onCommit={() => { setCommitErr(null); setConfirm(true); }} onClose={() => select(null)} />}

      <section>
        <h3 className="font-display text-lg">Run history</h3>
        <p className="mt-1 text-sm text-muted-foreground">Staged and committed runs are retained. Select one to reopen it.</p>
        <div className="mt-4">
          {runs.isLoading ? <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
            : runs.isError ? <LoadError message={errMsg(runs.error, 'Could not load history import runs.')} onRetry={() => runs.refetch()} testId="error-history-runs" />
            : !runList.length ? <div className="ruled rounded-lg border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground" data-testid="empty-history-runs">No history import runs yet.</div>
            : (
              <ul className="divide-y divide-border overflow-hidden rounded-lg border border-card-border bg-card">
                {runList.map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => select(r.id)} aria-pressed={r.id === selId}
                      className={cn('flex w-full flex-col gap-1 px-4 py-3 text-left text-sm transition-colors hover:bg-muted/60 sm:flex-row sm:items-center sm:justify-between', r.id === selId && 'bg-muted')} data-testid={`row-history-run-${r.id}`}>
                      <span className="flex min-w-0 items-center gap-2"><Pill s={r.status} id={`status-history-run-${r.id}`} /><span className="truncate">{r.filename}</span><span className="font-mono text-[10px] uppercase text-muted-foreground">{r.mode}</span></span>
                      <span className="flex flex-wrap gap-x-4 text-xs text-muted-foreground"><span>{when(r.createdAt)}</span><span>{r.operatorName}</span><span className="tnum">{r.readyCount} ready · {r.rejectedCount} rejected · {r.skippedCount} skipped</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </div>
      </section>

      <Dialog open={confirm} onOpenChange={(o) => !commit.isPending && setConfirm(o)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="font-display">Commit historical transfers?</DialogTitle>
            <DialogDescription>Rows are recorded as history only.</DialogDescription>
          </DialogHeader>
          {sel && <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-md border border-border bg-border text-center">
            {([['Accepted', sel.readyCount], ['Rejected', sel.rejectedCount], ['Skipped', sel.skippedCount]] as const).map(([k, v]) => (
              <div key={k} className="bg-card px-2 py-3"><dt className="text-[11px] uppercase text-muted-foreground">{k}</dt><dd className="tnum font-display text-xl" data-testid={`text-confirm-${k.toLowerCase()}`}>{v}</dd></div>))}
          </dl>}
          <p className="text-sm text-foreground/80">No balances, certificates, certificate counters, approvals or emails will change. Only accepted rows are added; rejected and skipped rows are not recorded.</p>
          <DialogFooter>
            <Button variant="outline" disabled={commit.isPending} onClick={() => setConfirm(false)} data-testid="button-cancel-history-commit">Cancel</Button>
            <Button disabled={commit.isPending} onClick={doCommit} data-testid="button-confirm-history-commit">{commit.isPending ? 'Committing…' : 'Commit history'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function RunReview({ run, writable, ackWarn, setAckWarn, ackPartial, setAckPartial, committing, commitErr, onCommit, onClose }: {
  run: HistoryImportRun; writable: boolean; ackWarn: boolean; setAckWarn: (v: boolean) => void; ackPartial: boolean; setAckPartial: (v: boolean) => void;
  committing: boolean; commitErr: string | null; onCommit: () => void; onClose: () => void;
}) {
  const [filter, setFilter] = useState<'all' | 'rejected'>('all');
  const shown = filter === 'all' ? run.rows : run.rows.filter((r) => r.status === 'rejected');
  const needsWarn = run.warningCount > 0;
  const needsPartial = run.rejectedCount > 0;
  const needsRestage = run.rows.some(r => !r.linkStatus || r.shareClass === undefined);
  const canCommit = writable && !needsRestage && run.status === 'ready' && run.readyCount > 0 && (!needsWarn || ackWarn) && (!needsPartial || ackPartial) && !committing;

  const exportRows = (only: boolean) => {
    const rows = only ? run.rows.filter((r) => r.status === 'rejected') : run.rows;
    downloadCsv(`history-run-${run.id}-${only ? 'rejected' : 'reviewed'}.csv`,
      ['legacy_transfer_id', 'Recipient Name', 'recipient_certificate_id', 'transfer_date', 'quantity', 'Source Name', 'Source Certificate ID', 'Class', 'historical_price_per_share', 'lookup_certificate_id', 'lookup_status', 'evidence_reference', 'transfer_group_id', 'reason', 'row_number', 'Status', 'Validation Details', 'Link Status'],
      rows.map((r) => [r.legacyTransferId, r.recipientName, r.recipientCertificateId, r.transferDate, r.quantity ?? r.messages.find(m => m.field === 'quantity' && m.severity === 'error')?.value ?? '', r.senderName, r.sourceCertificateId, r.messages.find(m => m.field === 'Class' && m.severity === 'error')?.value ?? r.shareClass ?? '', '', '', '', r.evidenceReference, r.groupId, r.reason, r.rowNumber, r.status,
        r.messages.map((m) => `${m.severity.toUpperCase()} ${m.field}${m.value ? ` "${m.value}"` : ''}: ${m.message}`).join(' | '), r.linkStatus ?? 'Previous review']));
  };

  return (
    <section className="rise rounded-lg border border-card-border bg-card p-5 md:p-6" data-testid="panel-history-run">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-display text-lg">2. Review run</h3>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><Pill s={run.status} id="status-history-run-selected" /><span>{run.filename}</span><span>by {run.operatorName}</span><span>{when(run.createdAt)}</span>{run.committedAt && <span>committed {when(run.committedAt)}</span>}</p>
          <p className="mt-1 break-all font-mono text-[11px] text-muted-foreground">sha256 {run.sha256}
            {run.objectPath && <> · <a className="underline" href={`/api/storage${run.objectPath}`} target="_blank" rel="noreferrer" data-testid="link-history-source">retained source</a></>}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => exportRows(false)} data-testid="button-download-reviewed"><Download className="mr-2 h-3.5 w-3.5" />Reviewed rows</Button>
          <Button variant="outline" size="sm" disabled={!run.rejectedCount} onClick={() => exportRows(true)} data-testid="button-download-rejected"><Download className="mr-2 h-3.5 w-3.5" />Rejected rows</Button>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close run" data-testid="button-close-history-run"><X className="h-4 w-4" /></Button>
        </div>
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-4">
        {([['Ready', run.readyCount], ['Rejected', run.rejectedCount], ['Skipped duplicates', run.skippedCount], ['Warnings', run.warningCount]] as const).map(([k, v]) => (
          <div key={k} className="bg-card px-3 py-3"><dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{k}</dt><dd className="tnum mt-1 font-display text-xl" data-testid={`text-history-count-${k.split(' ')[0].toLowerCase()}`}>{v}</dd></div>))}
      </dl>

      <div className="mt-5 flex gap-2" role="group" aria-label="Row filter">
        <Button size="sm" variant={filter === 'all' ? 'secondary' : 'ghost'} onClick={() => setFilter('all')} data-testid="button-filter-all-rows">All rows ({run.rows.length})</Button>
        <Button size="sm" variant={filter === 'rejected' ? 'secondary' : 'ghost'} onClick={() => setFilter('rejected')} data-testid="button-filter-rejected-rows">Rejected ({run.rejectedCount})</Button>
      </div>
      <div className="mt-2 max-h-[28rem] overflow-auto rounded-md border border-border">
        <table className="w-full min-w-[860px] text-sm">
          <thead className="sticky top-0 bg-muted text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <tr><th className="px-3 py-2">Row</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Date / ID</th><th className="px-3 py-2">From</th><th className="px-3 py-2">To</th><th className="px-3 py-2 text-right">Qty</th><th className="px-3 py-2">Class</th><th className="px-3 py-2">Validation</th></tr>
          </thead>
          <tbody className="divide-y divide-border">
            {shown.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-muted-foreground" data-testid="empty-history-rows">No rows to show.</td></tr>}
            {shown.map((r) => (
              <tr key={r.rowNumber} className={cn('align-top', r.status === 'rejected' && 'bg-destructive/[0.04]')} data-testid={`row-history-import-${r.rowNumber}`}>
                <td className="tnum px-3 py-2 font-mono text-xs">{r.rowNumber}</td>
                <td className="px-3 py-2"><Pill s={r.status} id={`status-history-row-${r.rowNumber}`} /><div className="mt-1 text-[11px] text-muted-foreground" data-testid={`status-history-links-${r.rowNumber}`}>{r.linkStatus === 'linked' ? 'Linked' : r.linkStatus === 'partial' ? 'Partially linked' : r.linkStatus === 'unlinked' ? 'Unlinked' : 'Previous review'}</div></td>
                <td className="px-3 py-2"><div className="tnum">{r.transferDate || '—'}</div><div className="font-mono text-[11px] text-muted-foreground">{r.legacyTransferId || '—'}</div></td>
                <td className="px-3 py-2"><div>{r.senderName || '—'}</div><div className="font-mono text-[11px] text-muted-foreground">{r.sourceCertificateId || '—'}</div></td>
                <td className="px-3 py-2"><div>{r.recipientName || '—'}</div><div className="font-mono text-[11px] text-muted-foreground">{r.recipientCertificateId || '—'}</div></td>
                <td className="tnum px-3 py-2 text-right">{r.quantity === null ? '—' : fmtQty(r.quantity)}</td>
                <td className="px-3 py-2" data-testid={`class-history-row-${r.rowNumber}`}>{r.messages.find(m => m.field === 'Class' && m.severity === 'error')?.value ?? r.shareClass ?? 'Unknown'}</td>
                <td className="px-3 py-2 text-xs">
                  {r.messages.length === 0 ? <span className="text-muted-foreground">OK</span> : <ul className="space-y-1">{r.messages.map((m, i) => (
                    <li key={i} className="flex gap-1.5">{m.severity === 'error' ? <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" aria-label="Error" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-label="Warning" />}
                      <span><span className="font-mono">{m.field}</span>{m.value && <span className="font-mono text-muted-foreground"> "{m.value}"</span>}: {m.message}</span></li>))}</ul>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {run.status === 'committed' ? (
        <p className="mt-6 flex items-center gap-2 text-sm" data-testid="text-history-run-committed"><CheckCircle2 className="h-4 w-4 text-primary" />Committed {when(run.committedAt)}. {run.readyCount} history rows recorded.</p>
      ) : (
        <div className="mt-6 border-t border-border pt-5">
          <h4 className="font-display text-lg">3. Commit</h4>
          {needsRestage && <Note tone="warn" className="mt-2">This file was reviewed under a previous importer version. Upload it again to read Class from column H and review the current results.</Note>}
          {run.status === 'blocked' ? <Note tone="warn" className="mt-2">This run is blocked. Correct the file and stage a new run.</Note>
            : run.readyCount === 0 ? <Note tone="warn" className="mt-2">No valid rows to commit. Correct the rejected rows and stage a new run.</Note>
            : <>
              {needsWarn && <label className="mt-3 flex items-start gap-3 text-sm"><Checkbox checked={ackWarn} disabled={committing || !writable} onCheckedChange={(v) => setAckWarn(v === true)} className="mt-0.5" data-testid="checkbox-history-ack-warnings" /><span>I have reviewed the {run.warningCount} warning{run.warningCount === 1 ? '' : 's'} and accept them.</span></label>}
              {needsPartial && <label className="mt-3 flex items-start gap-3 text-sm"><Checkbox checked={ackPartial} disabled={committing || !writable} onCheckedChange={(v) => setAckPartial(v === true)} className="mt-0.5" data-testid="checkbox-history-allow-partial" /><span>Import only the {run.readyCount} valid row{run.readyCount === 1 ? '' : 's'}. The {run.rejectedCount} rejected row{run.rejectedCount === 1 ? '' : 's'} will not be recorded.</span></label>}
              <Button className="mt-4 w-full sm:w-auto" disabled={!canCommit} onClick={onCommit} data-testid="button-commit-history">{committing ? 'Committing…' : 'Review and commit'}</Button>
            </>}
          {commitErr && <p role="alert" className="mt-3 flex items-center gap-2 text-sm text-destructive" data-testid="text-history-commit-error"><AlertCircle className="h-4 w-4 shrink-0" />{commitErr}</p>}
        </div>
      )}
    </section>
  );
}
