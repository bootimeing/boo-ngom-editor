import { EngineId } from '../types';
import { findScriptCommandInvocations, ScriptCommandInvocation, ScriptTextSpan } from './command-arguments';

export type ScriptLabelReferenceKind = 'ui' | 'goto';

export interface ScriptLabelReference {
  kind: ScriptLabelReferenceKind;
  command?: string;
  qFunction?: 'required' | 'fallback';
  name: string;
  rawName: string;
  markerStart: number;
  nameStart: number;
  end: number;
}

export interface LocatedScriptLabelReference extends ScriptLabelReference {
  line: number;
}

export interface ScriptLabelDefinition {
  name: string;
  key: string;
  line: number;
  start: number;
  end: number;
}

export interface ScriptLabelResolutionOptions {
  engine?: EngineId;
  additionalDefinedLabelKeys?: ReadonlySet<string>;
  skipSectionedDataDocuments?: boolean;
  isAdditionalDefinedLabel?: (normalizedName: string) => boolean;
  isQFunctionLabelDefined?: (normalizedName: string) => boolean;
}

export type ScriptCommandCallbackKind = 'timer' | 'button' | 'addDlg' | 'control' | 'hook';

const HOOK_LABELS = {
  SETPHYSICALATTACKHOOK: 'HookAttack', SETMAGICATTACKHOOK: 'HookMagic',
  SETPHYSICALSTRUCKHOOK: 'HookStruck', SETMAGICSTRUCKHOOK: 'HookMagicStruck',
} as const;
type TimerCommand = `SET${'ON' | 'OFF'}TIMER${'' | 'EX' | 'MS'}`;
type CallbackCommand = TimerCommand | 'ADDBUTTON' | 'ADDBUTTONEX' | 'ADDDLG' | 'SELECTBAGITEM'
  | 'ADDCLIENTCONTROL' | keyof typeof HOOK_LABELS;

export interface ScriptCommandCallbackReference {
  kind: ScriptCommandCallbackKind;
  command: CallbackCommand;
  id: string;
  label: string;
  targetFileName: 'QManage.txt' | 'QFunction-0.txt';
  commandSpan: ScriptTextSpan;
  idSpan: ScriptTextSpan;
}

export interface PersonalTimerRule {
  prefix: 'OnTimer' | 'OnTimerEx' | '_@OnTimerEx' | 'OnTimerMS';
  target: ScriptCommandCallbackReference['targetFileName'];
  max: number;
}

/** Keep navigation, the outline and the variable panel on the same numbering rules. */
export function personalTimerRules(engine: EngineId): PersonalTimerRule[] {
  const rules: PersonalTimerRule[] = [
    { prefix: 'OnTimer', target: 'QManage.txt', max: 255 },
    { prefix: engine === '996PC' ? 'OnTimerMS' : 'OnTimerEx', target: 'QManage.txt', max: engine === 'GOM' ? 30 : 9 },
  ];
  if (engine === 'GOM') rules.push({ prefix: '_@OnTimerEx', target: 'QFunction-0.txt', max: 30 });
  return rules;
}

// Fixed-position script callbacks, verified against each engine's help.
// 996PC documents DelayCall, but its DelayGoto entry has no verified signature.
const LABEL_CALLBACK_COMMANDS: readonly {
  name: string;
  argument: number;
  engines: readonly EngineId[];
  qFunction?: ScriptLabelReference['qFunction'];
}[] = [
  { name: 'DELAYGOTO', argument: 1, engines: ['GOM', 'GEE'] },
  { name: 'DELAYCALL', argument: 1, engines: ['GOM', 'GEE', '996PC'] },
  { name: 'SENDCENTERMSG', argument: 5, engines: ['GOM', 'GEE', '996PC'], qFunction: 'required' },
  { name: 'SENDDELAYMSG', argument: 4, engines: ['GOM', 'GEE', '996PC'], qFunction: 'fallback' },
  { name: 'HTTPPOST', argument: 3, engines: ['GEE'] },
  { name: 'HTTPGET', argument: 1, engines: ['GEE'] },
  { name: 'HTTPGETEX', argument: 1, engines: ['GOM'] },
  { name: 'HTTPPOSTEX', argument: 3, engines: ['GOM'] },
  { name: 'OPENINPUTBOX', argument: 0, engines: ['GOM'] },
  { name: 'MESSAGEBOX', argument: 1, engines: ['GOM'] },
  { name: 'SHOWPROGRESSBARDLG', argument: 1, engines: ['GOM'], qFunction: 'required' },
  { name: 'PLAYDICE', argument: 1, engines: ['GOM'] },
  { name: 'LOOPBAGITEMS', argument: 0, engines: ['996PC'] },
];

