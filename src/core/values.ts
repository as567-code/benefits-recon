import type { Tier } from './types.ts';

// ---- money ----

/** "$1,234.50", "(123.45)", "123.45-", "123.45 CR" -> number. Empty or unreadable -> null. */
export function parseMoney(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  let s = raw.trim();
  if (!s) return null;
  let sign = 1;
  if (/^\(.*\)$/.test(s)) {
    sign = -1;
    s = s.slice(1, -1);
  }
  if (/\bCR$/i.test(s) || /-$/.test(s)) {
    sign = -1;
    s = s.replace(/\s*(CR|-)$/i, '');
  }
  if (/^-/.test(s) || /^\$\s*-/.test(s)) {
    sign = -1;
    s = s.replace('-', '');
  }
  s = s.replace(/[$,\s]|USD/gi, '');
  if (!/^\d*\.?\d+$|^\d+\.$/.test(s)) return null;
  return sign * Number(s);
}

export const cents = (n: number) => Math.round((n + Number.EPSILON * Math.sign(n)) * 100) / 100;

export function usd(n: number): string {
  const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n < 0 ? '-$' : '$') + s;
}

// ---- dates: always plain YYYY-MM-DD strings, so there are no time zones and < works ----

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');

export function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m) || y < 1900 || y > 2200) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

export function daysInMonth(y: number, m: number): number {
  return [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

/** Two-digit years: 00-40 -> 2000s, 41-99 -> 1900s. A birth year of "39" would be wrong; nobody on payroll was born then. */
const fullYear = (y: number) => (y >= 100 ? y : y <= 40 ? 2000 + y : 1900 + y);

export function parseDate(raw: string | undefined, dayFirst = false): string | null {
  if (!raw) return null;
  const s = raw.trim().replace(/[T ]\d{1,2}:\d{2}.*$/, '');
  if (!s) return null;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) {
    const [a, b, y] = [+m[1], +m[2], fullYear(+m[3])];
    return dayFirst ? iso(y, b, a) : iso(y, a, b);
  }
  m = s.match(/^(\d{1,2})[- ]([A-Za-z]{3,9})[- ,]+(\d{2}|\d{4})$/);
  if (m) return iso(fullYear(+m[3]), monthNumber(m[2]), +m[1]);
  m = s.match(/^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$/);
  if (m) return iso(+m[3], monthNumber(m[1]), +m[2]);
  return null;
}

function monthNumber(name: string): number {
  return MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
}

/** Decides whether a column is day-first by looking for a value that can only be one or the other. */
export function isDayFirst(values: string[]): boolean {
  let first = false;
  for (const v of values) {
    const m = v?.trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}$/);
    if (!m) continue;
    if (+m[2] > 12) return false;
    if (+m[1] > 12) first = true;
  }
  return first;
}

/** "2026-10", "10/2026", "Oct 2026", "OCT-26", or any full date -> YYYY-MM */
export function parseMonth(raw: string | undefined, dayFirst = false): string | null {
  if (!raw) return null;
  const s = raw.trim();
  let m = s.match(/^(\d{4})[-/](\d{1,2})$/);
  if (m) return real(+m[1], +m[2]);
  m = s.match(/^(\d{1,2})[-/](\d{4})$/);
  if (m) return real(+m[2], +m[1]);
  m = s.match(/^([A-Za-z]{3,9})\.?[- ']+(\d{2}|\d{4})$/);
  if (m) return real(fullYear(+m[2]), monthNumber(m[1]));
  return parseDate(s, dayFirst)?.slice(0, 7) ?? null;
}

const real = (y: number, m: number) => iso(y, m, 1)?.slice(0, 7) ?? null;

export const monthOf = (d: string) => d.slice(0, 7);
export const firstDay = (month: string) => `${month}-01`;
export const lastDay = (month: string) => `${month}-${pad(daysInMonth(+month.slice(0, 4), +month.slice(5, 7)))}`;

export function addMonths(month: string, n: number): string {
  const total = +month.slice(0, 4) * 12 + (+month.slice(5, 7) - 1) + n;
  return `${Math.floor(total / 12)}-${pad((total % 12) + 1)}`;
}

/** Whole months from a to b: monthsBetween("2026-08","2026-10") = 2 */
export const monthsBetween = (a: string, b: string) =>
  (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));

export function addDays(d: string, n: number): string {
  const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n));
  return t.toISOString().slice(0, 10);
}

export function ageOn(dob: string, on: string): number {
  const years = +on.slice(0, 4) - +dob.slice(0, 4);
  return on.slice(5) < dob.slice(5) ? years - 1 : years;
}

export function prettyMonth(month: string): string {
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return `${names[+month.slice(5, 7) - 1]} ${month.slice(0, 4)}`;
}

export function prettyDate(d: string): string {
  const m = MONTHS[+d.slice(5, 7) - 1];
  return `${+d.slice(8, 10)} ${m[0].toUpperCase()}${m.slice(1)} ${d.slice(0, 4)}`;
}

// ---- tiers, statuses, ids ----

export const TIER_LABEL: Record<Tier, string> = {
  EE: 'Employee only',
  ES: 'Employee + spouse',
  EC: 'Employee + children',
  FAM: 'Family',
};

/** Reads the many ways insurers and HR systems write a coverage tier. "WAIVED" means explicitly no cover. */
export function parseTier(raw: string | undefined): Tier | 'WAIVED' | null {
  if (!raw) return null;
  const s = raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!s) return null;
  if (/waiv|declin|no coverage|not enrolled|opt out/.test(s)) return 'WAIVED';
  if (/\b(1|one)\b/.test(s)) return null; // "EE + 1" could be a spouse or a child
  const spouse = /\b(sp|spouse|es|partner|dp)\b/.test(s);
  const child = /\b(ch|chd|child|children|childr|ec|ch ren|dependents?|deps?)\b/.test(s);
  if (/\b(fam|family|f|full family|esc|ecs)\b/.test(s) || (spouse && child)) return 'FAM';
  if (spouse) return 'ES';
  if (child) return 'EC';
  if (/\b(ee|eo|e|emp|employee|single|self|individual|subscriber|only|ind)\b/.test(s)) return 'EE';
  return null;
}

export type HrStatus = 'active' | 'left' | 'cobra' | 'leave';

export function parseStatus(raw: string | undefined): HrStatus | null {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (/cobra|continuation/.test(s)) return 'cobra';
  if (/leave|loa|fmla/.test(s)) return 'leave';
  if (/term|inactive|separat|resign|left|former|dismiss/.test(s)) return 'left';
  if (/activ|full|part|employed|current/.test(s)) return 'active';
  return null;
}

export type Relationship = 'employee' | 'spouse' | 'child';

export function parseRelationship(raw: string | undefined): Relationship {
  const s = (raw ?? '').toLowerCase();
  if (/spouse|partner|husband|wife|^sp$/.test(s)) return 'spouse';
  if (/child|son|daughter|dependent|^ch$|^dep$/.test(s)) return 'child';
  return 'employee';
}

export const parseYes = (raw: string | undefined) => /^(y|yes|true|1|x)$/i.test((raw ?? '').trim());

/** "E-00042", "emp 42" and "42" are the same employee number. */
export function normaliseId(raw: string | undefined): string {
  const s = (raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!s) return '';
  const m = s.match(/^(?:EMPLOYEE|EMP|EE|E|ID|NO)?0*(\d+)$/);
  return m ? m[1] : s;
}
