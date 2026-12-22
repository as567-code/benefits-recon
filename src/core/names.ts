// Groups of first names that are used for one another. Enough for a US workforce file; not a complete list.
const NICKNAMES = `
abigail abby gail|abraham abe|alexander alex xander sasha|alexandra alex sandra alexa sasha lexi|alfred al fred|alejandro alex ale|
andrew andy drew|andrea andi|angela angie|anthony tony|antonio tony toni|arthur art|barbara barb|benjamin ben benny|bernard bernie|
beverly bev|bradley brad|calvin cal|carolyn carol|cassandra cass cassie|catherine cathy kate katie cate|charles charlie chuck chas|
charlotte charlie lottie|christina chris tina christy|christine chris chrissy|christopher chris topher kit|clifford cliff|cynthia cindy|daniel dan danny|
danielle dani|david dave|deborah deb debbie|dennis denny|dominic dom nick|donald don donny|dorothy dot dottie|douglas doug|edward ed eddie ted ned|
eleanor ellie nora|elizabeth liz beth betsy eliza lizzie betty libby|emily em emmy|eugene gene|evelyn eve evie|frances fran|francis frank|francisco paco frank pancho|
franklin frank|frederick fred freddie|gabriel gabe|gabriela gabby|geoffrey geoff jeff|gerald jerry|gregory greg|guadalupe lupe|harold hal harry|henry hank harry|
isabella bella izzy|jacob jake|jacqueline jackie|james jim jimmy jamie|janet jan|jeffrey jeff|jennifer jen jenny|jeremy jerry|jessica jess jessie|jesus chuy|joanna jo joann|
john jack johnny jon|jonathan jon jonny|jose pepe|joseph joe joey|joshua josh|judith judy|julia jules|justin jus|katherine kate katie kathy kat kathryn|kathleen kathy kate|kenneth ken kenny|
kimberly kim|kristen kris kristy|kristina kris tina|lawrence larry|leonard leo len lenny|leonardo leo|leslie les|lillian lily|louis lou|lucas luke|lucille lucy|madeline maddie|margaret maggie meg peggy greta|
maria mary mia|matthew matt|maximilian max|megan meg|melissa mel missy|michael mike mikey mick|michelle shelly|miguel mike|mitchell mitch|mohammed mohamed muhammad mo|nancy nan|natalie nat|nathan nate|nathaniel nate nat|
nicholas nick nico|nicole nicki nikki|olivia liv livvy|oluwaseun seun|pamela pam|patricia pat patty trish tricia|patrick pat paddy|peter pete|philip phil|priyanka priya|rachel rae|raymond ray|rebecca becky becca|reginald reggie|
richard rick rich dick ricky|robert bob rob bobby robbie bert|roberto beto|ronald ron ronnie|rosemary rose rosie|russell russ|samantha sam|samuel sam sammy|sandra sandy|sebastian seb|sergei serge|stephanie steph|stephen steve steven|steven steve|
susan sue susie|suzanne sue suzy|sylvia syl|tamara tammy|terrence terry|theodore ted teddy theo|theresa terry tess|thomas tom tommy|timothy tim|tobias toby|vanessa nessa|veronica ronnie vera|victor vic|victoria vicky tori|vincent vince vinny|virginia ginny|
walter walt|wilhelmina mina|william bill will billy liam|yusuf joseph|zachary zach zack|xiaoming ming|vikram vik|siddharth sid|krishna kris|anastasia ana stacy|dimitri dima|ekaterina katya kate|mikhail misha`;

const nickGroups = new Map<string, Set<number>>();
NICKNAMES.split('|').forEach((g, i) => {
  for (const n of g.trim().split(/\s+/)) {
    if (!nickGroups.has(n)) nickGroups.set(n, new Set());
    nickGroups.get(n)!.add(i);
  }
});

export function sameNickname(a: string, b: string): boolean {
  const ga = nickGroups.get(a);
  const gb = nickGroups.get(b);
  if (!ga || !gb) return false;
  for (const g of ga) if (gb.has(g)) return true;
  return false;
}

