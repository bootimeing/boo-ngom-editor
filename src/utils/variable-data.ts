import * as fs from 'fs';
import * as path from 'path';
import { isScriptCommentLine } from './script-labels';
import { decodeTextFile } from './text';
import {
  NestedVariableAnalysisOptions,
  NestedConfigValueRequest,
  NestedConfigValueResult,
  NestedListDataRequest,
  NestedListDataResult,
  NestedTableDataRequest,
  NestedTableDataResult,
} from './nested-variable-analysis';
import { MAX_STATISTICS_TABLE_BYTES, readStatisticsTableData } from './statistics-table-data';

export const variableListPathKey = (file: string): string => {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

export function findAncestorDirectory(filePath: string, directoryName: string): string | undefined {
  let current = path.dirname(filePath);
  while (true) {
    if (path.basename(current).toUpperCase() === directoryName.toUpperCase()) return current;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

export function statisticsFileInput(file: string, drafts?: ReadonlyMap<string, string>) {
  const draft = drafts?.get(variableListPathKey(file));
  if (draft !== undefined) return {
    stamp: 'draft:' + draft, size: Buffer.byteLength(draft, 'utf8'),
    text: () => draft, bytes: () => Buffer.from(draft, 'utf8'),
  };
  const stat = fs.statSync(file);
  return {
    stamp: variableFileStamp(stat), size: stat.size,
    text: () => decodeTextFile(fs.readFileSync(file)).text, bytes: () => fs.readFileSync(file),
  };
}

/** Track the chosen file and every missing higher-priority candidate, including failed lookups. */
export type VariableDependencies = Map<string, string>;
export function variableFileStamp(stat: fs.Stats): string {
  return [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join(':');
}

export function dependencyStamp(file: string): string {
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    return stat?.isFile() ? variableFileStamp(stat) : 'missing';
  } catch { return 'retry'; }
}

interface DataContext {
  drafts?: ReadonlyMap<string, string>;
  allowFile?: (file: string) => boolean;
  dependencies?: VariableDependencies;
}
type IniSections = Map<string, Map<string, string[]>>;
function parseIniSections(text: string): IniSections {
  const sections: IniSections = new Map();
  let current: Map<string, string[]> | undefined;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || isScriptCommentLine(line)) continue;
    const section = /^\[([^\]]+)\]$/.exec(line);
    if (section) {
      const name = section[1].trim().toUpperCase();
      current = sections.get(name) || new Map<string, string[]>();
      sections.set(name, current);
      continue;
    }
    if (!current) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim().toUpperCase();
    const values = current.get(key) || [];
    values.push(line.slice(separator + 1).trim());
    current.set(key, values);
  }
  return sections;
}

