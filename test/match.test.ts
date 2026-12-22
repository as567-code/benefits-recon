import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareFirst, compareLast, editDistance, parseName, swapped } from '../src/core/names.ts';
import { dobSlip } from '../src/core/match.ts';
import { check, only } from './helpers.ts';

const hr = (id: string, name: string, dob = '1985-05-05', former = '') => `${id},"${name}",${dob},Employee,Active,2020-01-05,,Dental,EE,2026-01-01,,,${former}`;
const inv = (name: string, member: string, id = '', dob = '') => `"${name}",${member},${id},${dob},Dental,EE,2026-10,Current,40.00`;
const noPay = (s = {}) => s;
/** Only what the matcher decided: links, questions, and who was left with no match. */
const outcome = (h: string[], i: string[], decisions: { id: string; same: boolean }[] = []) => {
  const r = check({ hr: h, inv: i, ...noPay() }, undefined, decisions);
  return {
    links: r.links.map((l) => `${l.record}>${l.hrName}`), questions: r.questions,
    unknown: r.findings.filter((f) => f.type === 'billed_not_enrolled').map((f) => f.person),
    missing: r.findings.filter((f) => f.type === 'missing_from_invoice').map((f) => f.person), result: r,
  };
};

test('names are read in either order, with particles and suffixes', () => {
  assert.deepEqual({ ...parseName('de la Cruz, José M.'), raw: 0 }, { first: 'jose', middle: 'm', last: 'de la cruz', suffix: '', raw: 0 });
  assert.equal(parseName('Isaac de la Cruz').last, 'de la cruz');
  assert.equal(parseName('Smith Jr, John').suffix, 'jr');
  assert.equal(swapped(parseName('De La Cruz Isaac')).last, 'de la cruz');
});

test('first and last name comparison', () => {
  const n = parseName;
  assert.equal(compareFirst(n('Bob Lee'), n('Robert Lee')), 'variant');
  assert.equal(compareFirst(n('Łukasz Tran'), n('LUKASZ TRAN')), 'exact');
  assert.equal(compareFirst(n('R Lee'), n('Robert Lee')), 'initial');
  assert.equal(compareFirst(n('Anna Lee'), n('Omar Lee')), 'different');
  assert.equal(compareLast(n('Ana Lee'), n('Ana Lew')), 'different', 'short names are not typos of each other');
  assert.equal(compareLast(n('Ana Garcia-Lopez'), n('Ana Lopez')), 'variant');
  assert.equal(compareLast(n('Ana Featherstone'), n('Ana Faetherstone')), 'typo');
  assert.equal(editDistance('caleb', 'caelb'), 1);
});

test('the same employee ID links a new surname when the first name agrees', () => {
  const o = outcome([hr('7', 'Mei Castellanos')], [inv('Mei Tanaka', 'W1', '7')]);
  assert.deepEqual(o.links, ['Mei Tanaka>Mei Castellanos']);
});

test('a former last name in HR links without a question', () => {
  const o = outcome([hr('7', 'Mei Castellanos', '1985-05-05', 'Tanaka')], [inv('Mei Tanaka', 'W1')]);
  assert.deepEqual(o.links, ['Mei Tanaka>Mei Castellanos']);
});

test('swapped order and lost accents link', () => {
  const o = outcome([hr('7', 'Joaquín Núñez')], [inv('Nunez Joaquin', 'W1')]);
  assert.equal(o.links.length, 1);
  assert.equal(o.questions.length, 0);
});

test('a nickname alone is a question, and nothing is reported while it is open', () => {
  const o = outcome([hr('7', 'Robert Okafor')], [inv('Bob Okafor', 'W1')]);
  assert.equal(o.links.length, 0);
  assert.equal(only(o.questions).hrName, 'Robert Okafor');
  assert.deepEqual([o.unknown, o.missing], [[], []]);
});

test('a nickname with the same birthday links', () => {
  assert.equal(outcome([hr('7', 'Robert Okafor')], [inv('Bob Okafor', 'W1', '', '1985-05-05')]).links.length, 1);
});

test('answering the question settles it either way', () => {
  const rows: [string[], string[]] = [[hr('7', 'Robert Okafor')], [inv('Bob Okafor', 'W1')]];
  const id = only(outcome(...rows).questions).id;
  const yes = outcome(...rows, [{ id, same: true }]);
  assert.deepEqual([yes.links.length, yes.questions.length, yes.unknown, yes.missing], [1, 0, [], []]);
  const no = outcome(...rows, [{ id, same: false }]);
  assert.deepEqual([no.links.length, no.questions.length, no.unknown, no.missing], [0, 0, ['Bob Okafor'], ['Robert Okafor']]);
});

test('father and son with one name are never guessed', () => {
  const o = outcome([hr('1', 'James Park Sr', '1960-01-01'), hr('2', 'James Park Jr', '1996-02-02')], [inv('James Park', 'W1'), inv('James Park', 'W2')]);
  assert.equal(o.links.length, 0);
  assert.equal(o.questions.length, 2);
  const byDob = outcome([hr('1', 'James Park Sr', '1960-01-01'), hr('2', 'James Park Jr', '1996-02-02')], [inv('James Park', 'W1', '', '1996-02-02'), inv('James Park', 'W2', '', '1960-01-01')]);
  assert.deepEqual(byDob.links.sort(), ['James Park>James Park Jr', 'James Park>James Park Sr']);
});

test('twins share a surname and a birthday but not a record', () => {
  const o = outcome([hr('1', 'Priya Shah', '1990-03-03')], [inv('Rohan Shah', 'W1', '', '1990-03-03')]);
  assert.equal(o.links.length, 0);
});

test('one ID on two different people is a question, not a merge', () => {
  const o = outcome([hr('7', 'Omar Haddad'), hr('8', 'Ruth Clark', '1970-07-07')], [inv('Ruth Clark', 'W1', '7', '1970-07-07')]);
  assert.equal(o.links.length, 0);
  assert.equal(o.questions.length, 1);
});

test('a maiden name that collides with a colleague does not take over the colleague', () => {
  // Jennifer Goldstein is still "Banerjee" at the insurer, and there is a real Jennifer Banerjee whose name is printed the wrong way round.
  const o = outcome([hr('1', 'Jennifer Banerjee', '1978-08-01'), hr('2', 'Jennifer Goldstein', '1998-01-15')], [inv('Jennifer, Banerjee', 'W1'), inv('Banerjee, Jennifer', 'W2')]);
  assert.equal(o.links.length, 0);
  assert.ok(o.questions.length >= 1);
  assert.deepEqual(o.unknown, []);
});

test('left over on both sides with half a name in common becomes a question', () => {
  const o = outcome([hr('1', 'Mei Castellanos'), hr('2', 'Omar Haddad')], [inv('Mei Tanaka', 'W1'), inv('Omar Haddad', 'W2')]);
  assert.equal(only(o.questions).hrName, 'Mei Castellanos');
  const yes = outcome([hr('1', 'Mei Castellanos'), hr('2', 'Omar Haddad')], [inv('Mei Tanaka', 'W1'), inv('Omar Haddad', 'W2')], [{ id: o.questions[0].id, same: true }]);
  assert.deepEqual([yes.unknown, yes.missing, yes.questions.length], [[], [], 0]);
});

test('birthdays: one part wrong is a slip, two parts wrong is another person', () => {
  assert.ok(dobSlip('1985-05-05', '1985-05-14'));
  assert.ok(dobSlip('1985-04-05', '1985-05-04'));
  assert.ok(!dobSlip('1985-05-05', '1986-06-05'));
});
