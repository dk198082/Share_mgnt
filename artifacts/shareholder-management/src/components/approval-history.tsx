import { useState } from 'react';
import { Link } from 'wouter';
import { useListSignoffHistory, getListSignoffHistoryQueryKey } from '@workspace/api-client-react';
import { PageHeader } from '@/components/shell';
import { ExportExcelButton } from '@/components/export-excel-button';
import { StatusPill } from '@/components/attachments';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LIVE, QUEUE_POLL, fmtDay } from '@/lib/registry-sync';
import { approvalTally } from '@/components/approval-signers';
import { nf } from '@/lib/format';
import { sourceLabel } from '@/lib/transfer-sources';

export function ApprovalHistory() {
  const history = useListSignoffHistory(undefined, { query: { queryKey: getListSignoffHistoryQueryKey(), ...LIVE, refetchInterval: QUEUE_POLL } });
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [kind, setKind] = useState('all');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const rows = [...(history.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  const shown = rows.filter(r => {
    if (status !== 'all' && r.status !== status || kind !== 'all' && r.kind !== kind) return false;
    if (start && r.createdAt.slice(0, 10) < start || end && r.createdAt.slice(0, 10) > end) return false;
    const query = search.trim().toLowerCase();
    return !query || [r.id, r.originatorName, r.recipientName, r.sourceCertificateId, r.recipientCertificateId ?? '', r.requestedBy,
      ...r.requiredSigners.map(s => `${s.name} ${s.email}`), ...r.approvals.map(a => `${a.name} ${a.email}`)]
      .some(value => value.toLowerCase().includes(query));
  });
  return (
    <div>
      <PageHeader eyebrow="Registry" title="Sign-Off / Approval History" actions={<ExportExcelButton disabled={history.isLoading || history.isError} data={{
        title: 'Sign-Off Approval History',
        columns: [
          { label: 'Request ID' }, { label: 'Type' }, { label: 'Status' }, { label: 'Requested At' }, { label: 'Requested By' },
          { label: 'Sender ID' }, { label: 'Sender' }, { label: 'Recipient ID' }, { label: 'Recipient' }, { label: 'New Recipient Created' },
          { label: 'Source Certificates' }, { label: 'Recipient Certificate' }, { label: 'Completed Transfer ID' },
          { label: 'Share Class' }, { label: 'Quantity', format: 'number' }, { label: 'Effective Date', format: 'date' },
          { label: 'Vesting Schedule' }, { label: 'Price Per Share' }, { label: 'Reason' },
          { label: 'Documents Count', format: 'number' }, { label: 'Document Names' },
          { label: 'Required Signers' }, { label: 'Approvals Count', format: 'number' }, { label: 'Recorded Approvals' },
          { label: 'Rejected By' }, { label: 'Rejected At' }, { label: 'Legacy Workflow' }, { label: 'Previous Workflow Signatures' },
        ],
        rows: shown.map(r => [
          r.id, r.kind, r.status, r.createdAt, r.requestedBy,
          r.originatorId, r.originatorName, r.recipientId ?? '', r.recipientName, r.input.newRecipient ? 'Yes' : 'No',
          r.kind === 'Transfer' ? sourceLabel(r.sourceCertificateId, r.input.sources) : '', r.recipientCertificateId ?? '', r.completedTransferId ?? '',
          r.issuance?.shareClass ?? r.shareClass, r.issuance?.quantity ?? r.input.quantity, r.issuance?.issueDate ?? r.input.transferDate,
          r.issuance?.vestingSchedule ?? r.vestingSchedule, r.input.pricePerShare ?? '', r.input.reason ?? '',
          r.input.attachments?.length ?? 0, (r.input.attachments ?? []).map(d => d.name).join('; '),
          r.requiredSigners.map(s => `${s.name} <${s.email}>`).join('; '),
          r.approvals.length,
          r.approvals.map(a => `${a.name} <${a.email}> | User: ${a.userId} | Approved: ${a.approvedAt}`).join('; '),
          r.rejectedBy ?? '', r.rejectedAt ?? '', r.legacyApprovals ? 'Yes' : 'No',
          [r.ceoApprovedAt ? `CEO: ${r.ceoApprovedBy ?? ''} at ${r.ceoApprovedAt}` : '', r.cfoApprovedAt ? `CFO: ${r.cfoApprovedBy ?? ''} at ${r.cfoApprovedAt}` : ''].filter(Boolean).join('; '),
        ]),
        context: [`Search: ${search || 'None'}`, `Status: ${status}`, `Request type: ${kind}`, `Requested from: ${start || 'Any date'}`,
          `Requested through: ${end || 'Any date'}`, 'Sort: Request creation timestamp descending, then request ID.',
          'One row per request. Only recorded approvals are listed; no approvals are inferred from signature images.',
          'Previous-workflow signatures are historical records, not approvals under the current workflow. Actor IDs are retained when names are not available.'],
      }} />} />
      <div className="space-y-4 px-4 py-6 md:px-10">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Name, certificate, signer or request" aria-label="Search approval history" data-testid="input-search-approval-history" />
          <Select value={status} onValueChange={setStatus}><SelectTrigger data-testid="select-approval-history-status"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All statuses</SelectItem>{['Pending', 'Completed', 'Rejected'].map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent></Select>
          <Select value={kind} onValueChange={setKind}><SelectTrigger data-testid="select-approval-history-kind"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All request types</SelectItem><SelectItem value="Transfer">Transfer</SelectItem><SelectItem value="Issuance">Issuance</SelectItem></SelectContent></Select>
          <Input type="date" value={start} onChange={e => setStart(e.target.value)} aria-label="Requested from date" data-testid="input-approval-history-start" />
          <Input type="date" value={end} onChange={e => setEnd(e.target.value)} aria-label="Requested through date" data-testid="input-approval-history-end" />
          <Button variant="ghost" onClick={() => { setSearch(''); setStatus('all'); setKind('all'); setStart(''); setEnd(''); }} data-testid="button-clear-approval-history">Clear filters</Button>
        </div>
        <p className="text-xs text-muted-foreground" data-testid="text-approval-history-count">{history.isLoading ? 'Loading…' : `${shown.length} of ${rows.length} requests · newest requested first`}</p>
        {history.isError ? <div role="alert" className="text-sm text-destructive">Approval history could not be loaded. <Button variant="outline" onClick={() => history.refetch()} data-testid="button-retry-approval-history">Retry</Button></div>
          : !history.isLoading && !shown.length ? <p className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">No requests match this view.</p>
          : <ul className="divide-y divide-border rounded-md border border-border bg-card" data-testid="list-approval-history">
            {shown.map(r => <li key={r.id}><Link href={`/sign-off-requests/${r.id}`} className="flex flex-wrap items-center gap-3 p-4 text-sm hover:bg-secondary/40" data-testid={`link-approval-history-${r.id}`}>
              <StatusPill status={r.status} />
              <div className="min-w-0 flex-1"><div>{r.kind} · {r.originatorName} {r.kind === 'Transfer' ? `to ${r.recipientName}` : ''}</div>
                <div className="text-xs text-muted-foreground">{nf.format(r.issuance?.quantity ?? r.input.quantity)} {r.issuance?.shareClass ?? r.shareClass} · requested {fmtDay(r.createdAt)} · {approvalTally(r)}</div></div>
            </Link></li>)}
          </ul>}
      </div>
    </div>
  );
}