// 官方系统回调标签（按钮/对话标签中的 /@ 或 /@@ 调用），用于避免误报
const OFFICIAL_SYSTEM_UI_LABELS = new Set([
  'BUHERO',
  'BUILDGUILDNOW',
  'CASTLENAME',
  'CHECKNO',
  'COPYTOCLIPBOARD1',
  'CREATEHERO',
  'DEALGOLD',
  'DEALYBME',
  'DONATE',
  'GUILDWAR',
  'OFFLINEMSG',
  'RECEIPTS',
  'SENDMSG',
  'USEITEMNAME',
  'USEITEMNAME0',
  'USEITEMNAME1',
  'USEITEMNAME2',
  'USEITEMNAME3',
  'USEITEMNAME4',
  'USEITEMNAME5',
  'USEITEMNAME6',
  'USEITEMNAME7',
  'USEITEMNAME8',
  'USEITEMNAME9',
  'USEITEMNAME10',
  'USEITEMNAME11',
  'USEITEMNAME12',
  'INPUTSTRING',
  'INPUTSTRING1',
  'INPUTSTRING2',
  'INPUTSTRING3',
  'INPUTSTRING10',
  'INPUTSTRING22',
  'INPUTSTRING40',
  'INPUTSTRING60',
  'INPUTSTRING61',
  'INPUTSTRING62',
  'INPUTSTRING63',
  'INPUTINTEGER',
  'INPUTINTEGER1',
  'INPUTINTEGER2',
  'INPUTINTEGER3',
  'INPUTINTEGER22',
  'INPUTINTEGER41',
  'INPUTINTEGER300',
  'WITHDRAWAL',
]);

export function scriptCodeBeforeComment(line: string): string {
  if (!/(?:^|\s)(?:;|\/\/)/.test(line)) return line;
  let quote = '', angle = 0, group = 0;
  for (let index = 0; index < line.length; index++) {
    const ch = line[index];
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '<' && /[&$\p{L}]/u.test(line[index + 1] || '')) angle++;
    else if (ch === '>' && angle) angle--;
    else if ('([{'.includes(ch)) group++;
    else if (')]}'.includes(ch) && group) group--;
    else if (!angle && !group && (index === 0 || /\s/.test(line[index - 1])) &&
      (ch === ';' || line.startsWith('//', index))) return line.slice(0, index);
  }
  return line;
}

export function isScriptCommentLine(line: string): boolean {
  return /^\s*(?:;|\/\/)/.test(line);
}

function isReferenceTerminator(character: string): boolean {
  return /\s/.test(character) || character === ']' || character === '>'
    || character === '/' || character === '\\' || character === '(';
}

function isGenericAtLabelTerminator(character: string): boolean {
  return /\s/.test(character) || '[]()<>{},;:/\\'.includes(character);
}

function readUntilTerminator(
  text: string,
  start: number,
  isTerminator: (character: string) => boolean
): string {
  let end = start;
  while (end < text.length && !isTerminator(text[end])) end++;
  return text.slice(start, end);
}

function normalizeReferenceName(rawName: string, kind: ScriptLabelReferenceKind): string {
  // /@@InputStringN and /@@InputIntegerN dispatch to [@InputStringN]/[@InputIntegerN].
  if (kind === 'ui' && /^@INPUT(?:STRING|INTEGER)\d+$/i.test(rawName)) {
    return rawName.slice(1);
  }
  return rawName;
}

function createReference(
  lineText: string,
  kind: ScriptLabelReferenceKind,
  markerStart: number,
  nameStart: number
): ScriptLabelReference | undefined {
  const rawName = readUntilTerminator(lineText, nameStart, isReferenceTerminator);
  if (!rawName) return undefined;
  return {
    kind,
    name: normalizeReferenceName(rawName, kind),
    rawName,
    markerStart,
    nameStart,
    end: nameStart + rawName.length,
  };
}

export function normalizeScriptLabelKey(label: string): string {
  return label.trim().toUpperCase();
}

