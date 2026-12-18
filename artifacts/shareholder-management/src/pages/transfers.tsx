import { useMemo, useState } from 'react';
import { Link, useRoute } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import {
  useListTransfers, useListTransferRequests, useGetTransfer, useAttachTransferFiles,
  getListTransfersQueryKey, getListTransferRequestsQueryKey, getGetTransferQueryKey,
  type ShareTransfer, type TransferRequest,
} from '@workspace/api-client-react';
import { AlertCircle, ArrowLeft, ArrowRight, Paperclip, RefreshCw, Search } from 'lucide-react';
import { PageHeader } from '@/components/shell';
import { AppendAttachments, AttachmentList, StatusPill } from '@/components/attachments';
import { CertificatePdfList } from '@/components/certificate-pdfs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { errMsg, nf } from '@/lib/format';
import { LIVE, fmtDay, refreshRegistry } from '@/lib/registry-sync';
import { sourceLabel } from '@/lib/transfer-sources';
import { useCanWrite } from '@/lib/authorization';
import { ExportExcelButton } from '@/components/export-excel-button';

type Row = {
  key: string; recordId: string; href: string; status: 'Completed' | 'Pending' | 'Rejected';
  date: string; recorded: string; shareClass: string; quantity: number;
  fromId: string | null; fromName: string; toId: string | null; toName: string;
  sourceCertificateId: string; source: string; sourceBreakdown: string; dest: string | null;
  reason: string; pricePerShare: string; files: number; fileNames: string;
  imported?: boolean; legacyId?: string | null; linkStatus?: string;
  sourceCertificateLinkId?: string | null; recipientCertificateLinkId?: string | null;
  sourceFilename?: string | null; importedByName?: string | null;
  evidenceReference?: string; groupId?: string;
};

const formatSources = (primary: string, sources?: { certificateId: string; quantity: number }[] | null) =>
  sources?.length ? sources.map((s) => `${s.certificateId} (${s.quantity})`).join('; ') : primary;

const fromTransfer = (t: ShareTransfer): Row => ({
  key: `t-${t.id}`, recordId: t.id, href: `/transfers/${t.id}`, status: 'Completed', date: t.transferDate, recorded: t.createdAt,
  shareClass: t.shareClass ?? 'Unknown', quantity: t.quantity, fromId: t.originatorId, fromName: t.originatorName || 'Name not supplied',
  toId: t.recipientId, toName: t.recipientName,
  sourceCertificateId: t.sourceCertificateId, source: sourceLabel(t.sourceCertificateId, t.sources),
  sourceBreakdown: formatSources(t.sourceCertificateId, t.sources), dest: t.recipientCertificateId,
  reason: t.reason, pricePerShare: t.pricePerShare ?? '', files: t.attachments?.length ?? 0,
  fileNames: (t.attachments ?? []).map((d) => d.name).join('; '),
  imported: t.recordKind === 'imported', legacyId: t.legacyTransferId,
  sourceCertificateLinkId: t.sourceCertificateLinkId ?? null,
  recipientCertificateLinkId: t.recipientCertificateLinkId ?? null,
  sourceFilename: t.sourceFilename ?? null, importedByName: t.importedByName ?? null,
  evidenceReference: t.evidenceReference ?? '', groupId: t.groupId ?? '',
  linkStatus: t.sourceCertificateLinkId && t.recipientCertificateLinkId ? 'Linked' : t.sourceCertificateLinkId || t.recipientCertificateLinkId ? 'Partially linked' : 'Unlinked',
});
const fromRequest = (r: TransferRequest): Row => ({
  key: `r-${r.id}`, recordId: r.id, href: r.completedTransferId ? `/transfers/${r.completedTransferId}` : `/sign-off-requests/${r.id}`,
  status: r.status, date: r.input.transferDate, recorded: r.createdAt, shareClass: r.shareClass, quantity: r.input.quantity,
  fromId: r.originatorId, fromName: r.originatorName, toId: r.recipientId, toName: r.recipientName,
  sourceCertificateId: r.sourceCertificateId, source: sourceLabel(r.sourceCertificateId, r.input.sources),
  sourceBreakdown: formatSources(r.sourceCertificateId, r.input.sources), dest: r.recipientCertificateId,
  reason: r.input.reason ?? '', pricePerShare: r.input.pricePerShare ?? '', files: r.input.attachments?.length ?? 0,
  fileNames: (r.input.attachments ?? []).map((d) => d.name).join('; '),
});

export default function Transfers() {
  const [, params] = useRoute('/transfers/:id');
  return params ? <TransferDetail key={params.id} id={params.id} /> : <TransferHistory />;
}

