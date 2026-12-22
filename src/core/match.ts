import { compareFirst, compareLast, plain, swapped, type PersonName } from './names.ts';
import type { HrPerson } from './people.ts';
import type { Decision, MatchInfo, Settings } from './types.ts';

export interface SourceRecord {
  key: string;
  id: string;
  name: PersonName;
  dob: string | null;
  display: string;
}

export interface Candidate {
  hr: HrPerson;
  score: number;
  reasons: string[];
  exactName: boolean;
}

export interface MatchOutcome {
  links: Map<string, { hr: HrPerson; info: MatchInfo; byName: boolean }>;
  questions: { id: string; record: SourceRecord; best: Candidate }[];
  /** Records with no believable counterpart in the HR file. */
  unmatched: SourceRecord[];
}

// Points for each piece of evidence. Tuned on the tuning seeds only (see scripts/eval.ts --tune).
const W = {
  id: 55, idTaken: -40, idUnknown: -10,
  dob: 35, dobSlip: 10, dobDiff: -45,
  last: { exact: 30, variant: 22, typo: 18, initial: 0, missing: 0, different: -30 },
  first: { exact: 25, variant: 20, typo: 15, initial: 10, missing: 0, different: -40 },
  suffixDiff: -40, swapped: -4, uniqueName: 20,
};

/** Enough to ask whether this is a second record for someone already matched: a full last name and a known short name. */
const SECOND_RECORD = 50;

/** One digit off, day and month swapped, or two of year, month and day the same. */
export function dobSlip(a: string, b: string): boolean {
  if (a === b) return false;
  if (a.slice(0, 4) === b.slice(0, 4) && a.slice(5, 7) === b.slice(8, 10) && a.slice(8, 10) === b.slice(5, 7)) return true;
  const [x, y] = [a.split('-'), b.split('-')];
  if (x.filter((v, i) => v === y[i]).length === 2) return true;
  let diff = 0;
  for (let i = 0; i < 10; i++) if (a[i] !== b[i]) diff++;
  return diff === 1;
}

function scoreName(a: PersonName, b: PersonName) {
  const first = compareFirst(a, b);
  const last = compareLast(a, b);
  return { first, last, points: W.first[first] + W.last[last] };
}

export function scorePair(rec: SourceRecord, hr: HrPerson, idsInUse: Set<string>): Candidate {
  const reasons: string[] = [];
  let best = { ...scoreName(rec.name, hr.names[0]), alt: 0, swap: false };
  hr.names.forEach((n, i) => {
    const s = i === 0 ? best : scoreName(rec.name, n);
    if (s.points > best.points) best = { ...s, alt: i, swap: false };
    if (s.first !== 'different' || s.last !== 'different') return;
    const r = scoreName(swapped(rec.name), n);
    const points = r.points + W.swapped;
    if (points > best.points) best = { ...r, points, alt: i, swap: true };
  });
  let score = best.points;
  const hrName = hr.display;
  const sameId = !!rec.id && rec.id === hr.id;

  if (sameId) {
    score += W.id;
    reasons.push('Same employee ID');
  } else if (rec.id && hr.id) {
    score += idsInUse.has(rec.id) ? W.idTaken : W.idUnknown;
    reasons.push(idsInUse.has(rec.id) ? 'Employee ID belongs to someone else in HR' : 'Employee ID is not in the HR file');
  }
  let dob: 'same' | 'slip' | 'diff' | 'none' = 'none';
  if (rec.dob && hr.dob) dob = rec.dob === hr.dob ? 'same' : dobSlip(rec.dob, hr.dob) ? 'slip' : 'diff';
  if (dob === 'same') {
    score += W.dob;
    reasons.push('Same date of birth');
  } else if (dob === 'slip') {
    score += W.dobSlip;
    reasons.push('Dates of birth nearly agree (one part differs, or day and month are swapped)');
  } else if (dob === 'diff') {
    score += W.dobDiff;
    reasons.push('Different dates of birth');
  }
  // A new surname is ordinary when an ID or a birthday also agrees.
  if (best.last === 'different' && best.first !== 'different') {
    if (sameId) score += 20;
    else if (dob === 'same') score += 25;
  }
  if (rec.name.suffix && hr.names[0].suffix && rec.name.suffix !== hr.names[0].suffix) {
    score += W.suffixDiff;
    reasons.push(`"${rec.name.suffix}" against "${hr.names[0].suffix}"`);
  }

  const exactName = best.first === 'exact' && best.last === 'exact';
  if (exactName && !best.swap && best.alt === 0) reasons.push('Same name');
  else if (exactName && best.alt > 0) reasons.push('Matches the preferred or former name in HR');
  if (best.swap) reasons.push('First and last name are swapped');
  if (best.first === 'variant') reasons.push(`"${rec.display}" uses a short or middle name for ${hrName}`);
  if (best.first === 'typo' || best.last === 'typo') reasons.push('One or two letters differ in the name');
  if (best.first === 'initial') reasons.push('Only an initial is given');
  if (best.last === 'variant') reasons.push('Part of a double last name matches');
  if (best.last === 'different') reasons.push('Last names differ');
  if (best.first === 'different') reasons.push('First names differ');

  // Sharing an ID is always worth a question, however odd the rest looks.
  if (sameId) score = Math.max(score, 45);
  return { hr, score: Math.min(100, score), reasons, exactName };
}