function callbackInvocation(lineText: string, engine: EngineId): ScriptCommandInvocation<CallbackCommand> | undefined {
  const directive = /^\s*#([A-Za-z]+)/.exec(lineText)?.[1].toUpperCase();
  if (directive && directive !== 'ACT' && directive !== 'ELSEACT') return undefined;
  return findScriptCommandInvocations(scriptCodeBeforeComment(lineText), typed => {
    const name = typed.toUpperCase();
    if (name === 'ADDBUTTON' || /^SET(?:ON|OFF)TIMER$/.test(name)
      || (engine === '996PC' ? /^SET(?:ON|OFF)TIMERMS$/ : /^SET(?:ON|OFF)TIMEREX$/).test(name)
      || (engine === 'GOM' && (/^(?:ADDBUTTONEX|ADDDLG|SELECTBAGITEM|ADDCLIENTCONTROL)$/.test(name)
        || Object.prototype.hasOwnProperty.call(HOOK_LABELS, name)))) return name as CallbackCommand;
    return undefined;
  }).find(invocation => invocation.form === 'line');
}

function timerRule(invocation: ScriptCommandInvocation<CallbackCommand>, engine: EngineId) {
  const args = invocation.arguments;
  const rules = personalTimerRules(engine);
  const command = invocation.command;
  if (command.endsWith('TIMER')) return rules[0];
  const index = command.startsWith('SETON') ? 4 : 1;
  // QF is positional. A misplaced selector cannot establish a QM or a QF callback.
  if (args.some((arg, i) => i !== index && /^QF$/i.test(arg.text))) return undefined;
  const selector = args[index];
  if (!selector) return rules[1];
  return /^QF$/i.test(selector.text) ? rules[2] : undefined;
}

/** Include unresolved operands for statistics, never turn them into definition links. */
export function personalTimerOperation(lineText: string, engine: EngineId) {
  const invocation = callbackInvocation(lineText, engine);
  if (!invocation || !/^SET(?:ON|OFF)TIMER/.test(invocation.command)) return undefined;
  const rule = timerRule(invocation, engine);
  const idSpan = invocation.arguments[0] || invocation.commandSpan;
  const id = rule && staticId(idSpan.text, 0, rule.max);
  return { rule, id, idSpan, command: invocation.command };
}

function firstPackedField(span: ScriptTextSpan): ScriptTextSpan {
  const text = span.text.split('|', 1)[0];
  return { start: span.start, end: span.start + text.length, text };
}

