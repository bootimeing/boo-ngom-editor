import * as path from 'path';
import type { EngineId } from '../types';
import { findEnvirRootForPath } from './quick-files';
import { staticQuestDiaryCall } from './script-call-context';
import {
  commandLabelsAllowedInBlock, personalTimerOperation, PersonalTimerRule, personalTimerRules, scriptCodeBeforeComment,
} from './script-labels';

export interface TimerPosition { file: string; line: number; start: number; end: number; text: string }
interface TimerEvidence extends TimerPosition {
  type: 'definition' | 'start' | 'stop';
  prefix: PersonalTimerRule['prefix'];
  id: number;
}
interface TimerNotice extends TimerPosition { reason: string }
interface TimerCall extends TimerPosition { call?: { file: string; label: string }; header: boolean }
interface TimerBlock { start: number; end: number }
export interface PersonalTimerFile {
  file: string;
  envir: string;
  blocks: Map<string, TimerBlock[]>;
  calls: TimerCall[];
  definitions: TimerEvidence[];
  operations: TimerEvidence[];
  notices: TimerNotice[];
}
export interface PersonalTimerSlot {
  label: string;
  definition: TimerPosition[];
  start: TimerPosition[];
  stop: TimerPosition[];
}
export interface PersonalTimerGroup extends PersonalTimerRule {
  title: string;
  slots: PersonalTimerSlot[];
  used: number;
}
export interface PersonalTimerServer {
  engine: EngineId;
  envir: string;
  groups: PersonalTimerGroup[];
  notices: TimerNotice[];
}

const key = (file: string) => path.resolve(file).toLowerCase();
const hostFile = (envir: string, target: PersonalTimerRule['target']) =>
  path.join(envir, target === 'QManage.txt' ? 'MapQuest_Def' : 'Market_Def', target);

