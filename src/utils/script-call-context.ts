import * as fs from 'fs';
import * as path from 'path';
import { findScriptCommandPathReferences, resolveScriptPathReference } from './path';
import { findScriptLabelDefinitions, normalizeStaticDirectCallbackLabel, scriptCodeBeforeComment, ScriptLabelDefinition } from './script-labels';
import { decodeTextFile } from './text';

interface HostIndexCache {
  signature: string;
  labelsByTarget: Map<string, Set<string>>;
}

const hostIndexCache = new Map<string, HostIndexCache>();

/** Resolve only literal in-server QD calls. External and dynamic paths are left for review. */
export function staticQuestDiaryCall(envir: string, code: string): { file: string; label: string } | undefined {
  const [reference] = findScriptCommandPathReferences(code);
  if (reference?.kind !== 'scriptCall' || reference.matchStart !== 0 || reference.matchEnd !== code.length
    || !reference.label || !normalizeStaticDirectCallbackLabel('@' + reference.label)) return undefined;
  const parts = reference.path.replace(/^[\\/]/, '')
    .replace(/^(?:\.\.[\\/])?QuestDiary[\\/]/i, '').split(/[\\/]/);
  if (!/\.txt$/i.test(parts[parts.length - 1])
    || parts.some(part => !part || part === '.' || part === '..' || /[<>:"|?*\x00-\x1f]/.test(part))) return undefined;
  return { file: path.join(envir, 'QuestDiary', ...parts), label: reference.label.toUpperCase() };
}

function qFunctionHeaderCallPaths(envir: string, lines: string[]): string[] {
  const files = new Map<string, string>();
  for (const line of lines) {
    const code = scriptCodeBeforeComment(line).trim();
    if (/^\[(?:@|~)|^#(?:IF|IFCOUNT|OR|AND|ACT|ELSEACT|SAY|ELSESAY)\b/i.test(code)) break;
    const call = staticQuestDiaryCall(envir, code);
    if (call) files.set(normalizeFilePath(call.file), call.file);
  }
  return [...files.values()];
}

/** A per-query index of QFunction and files explicitly mounted in its preamble. */
export function createQFunctionLabelLookup(envir: string, readScript: (file: string) => string | undefined) {
  const qFunction = path.join(envir, 'Market_Def', 'QFunction-0.txt');
  const rootLines = readScript(qFunction)?.split(/\r\n|\r|\n/) ?? [];

  function index(file: string, lines: string[]) {
    const labels = new Map<string, ScriptLabelDefinition>();
    for (const definition of findScriptLabelDefinitions(lines)) {
      if (!labels.has(definition.key)) labels.set(definition.key, definition);
    }
    return { file, labels };
  }

  const root = index(qFunction, rootLines);
  let mounts: Array<typeof root> | undefined;
  return (key: string) => {
    const definition = root.labels.get(key);
    if (definition) return [{ file: root.file, definition }];
    if (!mounts) {
      mounts = [];
      const pending = qFunctionHeaderCallPaths(envir, rootLines);
      const visited = new Set<string>();
      for (const file of pending) {
        const id = normalizeFilePath(file);
        if (visited.has(id)) continue;
        visited.add(id);
        const lines = readScript(file)?.split(/\r\n|\r|\n/) ?? [];
        mounts.push(index(file, lines));
        pending.push(...qFunctionHeaderCallPaths(envir, lines));
      }
    }
    return mounts.flatMap(({ file, labels }) => {
      const definition = labels.get(key);
      return definition ? [{ file, definition }] : [];
    });
  };
}

function normalizeFilePath(filePath: string): string {
  return path.resolve(filePath).replace(/\//g, '\\').toLowerCase();
}

function candidateHostFiles(workspaceRoot: string): string[] {
  return [
    'Mir200/Envir/Market_Def/QFunction-0.txt',
    'Envir/Market_Def/QFunction-0.txt',
    'Mir200/Envir/MapQuest_def/QManage.txt',
    'Envir/MapQuest_def/QManage.txt',
    'Mir200/Envir/Robot_def/RobotManage.txt',
    'Envir/Robot_def/RobotManage.txt',
  ].map(relativePath => path.join(workspaceRoot, ...relativePath.split('/')))
    .filter(filePath => fs.existsSync(filePath));
}

function hostSignature(hostFiles: string[]): string {
  return hostFiles.map(filePath => {
    const stat = fs.statSync(filePath);
    return `${normalizeFilePath(filePath)}:${stat.size}:${stat.mtimeMs}`;
  }).join('|');
}

function buildHostIndex(workspaceRoot: string, hostFiles: string[]): Map<string, Set<string>> {
  const labelsByTarget = new Map<string, Set<string>>();
  for (const hostFile of hostFiles) {
    const text = decodeTextFile(fs.readFileSync(hostFile)).text;
    const lines = text.split(/\r\n|\n|\r/);
    const hostLabels = new Set(findScriptLabelDefinitions(lines).map(definition => definition.key));
    for (const line of lines) {
      const callReferences = findScriptCommandPathReferences(line)
        .filter(reference => reference.kind === 'scriptCall');
      for (const reference of callReferences) {
        const resolution = resolveScriptPathReference(
          workspaceRoot,
          hostFile,
          reference.path,
          'questDiary'
        );
        if (!resolution.existingPath) continue;
        const key = normalizeFilePath(resolution.existingPath);
        const labels = labelsByTarget.get(key) || new Set<string>();
        for (const label of hostLabels) labels.add(label);
        labelsByTarget.set(key, labels);
      }
    }
  }
  return labelsByTarget;
}

export function findHostScriptLabelKeys(
  workspaceRoot: string,
  targetFile: string
): ReadonlySet<string> {
  if (!/[\\/]Envir[\\/]QuestDiary[\\/]/i.test(targetFile)) return new Set();
  const hostFiles = candidateHostFiles(workspaceRoot);
  if (hostFiles.length === 0) return new Set();
  const signature = hostSignature(hostFiles);
  const cacheKey = normalizeFilePath(workspaceRoot);
  let cached = hostIndexCache.get(cacheKey);
  if (!cached || cached.signature !== signature) {
    cached = {
      signature,
      labelsByTarget: buildHostIndex(workspaceRoot, hostFiles),
    };
    hostIndexCache.set(cacheKey, cached);
  }
  return cached.labelsByTarget.get(normalizeFilePath(targetFile)) || new Set();
}

export function clearScriptCallContextCache(): void {
  hostIndexCache.clear();
}
