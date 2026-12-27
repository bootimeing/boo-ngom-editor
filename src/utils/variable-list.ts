import * as fs from 'fs';
import * as path from 'path';
import { dependencyStamp, VariableDependencies, variableFileStamp, variableListPathKey } from './variable-data';
import { VariableAnalysisThread } from './variable-analysis-thread';
import { ScriptTextSpan } from './command-arguments';
import { isOffsetInTextRanges } from './map-code-context';
import {
  analyzeNestedVariables, isNestedVariableBaseOffset, isOmittedVariableTarget, isStaticPersonalFlagReference,
  NestedVariableAnalysis, NestedVariableAnalysisOptions,
  NestedVariableResolutionStatus, normalizeNestedVariableReference, normalizePersonalFlagReference,
} from './nested-variable-analysis';
import { isScriptCommentLine, scriptCodeBeforeComment } from './script-labels';
import { decodeTextFile } from './text';
import { compactVariableTypeLabel, findScriptVariables, findSemanticScriptVariables, normalizeScriptVariableName, recordVariableUsage } from './variable-statistics';
import { CandidateUsage, collectCandidateUsage, createCandidateUsage, mergeCandidateUsage, personalFlagRangeForEngine } from './variable-candidates';
import { EngineId } from '../types';
import type { LanguageIndex } from './command-index';
import { collectPersonalTimers, PersonalTimerFile, PersonalTimerServer, scanPersonalTimerFile, walkTimerDefinitions } from './personal-timers';

export { variableListPathKey } from './variable-data';

const SCRIPT_DIRS = ['MapQuest_Def', 'Market_Def', 'QuestDiary', 'Robot_def', 'Npc_Def'];
const CONFIG_FILES = ['MapQuest.txt', 'MapEvent.txt', 'MapInfo.txt', 'GroupItemList.txt'];
const ENVIR_INPUTS = [...SCRIPT_DIRS, ...CONFIG_FILES];
const SCRIPT_DIR_KEYS = new Set(SCRIPT_DIRS.map(dir => dir.toLowerCase()));
export function isVariableListFile(file: string): boolean { return /\.(txt|ini)$/i.test(file); }

function inside(file: string, root: string): boolean {
  const relative = path.relative(variableListPathKey(root), variableListPathKey(file));
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

/** Stay inside selected script subtrees; never ascend and scan sibling servers/data. */
export function variableListScanRoots(workspaceRoots: readonly string[]): string[] {
  const candidates: string[] = [];
  for (const selected of workspaceRoots) {
    const root = path.resolve(selected);
    let ancestor = root;
    while (path.basename(ancestor).toLowerCase() !== 'envir' && path.dirname(ancestor) !== ancestor) ancestor = path.dirname(ancestor);
    if (path.basename(ancestor).toLowerCase() === 'envir') {
      const relative = path.relative(ancestor, root);
      if (!relative) candidates.push(...ENVIR_INPUTS.map(dir => path.join(root, dir)));
      else if (SCRIPT_DIR_KEYS.has(relative.split(path.sep)[0].toLowerCase())) candidates.push(root);
    } else if (SCRIPT_DIR_KEYS.has(path.basename(root).toLowerCase())) {
      candidates.push(root);
    } else {
      for (const base of [path.join(root, 'Mir200', 'Envir'), path.join(root, 'Envir')]) {
        candidates.push(...ENVIR_INPUTS.map(dir => path.join(base, dir)));
      }
    }
  }
  const unique = [...new Map(candidates.map(root => [variableListPathKey(root), root])).values()];
  return unique.filter(root => !unique.some(other => other !== root && inside(root, other)));
}

export type VariableReferenceKind = 'direct' | 'inferred' | 'possible' | 'unknown';
export interface VariableReferenceSource {
  kind: VariableReferenceKind;
  expression: string;
  status?: NestedVariableResolutionStatus;
  /** Source spans identify one expression even when it expands to several possible slots. */
  start?: number;
  end?: number;
  reasons?: string[];
  trace?: { line: number; description: string }[];
}
export interface VariableListSourceCounts {
  directCount?: number;
  inferredCount?: number;
  possibleCount?: number;
  unknownCount?: number;
}
export interface VariableListOccurrence { file: string; line: number; source?: VariableReferenceSource }
export interface VariableListUsage extends VariableListSourceCounts { type: string; count: number; files: Set<string> }
export interface VariableListSnapshot {
  timers: PersonalTimerServer[];
  usages: Map<string, VariableListUsage>;
  occurrences: Map<string, VariableListOccurrence[]>;
  errors: string[];
  candidates: CandidateUsage;
  scannedFiles: number;
}
export interface VariableListDocument { filePath: string; text: string }

function magicCastEnabled(text: string): boolean {
  let setup = false;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const section = /^\s*\[([^\]]+)\]/.exec(line);
    if (section) setup = section[1].trim().toLowerCase() === 'setup';
    if (setup && /^\s*MagicCastResult\s*=\s*1\s*(?:;.*|\/\/.*)?$/i.test(line)) return true;
  }
  return false;
}