function TransferHistory() {
  const transfers = useListTransfers({ query: { queryKey: getListTransfersQueryKey(), ...LIVE } });
  const requests = useListTransferRequests(undefined, { query: { queryKey: getListTransferRequestsQueryKey(), ...LIVE } });
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('all');
  const [cls, setCls] = useState('all');
  const [from, setFrom] = useState('all');
  const [to, setTo] = useState('all');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');

  const rows = useMemo(() => {
    const t = transfers.data ?? [];
    const ids = new Set(t.map((x) => x.id));
    const out = t.map(fromTransfer);
    for (const r of requests.data ?? []) {
      if (r.status === 'Completed' && r.completedTransferId && ids.has(r.completedTransferId)) continue;
      out.push(fromRequest(r));
    }
    return out.sort((a, b) => b.date.localeCompare(a.date) || b.recorded.localeCompare(a.recorded));
  }, [transfers.data, requests.data]);

  const holders = useMemo(() => {
    const m = new Map<string, string>();
    rows.forEach((r) => { if (r.fromId) m.set(r.fromId, r.fromName); if (r.toId) m.set(r.toId, r.toName); });
    return [...m].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  const shown = rows.filter((r) => {
    if (status !== 'all' && r.status !== status) return false;
    if (cls !== 'all' && r.shareClass !== cls) return false;
    if (from !== 'all' && r.fromId !== from) return false;
    if (to !== 'all' && r.toId !== to) return false;
    if (start && r.date.slice(0, 10) < start) return false;
    if (end && r.date.slice(0, 10) > end) return false;
    const s = q.trim().toLowerCase();
    return !s || [r.source, r.dest ?? '', r.fromName, r.toName, r.reason, r.legacyId ?? ''].some((v) => v.toLowerCase().includes(s));
  });

  const loading = transfers.isLoading || requests.isLoading;
  const error = transfers.isError || requests.isError;
  const filtered = q || status !== 'all' || cls !== 'all' || from !== 'all' || to !== 'all' || start || end;
  const clear = () => { setQ(''); setStatus('all'); setCls('all'); setFrom('all'); setTo('all'); setStart(''); setEnd(''); };

  return (
    <div>
      <PageHeader eyebrow="Registry" title="Transfer History" actions={<ExportExcelButton disabled={loading || error} data={{
        title: 'Transfer History',
        columns: [
          { label: 'Record ID' }, { label: 'Record Type' }, { label: 'Status' }, { label: 'Transfer Date', format: 'date' },
          { label: 'Source Certificate ID' }, { label: 'Source Breakdown' }, { label: 'Recipient Certificate ID' },
          { label: 'Sender ID' }, { label: 'Sender' }, { label: 'Recipient ID' }, { label: 'Recipient' },
          { label: 'Share Class' }, { label: 'Quantity', format: 'number' }, { label: 'Price Per Share' },
          { label: 'Reason' }, { label: 'Documents Count', format: 'number' }, { label: 'Document Names' },
          { label: 'Source Certificate Link ID' }, { label: 'Recipient Certificate Link ID' },
          { label: 'Link Status' }, { label: 'Legacy Transfer ID' }, { label: 'Import Source File' },
          { label: 'Imported By' }, { label: 'Evidence Reference' }, { label: 'Transfer Group ID' }, { label: 'Recorded' },
        ],
        rows: shown.map(r => [
          r.recordId,
          r.imported ? 'Imported history (evidence only)' : r.key.startsWith('r-') ? 'Approval request' : 'Ledger transfer',
          r.status, r.date, r.sourceCertificateId, r.sourceBreakdown, r.dest ?? '',
          r.fromId ?? '', r.fromName, r.toId ?? '', r.toName,
          r.shareClass, r.quantity, r.pricePerShare, r.reason, r.files, r.fileNames,
          r.sourceCertificateLinkId ?? '', r.recipientCertificateLinkId ?? '',
          r.imported ? r.linkStatus ?? '' : '', r.legacyId ?? '', r.sourceFilename ?? '',
          r.importedByName ?? '', r.evidenceReference ?? '', r.groupId ?? '', r.recorded,
        ]),
        context: [`Search: ${q || 'None'}`, `Status: ${status}`, `Share class: ${cls}`,
          `Sender: ${from === 'all' ? 'Any' : holders.find(([id]) => id === from)?.[1] ?? from}`,
          `Recipient: ${to === 'all' ? 'Any' : holders.find(([id]) => id === to)?.[1] ?? to}`,
          `From: ${start || 'Any date'}`, `To: ${end || 'Any date'}`, 'Sort: Transfer date descending, then recorded timestamp descending.',
          'Imported history is evidence only. Pending and rejected requests do not change current balances.'],
      }} />} />
      <div className="space-y-4 px-4 py-6 md:px-10">
        <ul className="w-full list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Company-wide transfers, including requests awaiting all configured sign-offs.</li>
          <li>One history list includes application transfers and imported history. Importing old records does not change current balances.</li>
          <li>CEO and CFO signatures on older requests are kept as historical record.</li>
        </ul>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Certificate ID, holder or reason" className="pl-9" data-testid="input-search-transfers" />
          </div>
          <Select value={status} onValueChange={setStatus}><SelectTrigger data-testid="select-filter-status"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All statuses</SelectItem><SelectItem value="Completed">Completed</SelectItem><SelectItem value="Pending">Pending</SelectItem><SelectItem value="Rejected">Rejected</SelectItem></SelectContent></Select>
          <Select value={cls} onValueChange={setCls}><SelectTrigger data-testid="select-filter-class"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All classes</SelectItem><SelectItem value="Common">Common</SelectItem><SelectItem value="Preferred">Preferred</SelectItem><SelectItem value="Unknown">Unknown</SelectItem></SelectContent></Select>
          <Select value={from} onValueChange={setFrom}><SelectTrigger data-testid="select-filter-from"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Any sender</SelectItem>{holders.map(([id, n]) => <SelectItem key={id} value={id}>From {n}</SelectItem>)}</SelectContent></Select>
          <Select value={to} onValueChange={setTo}><SelectTrigger data-testid="select-filter-to"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Any recipient</SelectItem>{holders.map(([id, n]) => <SelectItem key={id} value={id}>To {n}</SelectItem>)}</SelectContent></Select>
          <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} aria-label="From date" data-testid="input-filter-start" />
          <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} aria-label="To date" data-testid="input-filter-end" />
        </div>
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span className="tnum" data-testid="text-transfer-count">{loading ? 'Loading…' : `${shown.length} of ${rows.length}`}</span>
          {filtered && <button type="button" onClick={clear} className="text-accent hover:underline" data-testid="button-clear-filters">Clear filters</button>}
        </div>

        {loading ? (
          <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
        ) : error ? (
          <div className="flex flex-col items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 py-8 text-sm">
            <AlertCircle className="h-5 w-5 text-destructive" />
            <span className="text-destructive">{errMsg(transfers.error ?? requests.error, 'Transfer history could not be loaded.')}</span>
            <Button variant="outline" size="sm" onClick={() => { transfers.refetch(); requests.refetch(); }} data-testid="button-retry-transfers"><RefreshCw className="mr-1 h-3.5 w-3.5" />Retry</Button>
          </div>
        ) : shown.length === 0 ? (
          <div className="rounded-md border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
            {rows.length ? 'No transfers match these filters.' : 'No transfers have been requested or recorded yet. Start one from a shareholder\'s holdings.'}
          </div>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card" data-testid="list-global-transfers">
            {shown.map((r) => (
              <li key={r.key} className="rise">
                <Link href={r.href} className="grid gap-x-4 gap-y-1 px-4 py-3 text-sm transition-colors hover:bg-secondary/40 md:grid-cols-[7rem_1fr_auto]" data-testid={`row-history-${r.key}`}>
                  <div className="flex items-center gap-2 md:block">
                    <StatusPill status={r.status} />
                    {r.imported && <div className="mt-1 text-[10px] text-muted-foreground" data-testid={`status-imported-${r.key}`}>Imported history · {r.linkStatus}{r.legacyId ? ` · ${r.legacyId}` : ''}</div>}
                    <div className="text-xs text-muted-foreground tnum md:mt-1">{fmtDay(r.date)}</div>
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-1.5 font-mono text-[13px]">
                      {r.source}<ArrowRight className="h-3 w-3 text-muted-foreground" />{r.dest ?? <span className="font-sans italic text-muted-foreground">{r.status === 'Rejected' ? 'none allocated' : 'assigned on approval'}</span>}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">{r.fromName} to {r.toName} · {r.shareClass}{r.reason ? ` · ${r.reason}` : ''}</div>
                  </div>
                  <div className="flex items-center gap-3 text-xs md:justify-end">
                    {r.files > 0 && <span className="inline-flex items-center gap-1 text-muted-foreground"><Paperclip className="h-3 w-3" />{r.files}</span>}
                    <span className="font-mono text-sm tnum">{nf.format(r.quantity)}</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function TransferDetail({ id }: { id: string }) {
  const canWrite = useCanWrite();
  const qc = useQueryClient();
  const t = useGetTransfer(id, { query: { queryKey: getGetTransferQueryKey(id), ...LIVE } });
  const requests = useListTransferRequests(undefined, { query: { queryKey: getListTransferRequestsQueryKey(), ...LIVE } });
  const attach = useAttachTransferFiles();
  const [err, setErr] = useState('');
  const origin = requests.data?.find((r) => r.completedTransferId === id);

  return (
    <div>
      <PageHeader eyebrow="Completed transfer" title={<span className="font-mono text-2xl md:text-3xl">{t.data ? `${t.data.sources?.length && t.data.sources.length > 1 ? 'Batch transfer' : t.data.sourceCertificateId} to ${t.data.recipientCertificateId}` : id}</span>} />
      <div className="mx-auto max-w-3xl space-y-5 px-4 py-6 md:px-10">
        <Link href="/transfers" className="inline-flex items-center gap-1 text-sm text-accent hover:underline" data-testid="link-back-transfers"><ArrowLeft className="h-3.5 w-3.5" />Transfer history</Link>
        {t.data?.recordKind !== 'imported' && <CertificatePdfList transferId={id} />}
        {t.isLoading ? <Skeleton className="h-64 w-full" /> : t.isError || !t.data ? (
          <div role="alert" className="flex flex-col items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 py-8 text-sm">
            <span className="text-destructive">{errMsg(t.error, 'Transfer could not be loaded.')}</span>
            <Button variant="outline" size="sm" onClick={() => t.refetch()} data-testid="button-retry-transfer">Retry</Button>
          </div>
        ) : (() => {
          const d = t.data;
          return (
            <>
              <section className="rounded-lg border border-border bg-card p-5">
                <div className="flex flex-wrap items-center gap-2"><StatusPill status="Completed" /><span className="text-xs text-muted-foreground">Recorded {new Date(d.createdAt).toLocaleString()}</span></div>
                {d.recordKind === 'imported' && <p className="mt-3 text-sm text-muted-foreground" data-testid="text-imported-transfer">Imported history only — no current balances were changed and no approvals were fabricated. Legacy ID: {d.legacyTransferId}. Imported by {d.importedByName} from {d.sourceFilename}.</p>}
                <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2" data-testid="detail-transfer">
                  {([
                    ['Source certificates', <div key="s" className="space-y-1">{(d.sources?.length ? d.sources : [{ certificateId: d.sourceCertificateId, quantity: d.quantity }]).map(s =>
                      <div key={s.certificateId}>{d.recordKind !== 'imported' || d.sourceCertificateLinkId ? <Link href={`/certificates?id=${encodeURIComponent(s.certificateId)}`} className="font-mono text-accent hover:underline">{s.certificateId}</Link> : <span>{s.certificateId} · unlinked</span>} · {nf.format(s.quantity)} shares</div>)}</div>],
                    ['Recipient certificate', d.recordKind !== 'imported' || d.recipientCertificateLinkId ? <Link key="d" href={`/certificates?id=${encodeURIComponent(d.recipientCertificateId)}`} className="font-mono text-accent hover:underline">{d.recipientCertificateId}</Link> : <span key="d">{d.recipientCertificateId} · unlinked</span>],
                    ['From', d.originatorId ? <Link key="f" href={`/shareholders/${d.originatorId}`} className="text-accent hover:underline">{d.originatorName || 'Name not supplied'}</Link> : <span key="f">{d.originatorName || 'Name not supplied'} · unlinked</span>],
                    ['To', d.recipientId ? <Link key="t" href={`/shareholders/${d.recipientId}`} className="text-accent hover:underline">{d.recipientName || 'Name not supplied'}</Link> : <span key="t">{d.recipientName || 'Name not supplied'} · unlinked</span>],
                    ['Shares', `${nf.format(d.quantity)} ${d.shareClass ?? 'Unknown class'}`], ['Transfer date', fmtDay(d.transferDate)],
                    ['Reason', d.reason || 'Not recorded'], ['Price per share', d.pricePerShare ?? 'Not recorded'],
                    ...(d.recordKind === 'imported' ? [['Evidence/reference', d.evidenceReference || 'Not recorded'], ['Transfer group', d.groupId || 'Not recorded']] as const : []),
                  ] as const).map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">{k}</dt><dd className="mt-1 break-words tnum">{v}</dd></div>)}
                </dl>
                {origin && <Link href={`/sign-off-requests/${origin.id}`} className="mt-4 inline-block text-sm text-accent hover:underline" data-testid="link-origin-request">View approval request and sign-offs</Link>}
              </section>
              <section className="space-y-2">
                <h2 className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Supporting documents ({d.attachments.length})</h2>
                <AttachmentList docs={d.attachments} />
              </section>
              {canWrite && d.recordKind !== 'imported' && <AppendAttachments
                existing={d.attachments.length}
                pending={attach.isPending}
                error={err}
                note="Files added after completion are kept for the record only. They do not change the approved terms, quantities, or certificates."
                onAttach={(docs, done) => {
                  setErr('');
                  attach.mutate({ id, data: { attachments: docs } }, {
                    onSuccess: (updated) => { done(); qc.setQueryData(getGetTransferQueryKey(id), updated); refreshRegistry(qc); },
                    onError: (e) => setErr(errMsg(e, 'Files could not be attached. Your uploads are kept; try again.')),
                  });
                }}
              />}
            </>
          );
        })()}
      </div>
    </div>
  );
}