function controlCallbacks(invocation: ScriptCommandInvocation<CallbackCommand>): ScriptCommandCallbackReference[] {
  const [mode, packed, explicit] = invocation.arguments;
  if (!packed || /^(?:MODIFY|VISIBLE|ENABLED)$/i.test(mode.text)) return [];
  const fields = packed.text.split('|');
  const combo = /^COMBO$/i.test(mode.text);
  if (combo ? fields.length !== 10 || fields[7] !== '1' : fields.length !== 12 || fields[8] !== '1') return [];
  const name = firstPackedField(packed);
  if (!name.text || /[<>$]/.test(name.text) || (!combo && !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name.text))) return [];
  const label = normalizeStaticDirectCallbackLabel(explicit?.text ?? '@ControlClick_' + name.text);
  if (!label) return [];
  if (combo && (!fields[9] || /[<$]|^#|##|#$/.test(fields[9]))) return [];
  return (combo ? fields[9].split('#') : ['']).map((_, index) => ({
    kind: 'control', command: 'ADDCLIENTCONTROL', commandSpan: invocation.commandSpan,
    idSpan: explicit ?? name, id: name.text, label: combo ? label + '_' + index : label, targetFileName: 'QFunction-0.txt',
  }));
}

/** Only matching command and operand spans participate in implicit callback navigation. */
export function findScriptCommandCallbackReferences(
  lineText: string,
  engine: EngineId
): ScriptCommandCallbackReference[] {
  const invocation = callbackInvocation(lineText, engine);
  if (!invocation) return [];
  const { command, commandSpan, arguments: args } = invocation;
  if (command === 'ADDCLIENTCONTROL') return controlCallbacks(invocation);
  if (command === 'ADDBUTTON' || command === 'ADDBUTTONEX') {
    const ex = command === 'ADDBUTTONEX';
    if (!args[ex ? 0 : 1] || engine === '996PC' && args.length === 3) return [];
    // EX always has nine base arguments. The first field packs ID, X, Y, movement and group.
    if (ex && (args.length < 9 || args.length > 10 || !/^[^|]+(?:\|[^|]+){4,6}$/.test(args[0].text))) return [];
    const idSpan = ex ? firstPackedField(args[0]) : args[1];
    const id = staticId(idSpan.text, 1, ex || engine === 'GEE' ? 200 : 100);
    return id ? [{ kind: 'button', command, commandSpan, idSpan, id, label: 'ButtonClick' + id, targetFileName: 'QFunction-0.txt' }] : [];
  }
  if (command === 'ADDDLG' || command === 'SELECTBAGITEM') {
    const idSpan = args[command === 'ADDDLG' ? 7 : 0];
    if (!idSpan) return [];
    const id = normalizeStaticDirectCallbackLabel(command === 'SELECTBAGITEM' && !idSpan.text.startsWith('@') ? '@' + idSpan.text : idSpan.text);
    return id ? [{ kind: 'addDlg', command, commandSpan, idSpan, id, label: id, targetFileName: 'QFunction-0.txt' }] : [];
  }
  if (command.endsWith('HOOK')) {
    if (args[0]?.text !== '1' || args.length < 4) return [];
    const label = HOOK_LABELS[command as keyof typeof HOOK_LABELS];
    return [{ kind: 'hook', command, commandSpan, idSpan: args[0], id: label, label, targetFileName: 'QFunction-0.txt' }];
  }
  const rule = timerRule(invocation, engine);
  const idSpan = args[0];
  const id = rule && idSpan && staticId(idSpan.text, 0, rule.max);
  return rule && id ? [{ kind: 'timer', command, commandSpan, idSpan, id, label: rule.prefix + id, targetFileName: rule.target }] : [];
}

export function findScriptCommandCallbackAt(
  lineText: string,
  character: number,
  engine: EngineId
): (ScriptCommandCallbackReference & { additionalLabels?: string[] }) | undefined {
  const [first, ...others] = findScriptCommandCallbackReferences(lineText, engine).filter(reference => (
    isCharacterInSpan(character, reference.commandSpan)
    || isCharacterInSpan(character, reference.idSpan)
  ));
  return others.length ? { ...first, additionalLabels: others.map(ref => ref.label) } : first;
}

export function findScriptLabelDefinitions(lines: string[]): ScriptLabelDefinition[] {
  const definitions: ScriptLabelDefinition[] = [];
  for (let line = 0; line < lines.length; line++) {
    if (isScriptCommentLine(lines[line])) continue;
    const match = /^\s*\[@([^\]]+)\]/.exec(lines[line]);
    if (!match) continue;
    const markerStart = match[0].indexOf('[@');
    definitions.push({
      name: match[1],
      key: normalizeScriptLabelKey(match[1]),
      line,
      start: markerStart,
      end: markerStart + match[0].trimStart().length,
    });
  }
  return definitions;
}

export function isSectionedScriptDataDocument(lines: string[]): boolean {
  let hasSection = false;
  let hasAssignment = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || isScriptCommentLine(line)) continue;
    if (/^#(?:IF|IFCOUNT|OR|ACT|ELSEACT|SAY|ELSESAY|CALL|INCLUDE)\b/i.test(line)
      || /^\[@[^\]]+\]/.test(line)
      || /\bGOTO\s+@/i.test(line)) {
      return false;
    }
    if (/^\[(?![@~])[^\]]+\]$/.test(line)) hasSection = true;
    if (/^[^=[\]]+\s*=/.test(line)) hasAssignment = true;
  }
  return hasSection && hasAssignment;
}

export function isEngineNativeScriptLabelReference(
  reference: ScriptLabelReference
): boolean {
  if (reference.kind !== 'ui') return false;
  const key = normalizeScriptLabelKey(reference.name).replace(/^@+/, '');
  if (OFFICIAL_SYSTEM_UI_LABELS.has(key)) {
    return true;
  }
  return key === 'REQUESTCASTLEWARNOW'
    || key === 'REPAIRDOORNOW'
    || /^REPAIRWALLNOW[1-3]$/.test(key)
    || /^HIREGUARDNOW[1-4]$/.test(key)
    || /^HIREARCHERNOW(?:[1-9]|1[0-2])$/.test(key);
}

