import type { Settings } from './types.ts';

/** Settings are plain JSON. structuredClone is missing in some places this runs, such as an n8n Code node. */
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * Federal default age curve, used when a state has not set its own.
 * Source: CMS, "State Specific Age Curve Variations", default premium ratio column.
 * https://www.cms.gov/files/document/statespecificagecurvevariations021317pdf
 * Key 14 means "0-14" and key 64 means "64 and older".
 */
export const FEDERAL_AGE_CURVE: Record<string, number> = {
  14: 0.765, 15: 0.833, 16: 0.859, 17: 0.885, 18: 0.913, 19: 0.941, 20: 0.97, 21: 1, 22: 1, 23: 1, 24: 1, 25: 1.004,
  26: 1.024, 27: 1.048, 28: 1.087, 29: 1.119, 30: 1.135, 31: 1.159, 32: 1.183, 33: 1.198, 34: 1.214, 35: 1.222,
  36: 1.23, 37: 1.238, 38: 1.246, 39: 1.262, 40: 1.278, 41: 1.302, 42: 1.325, 43: 1.357, 44: 1.397, 45: 1.444,
  46: 1.5, 47: 1.563, 48: 1.635, 49: 1.706, 50: 1.786, 51: 1.865, 52: 1.952, 53: 2.04, 54: 2.135, 55: 2.23,
  56: 2.333, 57: 2.437, 58: 2.548, 59: 2.603, 60: 2.714, 61: 2.81, 62: 2.873, 63: 2.952, 64: 3,
};

export const DEFAULTS: Settings = {
  client: 'Client',
  insurer: 'Insurer',
  invoiceMonth: '',
  planYearStart: '',
  coverageStartRule: 'first-of-next-month',
  coverageEndRule: 'end-of-month',
  partialMonthBilling: 'full-month',
  ageRule: 'plan-year-start',
  ageCurve: FEDERAL_AGE_CURVE,
  maxChildrenCharged: 3,
  childRateAge: 21,
  dependentAgeLimit: 26,
  dependentEndRule: 'end-of-birthday-month',
  deductionsPerYear: 24,
  retroCreditMonths: 2,
  tolerance: 0.05,
  autoMatch: 70,
  reviewMatch: 40,
  matchMargin: 12,
  plans: [],
};

/** What each rule means and why it is a setting. Shown on the site and in the README. */
export const RULE_NOTES: { key: keyof Settings; label: string; options: Record<string, string>; note: string }[] = [
  { key: 'coverageStartRule', label: 'New hires are covered from', options: { 'date-of-hire': 'the hire date', 'first-of-next-month': 'the 1st of the month after hire', 'first-after-30-days': 'the 1st after 30 days', 'first-after-60-days': 'the 1st after 60 days' }, note: 'Only used when the HR file has no coverage start date. Set by the employer in the plan documents; federal rules cap the wait at 90 days (45 CFR 147.116).' },
  { key: 'coverageEndRule', label: 'When someone leaves, cover ends', options: { 'end-of-month': 'at the end of that month', 'last-day-worked': 'on their last day' }, note: 'Only used when the HR file has no coverage end date. Differs by plan, and some states set a minimum.' },
  { key: 'partialMonthBilling', label: 'Part months are billed', options: { 'full-month': 'as a full month', fifteenth: 'in full if covered through the 15th, otherwise not at all', daily: 'by the day' }, note: 'Set by the insurer. Check the group contract.' },
  { key: 'ageRule', label: 'Age-banded rates use the age', options: { 'plan-year-start': 'at the last renewal', 'invoice-month': 'in the invoice month' }, note: 'For US small-group medical it is the age at issue or renewal (45 CFR 147.102). Life and disability plans often differ.' },
  { key: 'dependentEndRule', label: 'Cover for a child ends', options: { 'end-of-birthday-month': 'at the end of the birthday month', birthday: 'on the birthday', 'end-of-year': 'at the end of that year' }, note: 'Federal rules require medical cover until 26 (45 CFR 147.120). Plans choose the exact day, and some states allow longer.' },
];
