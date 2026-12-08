import { useMemo, useState } from 'react';
import { Link } from 'wouter';
import { Download, History, Search } from 'lucide-react';
import {
  useListHistoricalTransfers, getListHistoricalTransfersQueryKey, type HistoricalTransfer,
} from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';

export const fmtQty = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const fmtDate = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return s;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString(undefined, { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
};
const fmtStamp = (s: string) => (s ? new Date(s).toLocaleString() : '—');
const errMsg = (e: unknown, fb: string) => {
  const m = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : '';
  return m || fb;
};

export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const text = [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const certHref = (id: string) => `/certificates?id=${encodeURIComponent(id)}`;
const linkLabel = (s: string) => s === 'linked' ? 'Linked' : s === 'partial' ? 'Partially linked' : 'Unlinked';

export function HistoricalTransferHistory({ shareholderId, report = false }: { shareholderId?: string; report?: boolean }) {
  const params = shareholderId ? { shareholderId } : undefined;
  const q = useListHistoricalTransfers(params, { query: { queryKey: getListHistoricalTransfersQueryKey(params), staleTime: 30000, refetchInterval: 60000 } });
  const [search, setSearch] = useState('');
  const [cls, setCls] = useState('all');
  const [link, setLink] = useState('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [desc, setDesc] = useState(true);
  const [details, setDetails] = useState(false);

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (q.data ?? []).filter((r) => {
      if (cls !== 'all' && (cls === 'unknown' ? r.shareClass !== null : r.shareClass !== cls)) return false;
      if (link !== 'all' && r.linkStatus !== link) return false;
      const d = r.transferDate.slice(0, 10);
      if (from && d < from) return false;
      if (to && d > to) return false;
      if (!term) return true;
      return [r.senderName, r.recipientName, r.sourceCertificateId, r.recipientCertificateId, r.legacyTransferId, r.reason, r.evidenceReference, r.groupId, r.sourceFilename]
        .some((v) => v?.toLowerCase().includes(term));
    }).sort((a, b) => {
      const c = a.transferDate.localeCompare(b.transferDate) || a.legacyTransferId.localeCompare(b.legacyTransferId);
      return desc ? -c : c;
    });
  }, [q.data, search, cls, link, from, to, desc]);

  const exportCsv = () => {
    const h = ['Transfer Date', 'Legacy Transfer ID', 'Share Class', 'Link Status', 'Quantity', 'Sender', 'Source Certificate ID', 'Recipient', 'Recipient Certificate ID', 'Reason', 'Evidence Reference', 'Group ID'];
    h.push('Imported By', 'Imported At', 'Source File', 'Record Type');
    downloadCsv(`historical-transfers${shareholderId ? '-' + shareholderId : ''}.csv`, h, rows.map((r: HistoricalTransfer) => [
      r.transferDate.slice(0, 10), r.legacyTransferId, r.shareClass ?? 'Unknown', linkLabel(r.linkStatus), fmtQty(r.quantity).replace(/,/g, ''), r.senderName, r.sourceCertificateId, r.recipientName, r.recipientCertificateId,
      r.reason, r.evidenceReference, r.groupId,
      r.importedByName, r.importedAt, r.sourceFilename, 'History only - not a balance transaction',
    ]));
  };

  const title = report ? 'Historical Transfer Report' : 'Historical transfers';
  return (
    <section className="space-y-4" data-testid="section-historical-transfers">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-xl" data-testid="text-historical-heading"><History className="h-4 w-4 text-accent" />{title}</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            <span className="mr-2 inline-flex rounded-full border border-accent/30 bg-accent/5 px-2 py-0.5 text-[11px] font-medium text-accent">History only</span>
            Records of past transfers. Importing them does not change current balances, certificates or approvals.
            {' '}Missing certificates are allowed. Unlinked sides are not attached to a shareholder by name.
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={!rows.length} onClick={exportCsv} data-testid="button-export-historical"><Download className="mr-2 h-3.5 w-3.5" />Export shown ({rows.length})</Button>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <label className="relative">
          <span className="sr-only">Search historical transfers</span>
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, certificate, ID, reason" className="pl-8" data-testid="input-historical-search" />
        </label>
        <Select value={cls} onValueChange={setCls}>
          <SelectTrigger aria-label="Share class" data-testid="select-historical-class"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">All classes</SelectItem><SelectItem value="Common">Common</SelectItem><SelectItem value="Preferred">Preferred</SelectItem><SelectItem value="unknown">Unknown class</SelectItem></SelectContent>
        </Select>
        <Select value={link} onValueChange={setLink}>
          <SelectTrigger aria-label="Certificate link status" data-testid="select-historical-link"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">All link statuses</SelectItem><SelectItem value="linked">Linked</SelectItem><SelectItem value="partial">Partially linked</SelectItem><SelectItem value="unlinked">Unlinked</SelectItem></SelectContent>
        </Select>
        <Input type="date" aria-label="From date" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="input-historical-from" />
        <Input type="date" aria-label="To date" value={to} onChange={(e) => setTo(e.target.value)} data-testid="input-historical-to" />
        <label className="flex items-center gap-2 text-xs text-muted-foreground"><Checkbox checked={details} onCheckedChange={(v) => setDetails(v === true)} data-testid="checkbox-historical-details" />Reason, evidence, group</label>
      </div>

      {q.isLoading ? <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-11 w-full" />)}</div>
        : q.isError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive" data-testid="error-historical-transfers">
            <span>{errMsg(q.error, 'Could not load historical transfers.')} History is not shown as empty while unavailable.</span>
            <Button size="sm" variant="outline" onClick={() => q.refetch()} data-testid="button-retry-historical">Retry</Button>
          </div>
        ) : !q.data?.length ? (
          <div className="ruled rounded-lg border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground" data-testid="empty-historical-transfers">No historical transfers have been imported{shareholderId ? ' for this shareholder' : ''}.</div>
        ) : !rows.length ? (
          <div className="rounded-lg border border-dashed border-border px-6 py-8 text-center text-sm text-muted-foreground" data-testid="empty-historical-filtered">No historical transfers match these filters.</div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-card-border bg-card">
            <table className="w-full min-w-[920px] text-sm">
              <thead className="bg-muted text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2"><button type="button" onClick={() => setDesc((d) => !d)} className="uppercase hover:text-foreground" aria-label="Sort by transfer date" data-testid="button-sort-historical-date">Transfer date {desc ? '↓' : '↑'}</button></th>
                  <th className="px-3 py-2">From</th><th className="px-3 py-2">To</th><th className="px-3 py-2">Class / links</th><th className="px-3 py-2 text-right">Quantity</th>
                  {details && <th className="px-3 py-2">Reason / evidence / group</th>}
                  <th className="px-3 py-2">Imported</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => (
                  <tr key={r.id} className="align-top" data-testid={`row-historical-${r.id}`}>
                    <td className="px-3 py-2.5"><div className="tnum">{fmtDate(r.transferDate)}</div><div className="font-mono text-[11px] text-muted-foreground">{r.legacyTransferId}</div></td>
                    <td className="px-3 py-2.5">{r.originatorId ? <Link href={`/shareholders/${r.originatorId}`} className="hover:underline" data-testid={`link-historical-sender-${r.id}`}>{r.senderName || 'Name not supplied'}</Link> : <span>{r.senderName || 'Name not supplied'}</span>}
                      <div className="font-mono text-[11px] text-muted-foreground">{r.sourceCertificateLinkId ? <Link href={certHref(r.sourceCertificateLinkId)} className="hover:underline" data-testid={`link-historical-source-cert-${r.id}`}>{r.sourceCertificateId}</Link> : <span>{r.sourceCertificateId} · not linked</span>}</div></td>
                    <td className="px-3 py-2.5">{r.recipientId ? <Link href={`/shareholders/${r.recipientId}`} className="hover:underline" data-testid={`link-historical-recipient-${r.id}`}>{r.recipientName || 'Name not supplied'}</Link> : <span>{r.recipientName || 'Name not supplied'}</span>}
                      <div className="font-mono text-[11px] text-muted-foreground">{r.recipientCertificateLinkId ? <Link href={certHref(r.recipientCertificateLinkId)} className="hover:underline" data-testid={`link-historical-recipient-cert-${r.id}`}>{r.recipientCertificateId}</Link> : <span>{r.recipientCertificateId} · not linked</span>}</div></td>
                    <td className="px-3 py-2.5">{r.shareClass ?? 'Unknown'}<div className="mt-1 text-[11px] text-muted-foreground" data-testid={`status-historical-link-${r.id}`}>{linkLabel(r.linkStatus)}</div></td>
                    <td className="tnum px-3 py-2.5 text-right" data-testid={`text-historical-qty-${r.id}`}>{fmtQty(r.quantity)}</td>
                    {details && <td className="max-w-[260px] px-3 py-2.5 text-xs"><div>{r.reason || '—'}</div><div className="text-muted-foreground">{r.evidenceReference || '—'}{r.groupId ? ` · group ${r.groupId}` : ''}</div></td>}
                    <td className="px-3 py-2.5 text-xs text-muted-foreground"><div>{r.importedByName}</div><div className="tnum">{fmtStamp(r.importedAt)}</div><div className="truncate max-w-[180px]" title={r.sourceFilename}>{r.sourceFilename}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </section>
  );
}
