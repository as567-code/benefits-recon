import type { Table } from './types.ts';

/** RFC 4180 parser that also accepts semicolons and tabs, and quoted line breaks. */
export function parseCsv(text: string): { cells: string[]; line: number }[] {
  const src = text.replace(/^\uFEFF/, '');
  const sep = guessSeparator(src);
  const out: { cells: string[]; line: number }[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let startLine = 1;
  const endRow = () => {
    cells.push(cell);
    out.push({ cells: cells.map((c) => c.trim()), line: startLine });
    cells = [];
    cell = '';
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (ch === sep) {
      cells.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
      line++;
      startLine = line;
    } else cell += ch;
  }
  if (cell !== '' || cells.length) endRow();
  return out;
}

function guessSeparator(src: string): string {
  const head = src.split(/\r?\n/).slice(0, 12).join('\n').replace(/"[^"]*"/g, '');
  const count = (c: string) => head.split(c).length - 1;
  return [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
}

/** A cell that starts like a formula would run when opened in a spreadsheet. Amounts such as -40.00 are left alone. */
const defuse = (c: string) => (/^[=+@\t\r]|^-(?![\d$.,]+$)/.test(c) ? `'${c}` : c);

export function toCsv(rows: string[][]): string {
  return rows
    .map((r) => r.map(defuse).map((c) => (/[",\n\r;\t]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(','))
    .join('\n') + '\n';
}

export function tableToCsv(t: Table): string {
  return toCsv([t.headers, ...t.rows]);
}