/** Shared by the saved sidebar worker and the draft-aware report and candidate scans. */
export function createVariableData(log: (message: string) => void) {
  const nestedConfigCache = new Map<string, { stamp: string; sections: IniSections }>();
  const nestedTableCache = new Map<string, {
    stamp: string;
    result: NestedTableDataResult | undefined;
  }>();
  const nestedListCache = new Map<string, {
    stamp: string;
    result: NestedListDataResult | undefined;
  }>();

  function readInput(sourceFile: string, rawPath: string, context: DataContext) {
    const { drafts, dependencies } = context;
    if (!rawPath || /<\$/i.test(rawPath)) return undefined;
    const file = resolveNestedDataFile(sourceFile, rawPath, context);
    if (!file) return undefined;
    try {
      const input = statisticsFileInput(file, drafts);
      dependencies?.set(variableListPathKey(file), input.stamp);
      return { ...input, file, retry: () => dependencies?.set(variableListPathKey(file), 'retry') };
    } catch {
      dependencies?.set(variableListPathKey(file), 'retry');
      return undefined;
    }
  }

  function resolveNestedConfigValues(file: string, request: NestedConfigValueRequest, context: DataContext): NestedConfigValueResult | undefined {
    const input = readInput(file, request.path, context);
    if (!input) return undefined;
    const { stamp, file: configPath } = input;
    let cached = nestedConfigCache.get(configPath);
    if (!cached || cached.stamp !== stamp) {
      try {
        cached = { stamp, sections: parseIniSections(input.text()) };
        nestedConfigCache.set(configPath, cached);
      } catch {
        input.retry();
        return undefined;
      }
    }

    const dynamicSection = /<\$/i.test(request.section);
    const dynamicKey = /<\$/i.test(request.key);
    const sections = dynamicSection
      ? [...cached.sections.values()]
      : [cached.sections.get(
        request.section.replace(/^['"]|['"]$/g, '').trim().toUpperCase(),
      )].filter((section): section is Map<string, string[]> => section !== undefined);
    if (sections.length === 0) return undefined;
    if (dynamicKey) {
      const values = sections.flatMap(section => [...section.values()].flat());
      return values.length > 0 ? { values, complete: true } : undefined;
    }
    const key = request.key.replace(/^['"]|['"]$/g, '').trim().toUpperCase();
    const values = sections.flatMap(section => section.get(key) || []);
    return values && values.length > 0 ? { values, complete: true } : undefined;
  }

  function resolveNestedTableData(file: string, request: NestedTableDataRequest, context: DataContext): NestedTableDataResult | undefined {
    const input = readInput(file, request.path, context);
    if (!input) return undefined;
    const { stamp, file: tablePath } = input;
    const cacheKey = `${request.format}:${tablePath}`;
    const cached = nestedTableCache.get(cacheKey);
    if (cached?.stamp === stamp) return cached.result;

    let result: NestedTableDataResult | undefined;
    try {
      if (input.size <= MAX_STATISTICS_TABLE_BYTES) {
        result = readStatisticsTableData(input.bytes(), request.format,
          reason => log(`变量统计表格读取未完成：${tablePath}；${reason}`));
      } else log(`变量统计表格读取未完成：${tablePath}；超过 16 MiB 读取上限`);
    } catch {
      input.retry();
      return undefined;
    }
    nestedTableCache.set(cacheKey, { stamp, result });
    return result;
  }

  function resolveNestedListData(file: string, request: NestedListDataRequest, context: DataContext): NestedListDataResult | undefined {
    const input = readInput(file, request.path, context);
    if (!input) return undefined;
    const { stamp, file: listPath } = input;
    const cached = nestedListCache.get(listPath);
    if (cached?.stamp === stamp) return cached.result;

    let result: NestedListDataResult | undefined;
    try {
      result = {
        lines: input.text().split(/\r\n|\n|\r/),
        complete: true,
      };
    } catch {
      input.retry();
      return undefined;
    }
    nestedListCache.set(listPath, { stamp, result });
    return result;
  }

  function resolveNestedDataFile(sourceFile: string, rawPath: string, { drafts, allowFile, dependencies }: DataContext): string | undefined {
    const envirRoot = findAncestorDirectory(sourceFile, 'Envir');
    if (!envirRoot) return undefined;
    const relativePath = rawPath.replace(/^['"]|['"]$/g, '');
    const withoutParentPrefix = relativePath.replace(/^(?:\.\.[\\/])+/, '');
    const candidates = [
      path.resolve(path.dirname(sourceFile), relativePath),
      path.resolve(envirRoot, 'Market_Def', relativePath),
      path.resolve(envirRoot, relativePath),
      path.resolve(envirRoot, withoutParentPrefix),
    ];
    return candidates.find(candidate => {
      if (allowFile && !allowFile(candidate)) return false;
      if (drafts?.has(variableListPathKey(candidate))) return true;
      const stamp = dependencyStamp(candidate);
      dependencies?.set(variableListPathKey(candidate), stamp);
      return stamp !== 'missing' && stamp !== 'retry';
    });
  }

  return {
    clear() {
      nestedConfigCache.clear();
      nestedTableCache.clear();
      nestedListCache.clear();
    },
    options(file: string, context: DataContext): NestedVariableAnalysisOptions {
      return {
        resolveConfigValues: request => resolveNestedConfigValues(file, request, context),
        resolveTableData: request => resolveNestedTableData(file, request, context),
        resolveListData: request => resolveNestedListData(file, request, context),
      };
    },
  };
}
