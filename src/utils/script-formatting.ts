import type { FormattingOptions, Range } from 'vscode';
import { dropSourceLine } from './drop-rate-analysis';
import { parseMapInfoConnectionLine } from './map-preview';
import { isScriptCommentLine, scriptCodeBeforeComment } from './script-labels';
import { configTableName, layoutColumns } from './table-configs';

const MIN_COLUMNS: Record<string, number> = {
  'merchant.txt': 7, 'mongen.txt': 6, 'npcs.txt': 7,
  'autorunrobot.txt': 5, 'robot.txt': 2, monitems: 2,
};

interface Row {
  group: string;
  fields: string[];
  length: number;
}

export interface FormatChange {
  line: number;
  start: number;
  end: number;
  text: string;
}

// Use two cells for Chinese and the middle dot in monster names, independently
// of the local font. Keep combining marks attached to the preceding cell.
function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (ch <= '\x7f') width++;
    else if (!/[\p{Mark}\u200d]/u.test(ch)) width += /[\uff61-\uffdc]/u.test(ch) ? 1 : 2;
  }
  return width;
}

function mapRow(code: string): Row | undefined {
  // Everything inside the brackets (including spaces in the name) and
  // everything after them (including command arguments) must stay intact.
  const header = /^(\[[^\]]+\])[ \t]*(\S.*)$/.exec(code);
  if (header && !isScriptCommentLine(header[2])) {
    return { group: 'header', fields: header.slice(1), length: code.length };
  }
  const connection = parseMapInfoConnectionLine(code, 1);
  if (!connection) return;
  const ends = [connection.from, connection.to].map(({ span }) => {
    const [map, ...coords] = code.slice(span.start, span.end).split(/[ \t]+/);
    return coords.join('').includes(',') ? [map, coords.join(' ')] : [map, ...coords];
  });
  return {
    group: 'link' + ends[0].length + ends[1].length,
    fields: [...ends[0], '->', ...ends[1]], length: connection.to.span.end,
  };
}

function configRow(table: string, code: string): Row | undefined {
  if (table === 'mapinfo.txt') return mapRow(code);
  if (table === 'monitems' && !/^\d+\/\d+[ \t]/.test(code)) return;
  if (table === 'autorunrobot.txt' && !/^#AUTORUN[ \t]/i.test(code)) return;
  if (table !== 'autorunrobot.txt' && /^[#\[({}]/.test(code)) return;
  const columns = layoutColumns(code);
  if (columns.length < MIN_COLUMNS[table]) return;
  return { group: table, fields: columns.map(column => column.value), length: columns[columns.length - 1].end };
}

function formatTable(
  table: string, read: (line: number) => string, range: Range, last: number
): FormatChange[] {
  const widths = new Map<string, number[]>();
  const rows: (Row & { line: number; start: number; source: string; sizes: number[] })[] = [];
  for (let line = range.start.line; line <= last; line++) {
    const raw = read(line);
    if (isScriptCommentLine(raw)) continue;
    const code = table === 'monitems' ? dropSourceLine(raw)
      : (table === 'mapinfo.txt' ? scriptCodeBeforeComment(raw) : raw).replace(/^\uFEFF?[ \t]*|[ \t]+$/g, '');
    if (!code) continue;
    const row = configRow(table, code);
    if (!row) continue;
    const dataStart = raw.indexOf(code);
    const end = dataStart + row.length;
    // Preserve the BOM and the indentation of nested drop groups. Never
    // extend a replacement outside the selected records.
    const start = table === 'monitems' ? dataStart : raw.startsWith('\uFEFF') ? 1 : 0;
    if ((line === range.start.line && start < range.start.character)
      || (line === range.end.line && end > range.end.character)) continue;
    const group = row.group + raw.slice(0, start).replace(/^\uFEFF/, '');
    const sizes = row.fields.map(displayWidth);
    const max = widths.get(group) || [];
    sizes.forEach((size, i) => { max[i] = Math.max(max[i] || 0, size); });
    widths.set(group, max);
    rows.push({ ...row, group, line, start, source: raw.slice(start, end), sizes });
  }

  const edits: FormatChange[] = [];
  for (const { line, start, source, fields, sizes, group } of rows) {
    const max = widths.get(group)!;
    const text = fields.map((field, i) => i === fields.length - 1
      ? field : field + ' '.repeat(max[i] - sizes[i] + 4)).join('');
    if (text !== source) edits.push({ line, start, end: start + source.length, text });
  }
  return edits;
}

/** Inspect preceding directives even when a selection starts inside a dialogue. */
function formatScript(
  read: (line: number) => string, range: Range, last: number, options: FormattingOptions, gom: boolean
): FormatChange[] {
  const unit = options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
  const edits: FormatChange[] = [];
  let indent: string | undefined;
  for (let line = 0; line <= last; line++) {
    const raw = read(line);
    const directive = /^(\uFEFF?)([ \t]*)#(IF|IFCOUNT|OR|AND|ACT|ELSEACT|SAY|ELSESAY)\b/i.exec(raw);
    if (directive && (gom || directive[3].toUpperCase() !== 'IFCOUNT')) {
      indent = /SAY$/i.test(directive[3]) ? undefined : directive[2] + unit;
      continue;
    }
    if (/^\s*(?:\[|[{}])/.test(raw)) indent = undefined;
    if (!indent || line < range.start.line || (line === range.start.line && range.start.character > 0)) continue;
    const command = /^([ \t]*)(?:[A-Za-z_]|<\$[^>]+>\.)/.exec(raw);
    if (command && command[1] !== indent && (line !== range.end.line || range.end.character >= raw.trimEnd().length)) {
      edits.push({ line, start: 0, end: command[1].length, text: indent });
    }
  }
  return edits;
}

/** Read the editor snapshot only. No file re-encoding or newline replacements. */
export function formatScriptRange(
  fileName: string, read: (line: number) => string, range: Range, options: FormattingOptions, gom = true
): FormatChange[] {
  const last = range.end.character === 0 ? range.end.line - 1 : range.end.line;
  if (last < range.start.line) return [];
  const table = configTableName(fileName);
  return table ? formatTable(table, read, range, last) : formatScript(read, range, last, options, gom);
}