export function findScriptLabelReferences(
  lineText: string,
  engine: EngineId = 'GOM',
  allowCommandLabels = true
): ScriptLabelReference[] {
  if (isScriptCommentLine(lineText)) return [];
  lineText = scriptCodeBeforeComment(lineText);

  const references: ScriptLabelReference[] = [];
  const uiMarker = engine === '996PC' ? /\/@|\|(?:db)?link\s*=\s*@/gi : /\/@/g;
  let match: RegExpExecArray | null;
  while ((match = uiMarker.exec(lineText)) !== null) {
    if (match[0].startsWith('|') && !/<[a-z][a-z0-9]*\|(?:<\$[^>]*>|[^<>])*$/i.test(lineText.slice(0, match.index + 1))) continue;
    const markerStart = match[0].startsWith('|') ? match.index + match[0].length - 1 : match.index;
    const reference = createReference(lineText, 'ui', markerStart, match.index + match[0].length);
    if (reference && engine === 'GOM' && /^(?:ESP_)?NPCOPTIONS_.+/i.test(reference.name)) {
      reference.qFunction = 'required';
    }
    if (reference && engine === '996PC') {
      const end = reference.rawName.search(/[#|]/);
      if (end >= 0) {
        reference.rawName = reference.rawName.slice(0, end);
        reference.name = normalizeReferenceName(reference.rawName, 'ui');
        reference.end = reference.nameStart + end;
      }
    }
    if (reference?.name) references.push(reference);
  }

  const gotoMarker = /\bGOTO[\t ]+@/gi;
  while ((match = gotoMarker.exec(lineText)) !== null) {
    const reference = createReference(lineText, 'goto', match.index, match.index + match[0].length);
    if (reference) references.push(reference);
  }

  if (allowCommandLabels) {
    const directive = /^\s*#([A-Za-z]+)/.exec(lineText)?.[1].toUpperCase();
    if (!directive || directive === 'ACT' || directive === 'ELSEACT') {
      for (const invocation of findScriptCommandInvocations(lineText, typedName => (
        LABEL_CALLBACK_COMMANDS.find(rule => rule.name === typedName.toUpperCase()
          && rule.engines.includes(engine))
      ))) {
        if (invocation.form !== 'line') continue;
        const { name, argument } = invocation.command;
        const args = invocation.arguments;
        let indices = [argument];
        if (name === 'MESSAGEBOX') {
          if (!args[1]?.text.startsWith('@')) continue;
          indices = [1, 2];
        }
        if (name === 'SHOWPROGRESSBARDLG') indices = [1, 4];
        if (name === 'HTTPPOSTEX') {
          // The plain-text body may contain unquoted spaces. Count from the format and response tail.
          if (args.length < 5 || !/^(?:form|json|text)$/i.test(args[args.length - 3].text)) continue;
          indices = [args.length - 2];
        }
        for (const index of indices) {
          const span = args[index];
          if (!span) continue;
          const http = name === 'HTTPPOSTEX' || name === 'HTTPGETEX';
          const qf = http && /^QF:@/i.test(span.text);
          const input = name === 'OPENINPUTBOX';
          if (input && !/^@@INPUTSTRING\d{1,3}$/i.test(span.text)) continue;
          const offset = qf ? 3 : input ? 1 : 0;
          const label = normalizeStaticDirectCallbackLabel(span.text.slice(offset));
          if (!label) continue;
          references.push({ kind: 'goto', command: name,
            qFunction: qf ? 'required' : invocation.command.qFunction,
            name: label, rawName: span.text.slice(offset + 1), markerStart: span.start,
            nameStart: span.start + offset + 1, end: span.end });
        }
      }
    }
  }

  return references.sort((left, right) => left.markerStart - right.markerStart);
}

export function findScriptLabelReferencesInText(text: string, engine: EngineId = 'GOM'): ScriptLabelReference[] {
  const references: ScriptLabelReference[] = [];
  let lineStart = 0;
  let allowCommandLabels = true;

  while (lineStart <= text.length) {
    let lineEnd = lineStart;
    while (lineEnd < text.length && text[lineEnd] !== '\r' && text[lineEnd] !== '\n') lineEnd++;
    const lineText = text.slice(lineStart, lineEnd);
    allowCommandLabels = commandLabelsAllowedInBlock(lineText, allowCommandLabels, engine);
    for (const reference of findScriptLabelReferences(lineText, engine, allowCommandLabels)) {
      references.push({
        ...reference,
        markerStart: reference.markerStart + lineStart,
        nameStart: reference.nameStart + lineStart,
        end: reference.end + lineStart,
      });
    }
    if (lineEnd >= text.length) break;
    lineStart = lineEnd + (text[lineEnd] === '\r' && text[lineEnd + 1] === '\n' ? 2 : 1);
  }

  return references;
}

export function findUndefinedScriptLabelReferences(
  lines: string[],
  definedLabelKeys: ReadonlySet<string>,
  options: ScriptLabelResolutionOptions = {}
): LocatedScriptLabelReference[] {
  if (options.skipSectionedDataDocuments && isSectionedScriptDataDocument(lines)) {
    return [];
  }
  const unresolved: LocatedScriptLabelReference[] = [];
  let allowCommandLabels = true;
  for (let line = 0; line < lines.length; line++) {
    allowCommandLabels = commandLabelsAllowedInBlock(lines[line], allowCommandLabels, options.engine);
    for (const reference of findScriptLabelReferences(lines[line], options.engine, allowCommandLabels)) {
      const key = normalizeScriptLabelKey(reference.name);
      if (reference.qFunction !== 'required' && (key === 'EXIT' || key === 'MAIN')) continue;
      if (reference.name.includes('<') || /^\d+$/.test(reference.name)) continue;
      if (reference.qFunction !== 'required' && (
        definedLabelKeys.has(key)
        || options.additionalDefinedLabelKeys?.has(key)
        || (options.isAdditionalDefinedLabel && options.isAdditionalDefinedLabel(key))
      )) continue;
      if (reference.qFunction && options.isQFunctionLabelDefined?.(key)) continue;
      if (isEngineNativeScriptLabelReference(reference)) continue;
      unresolved.push({ ...reference, line });
    }
  }
  return unresolved;
}

export function commandLabelsAllowedInBlock(lineText: string, previous: boolean, engine: EngineId = 'GOM'): boolean {
  if (/^\s*\[@/.test(lineText)) return true;
  const directive = /^\s*#(ACT|ELSEACT|SAY|ELSESAY|IF|IFCOUNT|OR|AND)\b/i.exec(lineText)?.[1].toUpperCase();
  if (directive === 'IFCOUNT' && engine !== 'GOM') return previous;
  return directive ? directive === 'ACT' || directive === 'ELSEACT' : previous;
}

export function findAtLabelTokenAt(lineText: string, character: number): string | undefined {
  if (isScriptCommentLine(lineText)) return undefined;
  const marker = /@/g;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(lineText)) !== null) {
    const nameStart = match.index + 1;
    const name = readUntilTerminator(lineText, nameStart, isGenericAtLabelTerminator);
    if (!name) continue;
    const end = nameStart + name.length;
    if (character >= match.index && character <= end) return name;
  }
  return undefined;
}

export function normalizeStaticDirectCallbackLabel(value: string): string | undefined {
  if (!value.startsWith('@')) return undefined;
  const label = readUntilTerminator(value, 1, isGenericAtLabelTerminator);
  if (!label || label.length !== value.length - 1) return undefined;
  return label;
}

function staticId(value: string, min: number, max: number): string | undefined {
  if (!/^\d+$/.test(value)) return undefined;
  const numeric = Number(value);
  return numeric >= min && numeric <= max ? String(numeric) : undefined;
}

export function describeNumberedScriptCallback(prefix: string, id: string, engine: EngineId): string {
  for (const rule of personalTimerRules(engine)) {
    if (rule.prefix.toUpperCase() !== prefix || !staticId(id, 0, rule.max)) continue;
    const domain = rule.target === 'QFunction-0.txt' ? 'QF ' : '';
    return `${domain}个人${rule.prefix === 'OnTimer' ? '' : '毫秒'}定时器 ${id} 到时触发`;
  }
  if (prefix === 'BUTTONCLICK' && staticId(id, 1, engine === '996PC' ? 100 : 200)) return `点击自定义按钮 ${id} 时触发`;
  return '';
}

function isCharacterInSpan(character: number, span: ScriptTextSpan): boolean {
  return character >= span.start && character < span.end;
}