export const questionId = (file: string, rec: SourceRecord, hr: HrPerson) => `${file}:${rec.key}=>${hr.key}`;

export function matchPeople(file: 'invoice' | 'payroll', records: SourceRecord[], hr: HrPerson[], s: Settings, decisions: Decision[]): MatchOutcome {
  const out: MatchOutcome = { links: new Map(), questions: [], unmatched: [] };
  const said = new Map(decisions.map((d) => [d.id, d.same]));
  const idsInUse = new Set(hr.map((p) => p.id).filter(Boolean));
  const fullName = (n: PersonName) => `${plain(n.first)}|${plain(n.last)}|${n.suffix}`;
  const count = <T>(items: T[], f: (t: T) => string) => {
    const m = new Map<string, number>();
    for (const i of items) m.set(f(i), (m.get(f(i)) ?? 0) + 1);
    return m;
  };
  const hrNames = count(hr, (p) => fullName(p.names[0]));
  const recNames = count(records, (r) => fullName(r.name));

  const scored = records.map((rec) => {
    const list = hr
      .map((p) => {
        const c = scorePair(rec, p, idsInUse);
        const conflict = c.reasons.some((r) => /Different dates|someone else/.test(r));
        const unique = hrNames.get(fullName(p.names[0])) === 1 && recNames.get(fullName(rec.name)) === 1;
        if (c.exactName && unique && !conflict && c.score < 100) {
          c.score = Math.min(100, c.score + W.uniqueName);
          c.reasons.push('Nobody else has this name in either file');
        }
        return c;
      })
      .filter((c) => c.score >= s.reviewMatch && said.get(questionId(file, rec, c.hr)) !== false)
      .sort((a, b) => b.score - a.score);
    return { rec, list };
  });

  const claimed = new Set<string>();
  const open: typeof scored = [];
  const taken = new Map<string, typeof scored>();
  for (const item of scored) {
    const { rec, list } = item;
    const confirmed = list.find((c) => said.get(questionId(file, rec, c.hr)) === true);
    const best = confirmed ?? list[0];
    const margin = best && list[1] ? best.score - list[1].score : Infinity;
    if (confirmed || (best && best.score >= s.autoMatch && margin >= s.matchMargin)) {
      const level = confirmed ? 'confirmed by you' : best.reasons.includes('Same employee ID') && best.score >= 95 ? 'certain' : 'strong';
      out.links.set(rec.key, {
        hr: best.hr,
        info: { score: confirmed ? 100 : Math.round(best.score), level, reasons: best.reasons },
        byName: !best.reasons.includes('Same employee ID'),
      });
      claimed.add(best.hr.key);
      taken.set(best.hr.key, [...(taken.get(best.hr.key) ?? []), item]);
    } else open.push(item);
  }
  // Two records may share one person only if an ID or a birthday says so. Otherwise one of them may be a stranger with the same name.
  for (const items of taken.values()) {
    if (items.length < 2) continue;
    for (const item of items) {
      const link = out.links.get(item.rec.key)!;
      if (link.info.level === 'confirmed by you' || link.info.reasons.some((r) => r === 'Same employee ID' || r === 'Same date of birth')) continue;
      out.links.delete(item.rec.key);
      open.push(item);
    }
  }
  for (const { rec, list } of open) {
    // Skip people who already have a clear match, unless this one is close enough to be a second record of them.
    const left = list.filter((c) => !claimed.has(c.hr.key) || c.score >= SECOND_RECORD);
    if (left.length) out.questions.push({ id: questionId(file, rec, left[0].hr), record: rec, best: left[0] });
    else out.unmatched.push(rec);
  }
  return out;
}
