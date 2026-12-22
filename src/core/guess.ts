import { DEFAULTS } from './settings.ts';
import type { FileInput, FileKind, Settings } from './types.ts';
import { isDayFirst, parseMonth } from './values.ts';

/** Starting settings for files that come without any: the invoice month is read, everything else is a default. */
export function guessSettings(files: Record<FileKind, FileInput>, given: Partial<Settings> = {}): Settings {
  const s: Settings = { ...structuredClone(DEFAULTS), ...given };
  if (!s.invoiceMonth) {
    const months = (kind: FileKind, field: string) => {
      const { table, mapping } = files[kind];
      if (!(field in mapping)) return [];
      const col = table.rows.map((r) => r[mapping[field]] ?? '');
      const dayFirst = isDayFirst(col);
      return col.map((c) => parseMonth(c, dayFirst)).filter((m): m is string => !!m);
    };
    const found = months('invoice', 'month');
    const pool = found.length ? found : months('payroll', 'payDate');
    const count = new Map<string, number>();
    for (const m of pool) count.set(m, (count.get(m) ?? 0) + 1);
    s.invoiceMonth = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? new Date().toISOString().slice(0, 7);
  }
  if (!s.planYearStart) s.planYearStart = `${s.invoiceMonth.slice(0, 4)}-01-01`;
  return s;
}
