export type FileKind = 'invoice' | 'hr' | 'payroll';
export type Tier = 'EE' | 'ES' | 'EC' | 'FAM';
export type Benefit = string; // a plan id from settings, e.g. "medical"
export type Owner = 'insurer' | 'payroll' | 'hr';

/** A CSV after the header row has been found. `rows` keeps the original text so it can be shown and edited. */
export interface Table {
  headers: string[];
  rows: string[][];
  /** 1-based line in the original file for each entry in `rows`. */
  lines: number[];
}

/** canonical field name -> column index in the table */
export type Mapping = Record<string, number>;

export interface FileInput {
  table: Table;
  mapping: Mapping;
}

export interface RowRef {
  file: FileKind;
  row: number; // index into table.rows
  benefit?: Benefit;
  /** Shown for context; the marks in `Evidence.highlight` do not apply to this row. */
  context?: boolean;
}

export interface PlanSettings {
  id: Benefit;
  label: string;
  /** Words that identify this plan in invoice plan names and payroll codes. */
  aliases: string[];
  /** composite: one rate per tier. age: each member priced by age, then added up. unknown: no rate sheet given. */
  rating: 'composite' | 'age' | 'unknown';
  rates?: Partial<Record<Tier, number>>;
  /** Last plan year's rates. Only used to explain a rate error. */
  previousRates?: Partial<Record<Tier, number>>;
  /** For rating "age": monthly rate for a 21-year-old, multiplied by `ageCurve`. */
  ageBase?: number;
  previousAgeBase?: number;
  /** Share of premium the employee pays, for their own cover and for the added cost of dependents. */
  employeeShare?: { employee: number; dependents: number };
  dependentAgeLimit?: number;
}

export interface Settings {
  client: string;
  insurer: string;
  /** YYYY-MM */
  invoiceMonth: string;
  /** YYYY-MM-DD, the last renewal. Ages and rates are fixed from this date. */
  planYearStart: string;
  /** Used only when the HR file has no coverage start date. */
  coverageStartRule: 'date-of-hire' | 'first-of-next-month' | 'first-after-30-days' | 'first-after-60-days';
  /** Used only when the HR file has no coverage end date. */
  coverageEndRule: 'end-of-month' | 'last-day-worked';
  /** How the insurer bills a month in which cover starts or ends part way through. */
  partialMonthBilling: 'full-month' | 'fifteenth' | 'daily';
  /** Which date sets the age used for age-banded rates. */
  ageRule: 'plan-year-start' | 'invoice-month';
  ageCurve: Record<string, number>;
  /** Children under `childRateAge` beyond this many are not charged. */
  maxChildrenCharged: number;
  childRateAge: number;
  dependentAgeLimit: number;
  dependentEndRule: 'end-of-birthday-month' | 'birthday' | 'end-of-year';
  deductionsPerYear: 12 | 24 | 26 | 52;
  /** How many past months an insurer will usually credit for a late termination. */
  retroCreditMonths: number;
  /** Differences up to this many dollars are ignored. */
  tolerance: number;
  /** Match score needed to link two records without asking a person. */
  autoMatch: number;
  /** Below this score two records are treated as unrelated. */
  reviewMatch: number;
  /** The best candidate must beat the runner-up by this much. */
  matchMargin: number;
  plans: PlanSettings[];
}

export interface Decision {
  /** `MatchQuestion.id` */
  id: string;
  same: boolean;
}

export type FindingType =
  | 'left_still_billed'
  | 'billed_not_enrolled'
  | 'missing_from_invoice'
  | 'wrong_tier'
  | 'rate_error'
  | 'deduction_missing'
  | 'deduction_wrong'
  | 'retro_error'
  | 'duplicate_line'
  | 'dependent_over_age';

/** Which way the money is wrong. */
export type Direction =
  | 'overbilled' // the insurer charged too much
  | 'underbilled' // the insurer will ask for this later
  | 'uncollected' // not taken from pay; the employer is covering it
  | 'overcollected' // taken from pay but not owed; due back to the employee
  | 'none';

export interface MatchInfo {
  /** 0-100 */
  score: number;
  level: 'certain' | 'strong' | 'confirmed by you' | 'no match';
  reasons: string[];
}

export interface Evidence {
  file: FileKind;
  rows: RowRef[];
  /** Canonical fields to highlight in those rows. */
  highlight: string[];
  /** Shown when the file has no row for this person. */
  absent?: string;
}

export interface Duration {
  /** Months affected including the invoice month. */
  months: number;
  /** YYYY-MM the problem began, when the files show it. */
  since: string | null;
  basis: string;
}

export interface Finding {
  id: string;
  type: FindingType;
  /** Key of the HR person, or of the invoice subscriber when there is no HR person. */
  personKey: string;
  person: string;
  /** Set when one finding covers a whole plan rather than a person. */
  people?: string[];
  benefits: Benefit[];
  title: string;
  why: string;
  /** Dollars wrong on this month's files. Always positive; `direction` says which way. */
  amount: number;
  direction: Direction;
  /** True when the same error will appear next month if nobody acts. */
  recurring: boolean;
  duration: Duration;
  /** amount x months, if every month since it began looked like this one. */
  toDate: number;
  owner: Owner;
  ownerReason: string;
  match: MatchInfo;
  evidence: Evidence[];
  /** What the amount should be, by plan, when the rate sheet gives it. */
  expected: { benefit: Benefit; file: 'invoice' | 'payroll'; amount: number }[];
  message: { to: Owner; subject: string; body: string };
}

export interface MatchQuestion {
  id: string;
  file: 'invoice' | 'payroll';
  recordName: string;
  hrName: string;
  hrKey: string;
  score: number;
  reasons: string[];
  evidence: Evidence[];
  /** Dollars on the invoice or payroll rows that wait on this answer. */
  held: number;
}

export interface Cleared {
  person: string;
  what: string;
  why: string;
  evidence: RowRef[];
  kind: string;
}

export interface CheckResult {
  settings: Settings;
  findings: Finding[];
  questions: MatchQuestion[];
  /** Things that look like errors but are right, with the reason. */
  cleared: Cleared[];
  /** Checks that could not be done and why. */
  notChecked: string[];
  /** Every link made between files without asking, so it can be audited. */
  links: { file: 'invoice' | 'payroll'; record: string; hrKey: string; hrName: string; score: number; rows: number[] }[];
  counts: {
    invoiceLines: number;
    hrPeople: number;
    payrollLines: number;
    invoiceTotal: number;
    linkedAutomatically: number;
    linkedByName: number;
  };
  totals: {
    thisMonth: number;
    toDate: number;
    byDirection: Record<Direction, number>;
  };
}