const SPECIAL: Record<string, string> = { ł: 'l', ø: 'o', ß: 'ss', æ: 'ae', œ: 'oe', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

export function plain(s: string): string {
  return s
    .toLowerCase()
    .replace(/[łøßæœđðþı]/g, (c) => SPECIAL[c])
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`.]/g, '')
    .replace(/[^a-z\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface PersonName {
  first: string;
  middle: string;
  last: string;
  suffix: string;
  /** Text exactly as the file had it. */
  raw: string;
}

const SUFFIX = /[\s,]+(jr|sr|ii|iii|iv)\.?$/i;
const PARTICLES = new Set(['de', 'del', 'della', 'da', 'dos', 'di', 'la', 'le', 'van', 'von', 'der', 'den', 'bin', 'al', 'el', 'st', 'ter', 'mac']);

/** Reads "Last, First M", "First M Last" and "First de la Last". */
export function parseName(raw: string): PersonName {
  let s = raw.trim().replace(/\s+/g, ' ');
  let suffix = '';
  // "Smith Jr, John" and "John Smith Jr"
  const inner = s.match(/^([^,]+?)\s+(jr|sr|ii|iii|iv)\.?\s*,\s*(.+)$/i);
  if (inner) {
    suffix = inner[2].toLowerCase();
    s = `${inner[1]}, ${inner[3]}`;
  } else {
    const m = s.match(SUFFIX);
    if (m) {
      suffix = m[1].toLowerCase();
      s = s.replace(SUFFIX, '');
    }
  }
  const comma = s.indexOf(',');
  if (comma > 0) {
    const last = plain(s.slice(0, comma));
    const rest = plain(s.slice(comma + 1)).split(' ').filter(Boolean);
    const { first, middle } = splitGiven(rest);
    return { first, middle, last, suffix, raw };
  }
  const words = plain(s).split(' ').filter(Boolean);
  if (words.length < 2) return { first: '', middle: '', last: words[0] ?? '', suffix, raw };
  let start = words.length - 1;
  while (start > 1 && PARTICLES.has(words[start - 1])) start--;
  const { first, middle } = splitGiven(words.slice(0, start));
  return { first, middle, last: words.slice(start).join(' '), suffix, raw };
}

function splitGiven(words: string[]): { first: string; middle: string } {
  return { first: words[0] ?? '', middle: words.slice(1).join(' ') };
}

export function nameFromParts(first: string, last: string): PersonName {
  return parseName(`${last.trim()}, ${first.trim()}`);
}

/** Optimal string alignment distance: insert, delete, substitute, swap neighbours. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/** One slip in a short name, two in a long one. Three-letter names must be exact: Lee is not Lew. */
export function isTypo(a: string, b: string): boolean {
  const len = Math.min(a.length, b.length);
  if (len < 4 || a[0] !== b[0]) return false;
  return editDistance(a, b) <= (len >= 8 ? 2 : 1);
}

export type PartMatch = 'exact' | 'variant' | 'typo' | 'initial' | 'missing' | 'different';

const memo = <T>(f: (s: string) => T) => {
  const seen = new Map<string, T>();
  return (s: string): T => {
    let v = seen.get(s);
    if (v === undefined) {
      if (seen.size > 20000) seen.clear();
      seen.set(s, (v = f(s)));
    }
    return v;
  };
};
const squash = memo((s) => s.replace(/[\s-]/g, ''));
const parts = memo((s) => s.split(/[\s-]/).filter((w) => w.length > 2 && !PARTICLES.has(w)));

export function compareFirst(a: PersonName, b: PersonName): PartMatch {
  if (!a.first || !b.first) return 'missing';
  if (squash(a.first) === squash(b.first)) return 'exact';
  // "Mary Ann" against "Maryann"
  if (squash(a.first + a.middle) === squash(b.first + b.middle)) return 'exact';
  if (a.first.length === 1 || b.first.length === 1) return a.first[0] === b.first[0] ? 'initial' : 'different';
  if (sameNickname(a.first, b.first)) return 'variant';
  // Goes by their middle name
  if ((a.middle && a.middle === b.first) || (b.middle && b.middle === a.first)) return 'variant';
  if (isTypo(a.first, b.first)) return 'typo';
  return 'different';
}

export function compareLast(a: PersonName, b: PersonName): PartMatch {
  if (!a.last || !b.last) return 'missing';
  if (squash(a.last) === squash(b.last)) return 'exact';
  const pa = parts(a.last);
  const pb = parts(b.last);
  if ((pa.length > 1 || pb.length > 1) && pa.some((w) => pb.includes(w))) return 'variant';
  if (isTypo(squash(a.last), squash(b.last))) return 'typo';
  return 'different';
}

/** "De la Cruz Isaac" read as first "de", middle "la cruz", last "isaac" becomes Isaac de la Cruz. */
export const swapped = (n: PersonName): PersonName =>
  PARTICLES.has(n.first) ? { ...n, first: n.last, middle: '', last: `${n.first} ${n.middle}`.trim() } : { ...n, first: n.last, last: n.first };