/** QF and QD callbacks share the same mount boundaries as timers. Never scan unrelated QD sections. */
async function recordMagicRegisters(files: PersonalTimerFile[], roots: readonly string[], documents: readonly VariableListDocument[],
  allow: VariableListOptions['allowFile'], errors: string[], record: (name: string, file: string, line: number, source: VariableReferenceSource) => void) {
  const index = new Map(files.map(file => [variableListPathKey(file.file), file]));
  for (const envir of new Set(files.map(file => file.envir))) {
    const entries = new Map<string, { file: string; line: number; label: string }>();
    walkTimerDefinitions(envir, 'QFunction-0.txt', file => index.get(variableListPathKey(file)), () => {}, undefined,
      (script, start, end) => {
        for (const [label, blocks] of script.blocks) if (/^MAGSELFFUNC\d+$/.test(label)) {
          for (const block of blocks) if (block.start >= start && block.start < end) {
            entries.set(script.file + ':' + block.start, { file: script.file, line: block.start, label });
          }
        }
      });
    if (!entries.size) continue;
    const setup = path.join(path.dirname(envir), '!Setup.txt');
    let enabled = false;
    if (roots.some(root => inside(setup, root)) && (!allow || allow(setup))) {
      try {
        const draft = documents.find(doc => variableListPathKey(doc.filePath) === variableListPathKey(setup));
        if (draft) enabled = magicCastEnabled(draft.text);
        else {
          const stat = await fs.promises.lstat(setup);
          if (stat.isFile() && stat.size <= 4 * 1024 * 1024) enabled = magicCastEnabled(decodeTextFile(await fs.promises.readFile(setup)).text);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(setup + ' 读取技能状态设置失败');
      }
    }
    for (const { file, line, label } of entries.values()) for (const name of enabled ? ['N998', 'N999', 'N0'] : ['N998', 'N999']) {
      record(name, file, line, { kind: 'inferred', expression: '[@' + label + ']',
        reasons: [name === 'N0' ? 'MagicCastResult=1 时引擎写入人物施法结果' : '引擎写入本次人物施法坐标'] });
    }
  }
}
export interface VariableListOptions {
  allowFile?: (file: string) => boolean;
  engine?: () => EngineId;
  nestedOptions?: (file: string) => NestedVariableAnalysisOptions;
  systemField?: (upperName: string, subscript?: string) => boolean;
  standaloneScripts?: boolean;
  /** Only filter output names. The solver still reads all intermediate values. */
  omitNamedTargets?: boolean;
  /** Saved sidebar only. Custom resolvers and restricted scans stay in their own context. */
  background?: boolean;
  log?: (message: string) => void;
  mapInfoPath?: (file: string) => string | undefined;
  mapRanges?: (text: string, file: string) => readonly ScriptTextSpan[];
}

/** Match the read syntax registered for this engine, including its object qualifier. */
export function isCatalogSystemField(index: LanguageIndex, upperName: string, subscript?: string): boolean {
  const bare = '<$' + upperName + '>';
  if (subscript !== undefined && index.constantByName.get(upperName + '[' + subscript + ']')?.full.toUpperCase()
      === '<$' + upperName + '[' + subscript + ']>') return true;
  const entries = [index.variableByName.get(upperName), index.constantByName.get(upperName)];
  return entries.some(entry => {
    if (!entry) return false;
    return [entry.full, ...(entry.aliases ?? [])].some(form => {
      const full = form?.toUpperCase();
      if (!full) return false;
      if (subscript === undefined) return full === bare;
      const registered = /^<\$([A-Z_][A-Z_0-9.]*)\[([^\[\]<>]+)\]>$/.exec(full);
      return registered?.[1] === upperName && (!/^\d+$/.test(registered[2]) || registered[2] === subscript);
    });
  });
}
export interface FileVariable { name: string; type: string; line: number; source?: VariableReferenceSource }
interface FileAnalysis {
  variables: FileVariable[];
  external: boolean;
  candidates: CandidateUsage;
  dependencies?: VariableDependencies;
}
interface CachedFile extends FileAnalysis {
  stamp: string;
  text?: string;
  mapStamp?: string;
  mapFile?: string;
  timers?: PersonalTimerFile;
}

/** Counts source references, not executions. One possible slot receives one count per source expression. */
export function recordVariableListUsage<T extends VariableListSourceCounts & { count: number; files: Set<string> }>(
  usages: Map<string, T>, name: string, file: string, create: (normalizedName: string) => T,
  source?: VariableReferenceSource,
): { name: string; usage: T } {
  const result = recordVariableUsage(usages, name, file, create);
  const kind = source?.kind || 'direct';
  const field = kind === 'direct' ? 'directCount' : kind === 'inferred' ? 'inferredCount' : kind === 'possible' ? 'possibleCount' : 'unknownCount';
  result.usage[field] = (result.usage[field] || 0) + 1;
  return result;
}

export function variableReferenceKindLabel(kind: VariableReferenceKind): string {
  return { direct: '直接引用', inferred: '确定推导', possible: '可能引用', unknown: '未解动态' }[kind];
}

export function variableListSourceSummary(info: VariableListSourceCounts): string {
  return ([['direct', info.directCount], ['inferred', info.inferredCount], ['possible', info.possibleCount], ['unknown', info.unknownCount]] as const)
    .filter(([, count]) => !!count)
    .map(([kind, count]) => `${variableReferenceKindLabel(kind)} ${count}处`).join(' · ');
}

/** Recognize only fields that the engine consumes as references in these tables. */
function analyzeVariableConfig(text: string, filename: string, engine: EngineId, omitNamedTargets?: boolean): FileAnalysis {
  const variables: FileVariable[] = [];
  const candidates = createCandidateUsage(engine);
  const result = { variables, candidates, external: false };
  const range = personalFlagRangeForEngine(engine);
  let line = 0;
  for (const row of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    const content = row[0].replace(/[\r\n]+$/, '').replace(/(?:^|\s)(?:;|\/\/).*$/, '');
    const add = (name: string, column: number, token: string, type: string) => {
      if (omitNamedTargets && isOmittedVariableTarget(name)) return;
      const start = row.index! + column;
      variables.push({ name, line, type, source: { kind: 'direct', expression: token, start, end: start + token.length } });
    };
    const flag = (match: RegExpMatchArray, column: number) => {
      const id = Number(match[1]);
      if (!Number.isSafeInteger(id) || id < range.min || id > range.max) return;
      candidates.personalFlags.add(id);
      add('[' + id + ']', column, match[0], '个人标识 [' + range.min + '-' + range.max + ']');
    };
    const fields = [...content.matchAll(/\S+/g)];
    if (filename === 'mapquest.txt' && fields.length >= 6) {
      const match = /^\[(\d+)\]$/.exec(fields[1][0]);
      if (match) flag(match, fields[1].index!);
    } else if (filename === 'mapevent.txt' && fields.length >= 8) {
      const match = /^(\d+):[01]$/.exec(fields[4][0]);
      if (match && (engine === 'GOM' || Number(match[1]) <= 800)) flag(match, fields[4].index!);
    } else if (filename === 'mapinfo.txt') {
      const header = /^\s*\[[^\]]+\]/.exec(content);
      if (header) for (const match of content.slice(header[0].length).matchAll(/\bNEEDSET_(?:ON|OFF)\((\d+)\)/gi)) {
        flag(match, header[0].length + match.index!);
      }
    } else if (filename === 'groupitemlist.txt' && engine === 'GOM') {
      const prefix = /^(?:[^\t]*\t){8}/.exec(content);
      if (prefix) {
        const field = content.slice(prefix[0].length).split('\t', 1)[0];
        for (const token of findScriptVariables(field, engine)) {
          const source = field.slice(token.index).match(/^[^,|\s]+/)?.[0] || '';
          if (!source || normalizeScriptVariableName(source) !== token.name) continue;
          add(token.name, prefix[0].length + token.index, source, compactVariableTypeLabel(token.name));
          const slot = /^([UTAG])(\d+)$/.exec(token.name);
          if (slot) candidates.variables[slot[1] as keyof CandidateUsage['variables']].add(Number(slot[2]));
        }
      }
    }
    line++;
  }
  return result;
}

