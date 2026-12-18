import { useMemo, useState } from 'react';
import { sumShares } from '@workspace/share-quantities';
import { Link, useLocation } from 'wouter';
import { useListShareholders } from '@workspace/api-client-react';
import { ArrowDown, ArrowUp, ArrowUpDown, FileText, Plus, RefreshCw, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PageHeader } from '@/components/shell';
import { fileUrl, fmtDate, initials, nf, sharesByClass, totalShares } from '@/lib/format';
import { useCanWrite } from '@/lib/authorization';
import { ExportExcelButton } from '@/components/export-excel-button';

const ALL = '__all';
type SortKey = 'name' | 'familyLine' | 'generation';
type SortDirection = 'asc' | 'desc';

export default function Shareholders() {
  const [, setLocation] = useLocation();
  const canWrite = useCanWrite();
  const { data, isLoading, isError, refetch } = useListShareholders();
  const [q, setQ] = useState('');
  const [line, setLine] = useState(ALL);
  const [cls, setCls] = useState(ALL);
  const [sort, setSort] = useState<{ key: SortKey; direction: SortDirection }>({ key: 'name', direction: 'asc' });

  const rows = data ?? [];
  const opts = useMemo(() => {
    const lines = new Set<string>(), classes = new Set<string>();
    (data ?? []).forEach((s) => {
      if (s.familyLine) lines.add(s.familyLine);
      s.shares.forEach((h) => h.shareClass && classes.add(h.shareClass));
    });
    return { lines: [...lines].sort(), classes: [...classes].sort() };
  }, [data]);

  const filtered = rows.filter((s) => {
    const t = q.trim().toLowerCase();
    if (t && ![s.name, s.email, s.familyLine, s.generationNumber, ...s.shares.map((h) => h.certificateNumber ?? '')].some((v) => v?.toLowerCase().includes(t))) return false;
    if (line !== ALL && s.familyLine !== line) return false;
    if (cls !== ALL && !s.shares.some((h) => h.shareClass === cls)) return false;
    return true;
  });
  const sorted = [...filtered].sort((a, b) => {
    const value = (shareholder: typeof a) => {
      switch (sort.key) {
        case 'name': return shareholder.name;
        case 'familyLine': return shareholder.familyLine ?? '';
        case 'generation': return shareholder.generationNumber ?? '';
      }
    };
    const result = value(a).localeCompare(value(b), undefined, { numeric: true, sensitivity: 'base' }) || a.id.localeCompare(b.id);
    return sort.direction === 'asc' ? result : -result;
  });
  const active = q || line !== ALL || cls !== ALL;
  const filteredTotal = sumShares(filtered.map(s => totalShares(s.shares)));
  const clear = () => { setQ(''); setLine(ALL); setCls(ALL); };
  const toggleSort = (key: SortKey) => setSort(current => ({
    key,
    direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc',
  }));

  return (
    <div>
      <PageHeader
        eyebrow="Registry report"
        title="Shareholders"
        actions={<div className="flex flex-wrap items-center gap-2">
          <ExportExcelButton disabled={isLoading || isError} data={{
            title: 'Shareholders',
            columns: [
              { label: 'Shareholder ID' }, { label: 'Shareholder' }, { label: 'Email' }, { label: 'Phone' },
              { label: 'Address' }, { label: 'Date of Birth', format: 'date' }, { label: 'Date of Passing', format: 'date' },
              { label: 'SSN (Masked)' }, { label: 'Family Line' }, { label: 'Generation Number (External ID)' },
              { label: 'Financial Notes' }, { label: 'Has Profile Photo' }, { label: 'Classes' },
              { label: 'Common Shares', format: 'number' }, { label: 'Preferred Shares', format: 'number' },
              { label: 'Total Shares', format: 'number' }, { label: 'Certificates' },
              { label: 'Documents Count', format: 'number' }, { label: 'Document Names' }, { label: 'Updated' },
            ],
            rows: sorted.map(s => {
              const holdings = sharesByClass(s.shares);
              return [
                s.id, s.name, s.email ?? '', s.phone ?? '', s.address ?? '',
                s.dateOfBirth || null, s.dateOfPassing || null, s.ssnMasked ?? '',
                s.familyLine ?? '', s.generationNumber ?? '', s.financialNotes ?? '',
                s.picturePath ? 'Yes' : 'No', holdings.map(h => h.shareClass).join('; '),
                holdings.find(h => h.shareClass === 'Common')?.quantity ?? 0,
                holdings.find(h => h.shareClass === 'Preferred')?.quantity ?? 0,
                totalShares(s.shares),
                s.shares.map(h => [h.certificateNumber, h.shareClass, `${h.quantity} shares`].filter(Boolean).join(' · ')).join('; '),
                s.documents.length, s.documents.map(d => d.name).join('; '), s.updatedAt,
              ];
            }),
            context: [`Search: ${q || 'None'}`, `Family Line: ${line === ALL ? 'All' : line}`, `Share class: ${cls === ALL ? 'All' : cls}`,
              `Sort: ${sort.key}, ${sort.direction === 'asc' ? 'ascending' : 'descending'}`, 'Share quantities are current outstanding holdings.'],
          }} />
          {canWrite && <Link href="/shareholders/new" className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground hover:bg-primary/90" data-testid="link-create-shareholder"><Plus className="h-4 w-4" /> New shareholder</Link>}
        </div>}
      />
      <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b border-border bg-background/90 px-6 py-3 backdrop-blur md:px-10">
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, email, line, certificate" className="bg-card pl-9" data-testid="input-search" />
        </div>
        <FilterSelect value={line} onChange={setLine} label="All family lines" options={opts.lines} testId="select-family-line" />
        <FilterSelect value={cls} onChange={setCls} label="All share classes" options={opts.classes} testId="select-class" />
        {active && <Button variant="ghost" size="sm" onClick={clear} data-testid="button-clear-filters"><X className="mr-1 h-3.5 w-3.5" />Clear</Button>}
        <div className="ml-auto text-xs text-muted-foreground tnum" data-testid="text-result-count">
          {filtered.length} of {rows.length} · {nf.format(filteredTotal)} shares
        </div>
      </div>

      <div className="px-6 py-6 md:px-10">
        {isLoading ? (
          <div className="space-y-2">{Array.from({ length: 7 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
        ) : isError ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-8 text-center">
            <div className="font-display text-lg">The registry couldn't be loaded.</div>
            <Button className="mt-4" variant="outline" onClick={() => refetch()}><RefreshCw className="mr-2 h-4 w-4" />Retry</Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="ruled rounded-lg border border-dashed border-border bg-card px-6 py-16 text-center">
            <div className="font-display text-2xl">No shareholders on file.</div>
            <p className="mt-2 text-sm text-muted-foreground">Start the registry with the first person who holds shares.</p>
            {canWrite && <Link href="/shareholders/new" className="mt-5 inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground"><Plus className="h-4 w-4" />Create shareholder</Link>}
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-lg border border-border bg-card p-12 text-center">
            <div className="font-display text-lg">Nothing matches those filters.</div>
            <Button className="mt-3" variant="outline" size="sm" onClick={clear}>Clear filters</Button>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-card-border bg-card">
            <table className="w-full min-w-[820px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  <SortableHeader label="Shareholder" sortKey="name" sort={sort} onSort={toggleSort} />
                  <SortableHeader label="Family line" sortKey="familyLine" sort={sort} onSort={toggleSort} />
                  <SortableHeader label="Gen." sortKey="generation" sort={sort} onSort={toggleSort} />
                  <th className="px-4 py-3 font-medium">Classes</th>
                  <th className="px-4 py-3 text-right font-medium">Shares</th>
                  <th className="px-4 py-3 text-center font-medium">Docs</th>
                  <th className="px-4 py-3 font-medium">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {sorted.map((s) => {
                  const classHoldings = sharesByClass(s.shares);
                  return (
                  <tr
                    key={s.id}
                    onClick={() => setLocation(`/shareholders/${s.id}`)}
                    className="group cursor-pointer transition-colors hover:bg-secondary/50"
                    data-testid={`row-shareholder-${s.id}`}
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        {s.picturePath ? (
                          <img src={fileUrl(s.picturePath)} alt="" className="h-9 w-9 rounded-full object-cover ring-1 ring-border" />
                        ) : (
                          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">{initials(s.name)}</div>
                        )}
                        <div className="min-w-0">
                          <Link href={`/shareholders/${s.id}`} onClick={(e) => e.stopPropagation()} className="font-medium group-hover:text-accent" data-testid={`link-open-${s.id}`}>{s.name}</Link>
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            <span className="truncate">{s.email || 'No email'}</span>
                            {s.dateOfPassing && <span className="rounded-sm bg-secondary px-1.5 text-[10px] uppercase tracking-wide">d. {fmtDate(s.dateOfPassing)}</span>}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">{s.familyLine || <span className="text-muted-foreground">—</span>}</td>
                    <td className="px-4 py-3 font-mono text-xs">{s.generationNumber || '—'}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        {classHoldings.map(({ shareClass }) => (
                          <span key={shareClass} className="h-6 rounded-sm border border-border px-1.5 text-[11px] leading-6">{shareClass}</span>
                        ))}
                        {s.shares.length === 0 && <span className="text-muted-foreground">—</span>}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tnum">
                      <div className="flex flex-col gap-1" data-testid={`text-shares-${s.id}`}>
                        {classHoldings.map(({ shareClass, quantity }) => (
                          <div key={shareClass} className="h-6 leading-6" aria-label={`${shareClass}: ${nf.format(quantity)} shares`}>
                            {nf.format(quantity)}
                          </div>
                        ))}
                        {classHoldings.length === 0 && <span>0</span>}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-center">
                      {s.documents.length ? <span className="inline-flex items-center gap-1 text-xs"><FileText className="h-3.5 w-3.5 text-muted-foreground" />{s.documents.length}</span> : <span className="text-muted-foreground">—</span>}
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">{fmtDate(s.updatedAt)}</td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function SortableHeader({
  label, sortKey, sort, onSort,
}: {
  label: string;
  sortKey: SortKey;
  sort: { key: SortKey; direction: SortDirection };
  onSort: (key: SortKey) => void;
}) {
  const active = sort.key === sortKey;
  const Icon = active ? (sort.direction === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <th aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'} className="px-4 py-3 font-medium">
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className="inline-flex items-center gap-1.5 rounded-sm text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`Sort by ${label}${active ? `, currently ${sort.direction === 'asc' ? 'ascending' : 'descending'}` : ''}`}
        data-testid={`sort-${sortKey}`}
      >
        {label}
        <Icon aria-hidden="true" className={`h-3 w-3 ${active ? 'text-foreground' : 'opacity-50'}`} />
      </button>
    </th>
  );
}

function FilterSelect({ value, onChange, label, options, testId }: { value: string; onChange: (v: string) => void; label: string; options: string[]; testId: string }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-44 bg-card" data-testid={testId}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{label}</SelectItem>
        {options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
