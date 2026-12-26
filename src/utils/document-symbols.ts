import type { EngineId, TriggerEntry } from '../types';
import { describeNumberedScriptCallback } from './script-labels';

export function describeScriptSectionLabel(
  name: string, triggers: ReadonlyMap<string, TriggerEntry> | undefined, engine: EngineId
): string {
  const key = name.toUpperCase();
  const exact = triggers?.get(key);
  if (exact) return exact.description?.trim() ?? '';
  if (key === 'MAIN') return 'NPC 主入口';
  const numbered = /^(.*?)(\d+)$/.exec(key);
  if (!numbered) return '';
  const [, prefix, id] = numbered;
  for (const suffix of ['XX', 'X']) {
    const template = triggers?.get(prefix + suffix);
    // Preserve literal Ex/EX in help labels such as PickUpItemEx and MagTagFuncExX.
    if (template?.source && template.label.endsWith(suffix + ']') && !template.label.endsWith('EX]')) {
      return template.description?.trim() ?? '';
    }
  }
  return describeNumberedScriptCallback(prefix, id, engine);
}

export interface ScriptSectionSymbol {
  name: string;
  detail: string;
  kind: 'function' | 'branch';
  rangeStart: number;
  rangeEnd: number;
  selectionStart: number;
  selectionEnd: number;
}

export function findScriptSectionSymbols(text: string, describeLabel?: (label: string) => string): ScriptSectionSymbol[] {
  const labels: ScriptSectionSymbol[] = [];
  const linePattern = /[^\r\n]*(?:\r\n|\r|\n|$)/g;
  let lineMatch: RegExpExecArray | null;
  let previousLineEnd = 0;
  while ((lineMatch = linePattern.exec(text)) !== null) {
    if (!lineMatch[0]) break;
    const line = lineMatch[0].replace(/[\r\n]+$/, '');
    const header = /^(\s*)\[([@~][^\]]+)\]/.exec(line);
    if (header) {
      const previous = labels[labels.length - 1];
      if (previous) previous.rangeEnd = previousLineEnd;
      const name = header[2];
      const comment = /^\s*(?:;|\/\/)(.*)$/.exec(line.slice(header[0].length));
      labels.push({
        name,
        detail: comment?.[1].trim() || (name.startsWith('@') ? describeLabel?.(name.slice(1)) : '') || '',
        kind: name.startsWith('@') ? 'function' : 'branch',
        rangeStart: lineMatch.index,
        rangeEnd: text.length,
        selectionStart: lineMatch.index + header[1].length,
        selectionEnd: lineMatch.index + header[0].length,
      });
    }
    previousLineEnd = lineMatch.index + line.length;
  }

  return labels;
}
