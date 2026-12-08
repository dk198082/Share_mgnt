import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetCertificateCountersQueryKey, useAdvanceCertificateCounter,
  useGetCertificateCounters, type CertificateCounterState,
} from '@workspace/api-client-react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errMsg } from '@/lib/format';

const MAX_SEQUENCE = 2_147_483_647;
const prefix = (shareClass: CertificateCounterState['shareClass']) => shareClass === 'Common' ? 'C' : 'P';

export function CertificateCounterSettings({ canWrite }: { canWrite: boolean }) {
  const query = useGetCertificateCounters({
    query: { queryKey: getGetCertificateCountersQueryKey(), staleTime: 0, refetchOnWindowFocus: true },
  });
  const update = useAdvanceCertificateCounter();
  const client = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [error, setError] = useState<{ shareClass: string; message: string } | null>(null);
  const [success, setSuccess] = useState('');

  async function advance(state: CertificateCounterState) {
    const raw = drafts[state.shareClass] ?? '';
    const nextNumber = Number(raw);
    const reason = reasons[state.shareClass] ?? '';
    if (!Number.isInteger(nextNumber) || nextNumber <= state.nextNumber || nextNumber > MAX_SEQUENCE || !reason.trim()) {
      setError({ shareClass: state.shareClass, message: `Enter a whole number above ${state.nextNumber} and provide a reason.` });
      return;
    }
    setError(null);
    setSuccess('');
    try {
      const saved = await update.mutateAsync({ shareClass: state.shareClass, data: { nextNumber, reason } });
      client.setQueryData<CertificateCounterState[]>(getGetCertificateCountersQueryKey(), current =>
        current?.map(row => row.shareClass === saved.shareClass ? saved : row));
      await client.invalidateQueries({ queryKey: getGetCertificateCountersQueryKey() });
      setDrafts(current => ({ ...current, [state.shareClass]: '' }));
      setReasons(current => ({ ...current, [state.shareClass]: '' }));
      setSuccess(`${prefix(saved.shareClass)}-${saved.nextNumber} is now next in sequence.`);
    } catch (cause) {
      setError({ shareClass: state.shareClass, message: errMsg(cause, 'The certificate sequence could not be updated.') });
    }
  }

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-5 md:p-6" data-testid="certificate-counter-settings">
      <div>
        <h3 className="font-display text-xl">Certificate numbering</h3>
        <p className="mt-1 text-sm text-muted-foreground">Common and Preferred numbers advance independently. The last number reflects all certificates in the ledger, including transferred and cancelled certificates.</p>
      </div>
      {query.isLoading ? <div className="h-20 animate-pulse rounded bg-muted/50" /> :
        query.isError ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <AlertCircle className="h-4 w-4" />Numbers could not be loaded.
          <Button type="button" variant="outline" size="sm" onClick={() => query.refetch()} disabled={query.isFetching}>
            <RefreshCw className="mr-2 h-3.5 w-3.5" />Retry
          </Button>
        </div> : (
          <div className="grid gap-4 md:grid-cols-2">
            {(['Common', 'Preferred'] as const).map(shareClass => {
              const state = query.data?.find(row => row.shareClass === shareClass);
              if (!state) return null;
              const mark = prefix(shareClass);
              const draft = drafts[shareClass] ?? '';
              const reason = reasons[shareClass] ?? '';
              const pending = update.isPending && update.variables?.shareClass === shareClass;
              const exhausted = state.nextNumber > MAX_SEQUENCE;
              const valid = Number.isInteger(Number(draft)) && Number(draft) > state.nextNumber && Number(draft) <= MAX_SEQUENCE && !!reason.trim();
              return (
                <article key={shareClass} className="space-y-4 rounded-md border border-border p-4" data-testid={`counter-${shareClass}`}>
                  <h4 className="font-medium">{shareClass}</h4>
                  <dl className="grid grid-cols-2 gap-3 text-sm">
                    <div>
                      <dt className="text-xs text-muted-foreground">Highest certificate issued</dt>
                      <dd className="mt-1 font-mono tnum">{state.lastIssuedNumber ? `${mark}-${state.lastIssuedNumber}` : 'None yet'}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Next number to issue</dt>
                      <dd className="mt-1 font-mono font-semibold tnum">{exhausted ? 'Sequence limit reached' : `${mark}-${state.nextNumber}`}</dd>
                    </div>
                  </dl>
                  {canWrite && !exhausted && <form className="space-y-3 border-t border-border pt-4" onSubmit={event => { event.preventDefault(); void advance(state); }}>
                    <div>
                      <label htmlFor={`counter-next-${shareClass}`} className="mb-1.5 block text-xs font-medium">Advance next number to</label>
                      <Input id={`counter-next-${shareClass}`} type="number" inputMode="numeric" min={state.nextNumber + 1} max={MAX_SEQUENCE} step={1}
                        value={draft} onChange={event => setDrafts(current => ({ ...current, [shareClass]: event.target.value }))}
                        aria-describedby={`counter-help-${shareClass}`} data-testid={`input-counter-next-${shareClass}`} />
                      <p id={`counter-help-${shareClass}`} className="mt-1 text-xs text-muted-foreground">Must be higher than the current next number. Skipped numbers will not be reused.</p>
                    </div>
                    <div>
                      <label htmlFor={`counter-reason-${shareClass}`} className="mb-1.5 block text-xs font-medium">Reason for change</label>
                      <Input id={`counter-reason-${shareClass}`} maxLength={2000} value={reason}
                        onChange={event => setReasons(current => ({ ...current, [shareClass]: event.target.value }))}
                        placeholder="Required for the audit log" data-testid={`input-counter-reason-${shareClass}`} />
                    </div>
                    {error?.shareClass === shareClass && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
                    <Button type="submit" size="sm" disabled={!valid || pending} data-testid={`button-counter-save-${shareClass}`}>
                      {pending && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                      {pending ? 'Saving…' : 'Update sequence'}
                    </Button>
                  </form>}
                  {canWrite && exhausted && <p className="border-t border-border pt-3 text-xs text-muted-foreground">This class has reached the supported certificate number limit.</p>}
                  {!canWrite && <p className="border-t border-border pt-3 text-xs text-muted-foreground">Read-only access. Only Read / Write users can change certificate numbering.</p>}
                </article>
              );
            })}
          </div>
        )}
      {success && <p role="status" className="text-sm text-muted-foreground">{success}</p>}
      <p className="text-xs text-muted-foreground">Sequence changes can only move forward and are recorded in the Audit Log with the user and reason. Imported certificates establish the initial counters from their certificate IDs.</p>
    </section>
  );
}