function isVariableConfig(file: string): boolean {
  return path.basename(path.dirname(file)).toLowerCase() === 'envir' &&
    CONFIG_FILES.some(f => f.toLowerCase() === path.basename(file).toLowerCase());
}

function variableScriptText(text: string, file: string): string {
  if (/\.ini$/i.test(file) && !/^\s*(?:\[@|#(?:IF|SAY|ACT)\b)/im.test(text) && /^\s*(?:\[[^@\]\r\n]+\]|[^\s;#=[\]]+\s*=)/m.test(text)) {
    // INI values can contain script templates. Preserve explicit reads and mask data with spaces to retain offsets.
    text = text.replace(/[^\r\n]+/g, row => {
      if (isScriptCommentLine(row)) return ' '.repeat(row.length);
      let masked = '';
      let last = 0;
      for (const match of row.matchAll(/<\$(?:[^<>]|<\$[^<>]*>)*>/g)) {
        masked += ' '.repeat(match.index! - last) + match[0];
        last = match.index! + match[0].length;
      }
      return masked + ' '.repeat(row.length - last);
    });
  }
  return text;
}

export function analyzeVariableListFile(text: string, file: string, options: VariableListOptions): FileAnalysis {
  const engine = options.engine?.() || 'GOM';
  if (isVariableConfig(file)) return analyzeVariableConfig(text, path.basename(file).toLowerCase(), engine, options.omitNamedTargets);
  text = variableScriptText(text, file);
  let external = false;
  const nestedOptions = options.nestedOptions?.(file) || {};
  const flagRange = personalFlagRangeForEngine(engine);
  const nested = analyzeNestedVariables(text, {
    ...nestedOptions,
    omitNamedTargets: options.omitNamedTargets,
    engine,
    personalFlagRange: flagRange,
    resolveConfigValues: request => { external = true; return nestedOptions.resolveConfigValues?.(request); },
    resolveTableData: request => { external = true; return nestedOptions.resolveTableData?.(request); },
    resolveListData: request => { external = true; return nestedOptions.resolveListData?.(request); },
  });
  return collectVariableReferences(text, file, options, engine, nested, external);
}

function collectVariableReferences(text: string, file: string, options: VariableListOptions, engine: EngineId,
  nested: NestedVariableAnalysis, external: boolean): FileAnalysis {
  const flagRange = personalFlagRangeForEngine(engine);
  const variables: FileVariable[] = [];
  const add = (name: string, line: number, type = compactVariableTypeLabel(name), source?: VariableReferenceSource) => {
    if (options.omitNamedTargets && isOmittedVariableTarget(name)) return;
    variables.push({ name: normalizeScriptVariableName(name), type, line, source });
  };
  for (const reference of nested.references) {
    const kind: VariableReferenceKind = reference.status === 'resolved' && reference.variables.length === 1 ? 'inferred' : 'possible';
    const reasons = [...(reference.reasons || [])];
    if (reference.variables.length > 1) reasons.push(`同一表达式有${reference.variables.length}个可能编号；不是执行次数`);
    if (reference.status !== 'resolved' && !reasons.length) reasons.push('动态编号未完全确定，已知编号仅为可能引用');
    const source: VariableReferenceSource = { kind, expression: reference.raw, status: reference.status,
      start: reference.start, end: reference.end, reasons, trace: reference.trace };
    for (const name of reference.variables) add(name, reference.line, undefined, source);
    if (reference.status !== 'resolved') add(normalizeNestedVariableReference(reference), reference.line,
      reference.status === 'partial' ? '嵌套变量（部分推导）' : '嵌套变量（未解动态）',
      { ...source, kind: 'unknown', reasons: reasons.length ? reasons : ['无法静态确定动态编号'] });
  }
  for (const reference of nested.personalFlags) {
    const staticReference = isStaticPersonalFlagReference(reference);
    const kind: VariableReferenceKind = staticReference && reference.status === 'resolved' ? 'direct'
      : reference.status === 'resolved' && reference.flags.length === 1 ? 'inferred' : 'possible';
    const reasons = [...(reference.reasons || [])];
    if (!staticReference && reference.flags.length > 1) reasons.push(`同一表达式有${reference.flags.length}个可能标志；不是执行次数`);
    if (reference.status !== 'resolved' && !reasons.length) reasons.push('标志编号未完全确定，或超出当前引擎范围');
    const source: VariableReferenceSource = { kind, expression: normalizePersonalFlagReference(reference), status: reference.status,
      start: reference.start, end: reference.end, reasons, trace: reference.trace };
    for (const flag of reference.flags) add(flag, reference.line, `个人标识 [${flagRange.min}-${flagRange.max}]`, source);
    if (reference.status !== 'resolved') add(normalizePersonalFlagReference(reference), reference.line,
      reference.status === 'partial' ? '个人标识（部分推导）' : '个人标识（未确定或越界）', { ...source, kind: 'unknown' });
  }
  const ranges = options.mapRanges?.(text, file) || [];
  let offset = 0;
  let activeBlock: string | undefined;
  const lines = text.split(/\r\n|\n|\r/);
  const knownSeries = new Map<string, Set<number>>();
  if (engine === 'GOM' && /\bQUERYMAPTARGETS\b/i.test(text)) {
    for (const variable of findScriptVariables(text, engine)) {
      const part = /^([SN]\$.+)_(0|[1-9]\d*)$/.exec(variable.name);
      if (!part || !Number.isSafeInteger(Number(part[2]))) continue;
      const suffixes = knownSeries.get(part[1]) || new Set<number>();
      suffixes.add(Number(part[2]));
      knownSeries.set(part[1], suffixes);
    }
  }
  for (let line = 0; line < lines.length; line++) {
    const content = scriptCodeBeforeComment(lines[line]);
    if (!isScriptCommentLine(content)) {
      if (/^\s*\[@[^\]]+\]/.test(content)) activeBlock = undefined;
      const directive = /^\s*#(IF|IFCOUNT|ACT|SAY|ELSEACT|ELSESAY|OR|AND)\b/i.exec(content);
      if (directive) activeBlock = directive[1].toUpperCase();
      const semantic = findSemanticScriptVariables(content, engine, activeBlock, knownSeries);
      for (const reference of semantic.references) add(reference.name, line, undefined, {
        kind: reference.possible ? 'possible' : 'direct', expression: reference.expression, start: offset + reference.index, end: offset + reference.end,
        reasons: reference.reason ? [reference.reason] : undefined,
      });
      if (options.systemField) for (const match of content.matchAll(/<\$([A-Z_][A-Z_0-9]*(?:\.[A-Z_][A-Z_0-9]*)*)(?:\[(\d+)\])?>/gi)) {
        const name = match[1].toUpperCase();
        const subscript = match[2];
        if (!/^[PDMNSIGAUTJZ]\d+$/.test(name) && options.systemField(name, subscript)) {
          const display = subscript === undefined ? name : name + '[' + subscript + ']';
          add('<$' + display + '>', line, '系统字段读取', { kind: 'direct', expression: match[0], start: offset + match.index!, end: offset + match.index! + match[0].length });
        }
      }
      for (const match of findScriptVariables(content, engine)) {
        const absolute = offset + match.index;
        if (isNestedVariableBaseOffset(absolute, nested.references) || isOffsetInTextRanges(absolute, ranges) ||
          isOffsetInTextRanges(match.index, semantic.excludedRanges)) continue;
        add(match.name, line, undefined, { kind: 'direct', expression: match.raw, start: absolute, end: absolute + match.raw.length });
      }
    }
    offset += lines[line].length;
    offset += text[offset] === '\r' && text[offset + 1] === '\n' ? 2 : 1;
  }
  return { variables: variables.sort((a, b) => a.line - b.line), external,
    candidates: collectCandidateUsage(text, { engine, nestedAnalysis: nested, excludedRanges: ranges }) };
}

/** Async disk IO + per-file analysis reuse; a cancelled scan never publishes a partial list. */
export class VariableListScanner {
  private readonly cache = new Map<string, CachedFile>();
  private thread?: VariableAnalysisThread;
  private generation = 0;
  constructor(private readonly options: VariableListOptions = {}) {}
  dependsOn(file: string): boolean {
    const key = variableListPathKey(file);
    const matches = (name: string) => name === key || name.startsWith(key + path.sep);
    for (const [name, cached] of this.cache) {
      if (matches(name) || (cached.mapFile && matches(cached.mapFile))) return true;
      if (cached.dependencies) for (const dep of cached.dependencies.keys()) if (matches(dep)) return true;
    }
    return false;
  }
  invalidate(file?: string | readonly string[]): void {
    if (!file) return this.cache.clear();
    // A save notification is stronger than timestamps on filesystems with coarse precision.
    const changed = new Set((typeof file === 'string' ? [file] : file).map(variableListPathKey));
    for (const key of changed) this.cache.delete(key);
    for (const [key, cached] of this.cache) {
      if ((cached.mapFile && changed.has(cached.mapFile)) ||
          (cached.dependencies && [...cached.dependencies.keys()].some(dep => changed.has(dep)))) this.cache.delete(key);
    }
  }
  cancel(): void {
    this.generation++;
    this.thread?.stop();
  }
  async scan(workspaceRoots: readonly string[], documents: readonly VariableListDocument[] = [],
    cancelled: () => boolean = () => false): Promise<VariableListSnapshot | undefined> {
    const generation = this.generation;
    const thread = this.options.background && !this.options.nestedOptions && !this.options.allowFile
      ? new VariableAnalysisThread(this.options.log) : undefined;
    this.thread = thread;
    try {
      return await this.scanFiles(workspaceRoots, documents, () => generation !== this.generation || cancelled(), thread);
    } finally {
      thread?.stop();
      if (this.thread === thread) this.thread = undefined;
    }
  }

  private async scanFiles(workspaceRoots: readonly string[], documents: readonly VariableListDocument[],
    cancelled: () => boolean, thread?: VariableAnalysisThread): Promise<VariableListSnapshot | undefined> {
    const roots = variableListScanRoots(workspaceRoots);
    const files = new Map<string, string>();
    const errors: string[] = [];
    const visited = new Set<string>();
    const walk = async (directory: string): Promise<void> => {
      if (cancelled() || visited.has(variableListPathKey(directory))) return;
      visited.add(variableListPathKey(directory));
      try {
        const entries = await fs.promises.readdir(directory, { withFileTypes: true });
        for (const entry of entries) {
          if (cancelled()) return;
          const file = path.join(directory, entry.name);
          if (entry.isSymbolicLink() || (entry.isDirectory() && (entry.name === '.git' || entry.name === 'node_modules'))) continue;
          if (entry.isDirectory()) await walk(file);
          else if (entry.isFile() && isVariableListFile(file)) files.set(variableListPathKey(file), file);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(`${directory}: ${String(error)}`);
      }
    };
    const standalone = new Set<string>();
    if (this.options.standaloneScripts) for (const selected of workspaceRoots) {
      if (!/(?:^|[\\/])(?:Envir|Mir200|Market_Def|Npc_Def|Robot_def|MapQuest_Def|QuestDiary)(?:[\\/]|$)/i.test(selected) &&
        !fs.existsSync(path.join(selected, 'Mir200')) && !fs.existsSync(path.join(selected, 'Envir'))) {
        standalone.add(path.resolve(selected));
        roots.push(path.resolve(selected));
      }
    }
    for (const root of roots) {
      if (this.options.allowFile && !this.options.allowFile(root)) {
        errors.push(root + ' 超出本次扫描范围');
        continue;
      }
      if (!isVariableListFile(root)) { await walk(root); continue; }
      try {
        if ((await fs.promises.lstat(root)).isFile()) files.set(variableListPathKey(root), root);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(root + ': ' + String(error));
      }
    }
    const open = new Map<string, VariableListDocument>();
    for (const document of documents) {
      if (!isVariableListFile(document.filePath) || !roots.some(root => inside(document.filePath, root))) continue;
      if (this.options.allowFile && !this.options.allowFile(document.filePath)) continue;
      const key = variableListPathKey(document.filePath);
      open.set(key, document);
      files.set(key, path.resolve(document.filePath));
    }
    const usages = new Map<string, VariableListUsage>();
    const occurrences = new Map<string, VariableListOccurrence[]>();
    const timerFiles: PersonalTimerFile[] = [];
    const engine = this.options.engine?.() || 'GOM';
    const candidates = createCandidateUsage(engine);
    // Compare the current map source per directory, even when MapInfo is outside the selected subtree.
    const maps = new Map<string, { mapFile?: string; mapStamp?: string }>();
    const stamps = new Map<string, string>();
    const stampOf = (file: string) => {
      let stamp = stamps.get(file);
      if (!stamp) stamps.set(file, stamp = dependencyStamp(file));
      return stamp;
    };
    const canReuse = (cached: CachedFile) => {
      if (cached.mapStamp === 'retry') return false;
      // A custom resolver can depend on drafts or arbitrary state without any filesystem stamp.
      if (!cached.dependencies) return !cached.external;
      for (const [file, stamp] of cached.dependencies) {
        if (stamp === 'retry' || stampOf(file) !== stamp) return false;
      }
      return true;
    };
    let scannedFiles = 0;
    let processed = 0;
    for (const [key, file] of files) {
      if (cancelled()) return undefined;
      try {
        const document = open.get(key);
        const stat = document ? undefined : await fs.promises.stat(file);
        const stamp = stat ? variableFileStamp(stat) : 'document';
        const directory = path.dirname(file);
        let map = maps.get(directory);
        if (!map) {
          const source = this.options.mapInfoPath?.(file);
          const mapFile = source && variableListPathKey(source);
          map = mapFile ? { mapFile, mapStamp: stampOf(mapFile) } : {};
          maps.set(directory, map);
        }
        let cached = this.cache.get(key);
        if (!cached || cached.stamp !== stamp || cached.text !== document?.text || cached.candidates.engine !== engine ||
            cached.mapFile !== map.mapFile || cached.mapStamp !== map.mapStamp || !canReuse(cached)) {
          const text = document?.text ?? decodeTextFile(await fs.promises.readFile(file)).text;
          if (cancelled()) return undefined;
          if ([...standalone].some(root => inside(file, root)) && !/^\s*(?:\[@|#(?:ACT|IF|SAY)\b|(?:MOV|INC|DEC|SET|CHECK)\s+)/im.test(text)) continue;
          let analysis: FileAnalysis;
          // Cover every dynamic base (including nested UTAG), flag read, and CHECK/SET/RESET form.
          if (thread && !isVariableConfig(file) && /<\$(?:STR|FLAG)\s*\(|(?:CHECK|SET|RESET)[ \t]*\[/i.test(text)) {
            const script = variableScriptText(text, file);
            const result = await thread.analyze({ file, text: script, engine, omitNamedTargets: this.options.omitNamedTargets });
            if (!result || cancelled()) return undefined;
            for (const warning of result.warnings) this.options.log?.(warning);
            const { nested, dependencies } = result;
            analysis = collectVariableReferences(script, file, this.options, engine, nested, dependencies.size > 0);
            if (dependencies.size) analysis.dependencies = dependencies;
          } else {
            analysis = analyzeVariableListFile(text, file, this.options);
          }
          cached = { stamp, text: document?.text, ...map, timers: scanPersonalTimerFile(file, text, engine), ...analysis };
          if (cancelled()) return undefined;
          this.cache.set(key, cached);
        }
        scannedFiles++;
        if (cached.timers) timerFiles.push(cached.timers);
        mergeCandidateUsage(candidates, cached.candidates);
        for (const variable of cached.variables) {
          recordVariableListUsage(usages, variable.name, file, () => ({ type: variable.type, count: 0, files: new Set() }), variable.source);
          const positions = occurrences.get(variable.name) || [];
          positions.push({ file, line: variable.line, source: variable.source });
          occurrences.set(variable.name, positions);
        }
      } catch (error) {
        this.cache.delete(key);
        errors.push(`${file}: ${String(error)}`);
      }
      if (++processed % 20 === 0) await new Promise<void>(resolve => setImmediate(resolve));
    }
    if (cancelled()) return undefined;
    if (engine === 'GOM') await recordMagicRegisters(timerFiles, workspaceRoots, documents, this.options.allowFile, errors,
      (name, file, line, source) => {
        recordVariableListUsage(usages, name, file, () => ({ type: compactVariableTypeLabel(name), count: 0, files: new Set() }), source);
        const positions = occurrences.get(name) || [];
        positions.push({ file, line, source });
        occurrences.set(name, positions);
      });
    if (cancelled()) return undefined;
    for (const key of this.cache.keys()) if (!files.has(key)) this.cache.delete(key);
    return { usages, occurrences, errors, candidates, scannedFiles, timers: collectPersonalTimers(timerFiles, engine) };
  }
}