/** Keep only source spans, entry bounds and static calls in the variable-list cache. */
export function scanPersonalTimerFile(file: string, text: string, engine: EngineId): PersonalTimerFile | undefined {
  const envir = findEnvirRootForPath(file);
  if (!envir || !/\.txt$/i.test(file)) return undefined;
  const relative = path.relative(envir, file);
  if (!/^(?:MapQuest_Def|Market_Def|Npc_Def|Robot_Def|QuestDiary)[\\/]/i.test(relative)
    || /(?:^|[\\/])(?:备份|backup|bak|副本)(?:[ _-]*\d+)?(?:[\\/.]|$)|(?:备份|副本|\.bak|\.backup)\.txt$/i.test(relative)) return undefined;
  const root = /^(?:MapQuest_Def[\\/]QManage|Market_Def[\\/]QFunction-0)\.txt$/i.test(relative);
  const mayDefine = root || /^QuestDiary[\\/]/i.test(relative);
  if (!mayDefine && !/SET(?:ON|OFF)TIMER/i.test(text)) return undefined;
  const result: PersonalTimerFile = { file, envir, blocks: new Map(), calls: [], definitions: [], operations: [], notices: [] };
  const rules = personalTimerRules(engine);
  let action = true, header = true;
  const lines = text.split(/\r\n|\r|\n/);
  // An entry may enclose several [@callbacks] in one {...} block. A sibling entry is independent.
  const enclosing: Array<TimerBlock | undefined> = [];
  let current: TimerBlock | undefined;
  for (let line = 0; line < lines.length; line++) {
    const raw = scriptCodeBeforeComment(lines[line]);
    const code = raw.trim();
    if (!code) continue;
    action = commandLabelsAllowedInBlock(code, action, engine);
    if (/^\[(?:@|~)|^#(?:IF|IFCOUNT|OR|AND|ACT|ELSEACT|SAY|ELSESAY)\b/i.test(code)) header = false;
    if (mayDefine) {
      if (code === '{') { enclosing.push(current); current = undefined; continue; }
      if (code === '}') {
        if (current) current.end = line;
        const outer = enclosing.pop();
        if (outer) outer.end = line;
        current = undefined;
        continue;
      }
      const label = /^\[@([^\]]+)\]\s*(\{)?/.exec(code);
      if (label) {
        if (current) current.end = line;
        current = { start: line, end: lines.length };
        const name = label[1].toUpperCase();
        const blocks = result.blocks.get(name) || [];
        blocks.push(current);
        result.blocks.set(name, blocks);
        if (label[2]) { enclosing.push(current); current = undefined; }
        const numbered = /^((?:_@)?ONTIMER(?:EX|MS)?)(\d+)$/.exec(name);
        const rule = numbered && rules.find(r => r.prefix.toUpperCase() === numbered[1]);
        if (numbered && rule) {
          const start = raw.indexOf('[@');
          result.definitions.push({ file, line, start, end: start + name.length + 3,
            text: code.split(']')[0] + ']', type: 'definition', prefix: rule.prefix, id: Number(numbered[2]) });
        }
        continue;
      }
      if (action && /^#CALL(?:EX)?\b/i.test(code)) {
        const start = raw.indexOf('#');
        result.calls.push({ file, line, start, end: start + code.length, text: code, header, call: staticQuestDiaryCall(envir, code) });
        continue;
      }
    }
    if (!action || !/SET(?:ON|OFF)TIMER/i.test(code)) continue;
    const operation = personalTimerOperation(raw, engine);
    if (!operation) continue;
    const { idSpan, command, rule, id } = operation;
    const position = { file, line, start: idSpan.start, end: idSpan.end, text: code };
    if (!rule || id === undefined) {
      result.notices.push({ ...position, reason: !rule ? '回调目标未确定' : '编号动态或越界' });
    } else {
      result.operations.push({ ...position, type: command.startsWith('SETON') ? 'start' : 'stop', prefix: rule.prefix, id: Number(id) });
    }
  }
  return result;
}

/** Walk mounted entries only. Different QD entries of the same file can belong to different hosts. */
export function walkTimerDefinitions(
  envir: string, target: PersonalTimerRule['target'], read: (file: string) => PersonalTimerFile | undefined,
  onDefinition: (item: TimerEvidence) => void, onNotice?: (notice: TimerNotice) => void,
  onMounted?: (script: PersonalTimerFile, start: number, end: number) => void,
): void {
  const host = read(hostFile(envir, target));
  if (!host) return;
  onMounted?.(host, 0, Infinity);
  const pending: TimerCall[] = [...host.calls];
  const visited = new Set<string>();
  const recorded = new Set<string>();
  for (const def of host.definitions) onDefinition(def);
  for (const item of pending) {
    if (!item.call) { onNotice?.({ ...item, reason: '调用路径或入口未确定' }); continue; }
    const { file, label } = item.call;
    const script = read(file);
    const blocks = script?.blocks.get(label);
    if (!script || !blocks || blocks.length !== 1) {
      onNotice?.({ ...item, reason: !script ? '未读取到调用文件' : blocks ? '入口重名' : '未找到调用入口' });
      continue;
    }
    const entry = key(file) + ':' + label;
    if (visited.has(entry)) continue;
    visited.add(entry);
    const { start, end } = blocks[0];
    onMounted?.(script, start, end);
    for (const def of script.definitions) {
      const id = key(file) + ':' + def.line;
      if (def.line < start || def.line >= end || recorded.has(id)) continue;
      recorded.add(id);
      onDefinition(def);
    }
    for (const next of script.calls) if (next.header || next.line >= start && next.line < end) pending.push(next);
  }
}

export function collectPersonalTimers(files: PersonalTimerFile[], engine: EngineId): PersonalTimerServer[] {
  const servers = new Map<string, Map<string, PersonalTimerFile>>();
  for (const file of files) {
    const root = key(file.envir);
    const index = servers.get(root) || new Map<string, PersonalTimerFile>();
    index.set(key(file.file), file);
    servers.set(root, index);
  }
  const results: PersonalTimerServer[] = [];
  for (const index of servers.values()) {
    const scripts = [...index.values()];
    const envir = scripts[0].envir;
    const rules = personalTimerRules(engine);
    const notices = new Map<string, TimerNotice>();
    const notice = (item: TimerNotice) => notices.set(item.file + ':' + item.line, item);
    const slots = new Map<string, PersonalTimerSlot>();
    const add = (item: TimerEvidence) => {
      const label = item.prefix + item.id;
      const slot = slots.get(label) || { label, definition: [], start: [], stop: [] };
      slot[item.type].push(item);
      slots.set(label, slot);
    };
    for (const script of scripts) {
      script.operations.forEach(add);
      script.notices.forEach(notice);
    }
    for (const target of new Set(rules.map(rule => rule.target))) {
      walkTimerDefinitions(envir, target, file => index.get(key(file)), def => {
        const rule = rules.find(r => r.prefix === def.prefix);
        if (rule?.target !== target) return;
        if (def.id > rule.max) notice({ ...def, reason: '定义编号越界' });
        else add(def);
      }, notice);
    }
    const groups = rules.map(rule => {
      const entries: PersonalTimerSlot[] = [];
      for (let id = 0; id <= rule.max; id++) {
        const slot = slots.get(rule.prefix + id);
        if (slot) entries.push(slot);
      }
      const title = (rule.target === 'QManage.txt' ? 'QM' : 'QF') + (rule.prefix === 'OnTimer' ? ' 秒级' : ' 毫秒级');
      return { ...rule, title, slots: entries, used: entries.filter(s => s.definition.length > 0).length };
    });
    if (slots.size || notices.size || rules.some(rule => index.has(key(hostFile(envir, rule.target))))) {
      results.push({ engine, envir, groups, notices: [...notices.values()] });
    }
  }
  return results;
}
