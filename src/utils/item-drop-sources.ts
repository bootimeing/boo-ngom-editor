import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { EngineId } from '../types';
import { DropAnalysisRow } from './drop-rate-analysis';
import { analyzeDropRatesWithExternal } from './drop-rate-external';
import { MonsterSpawn, parseMonGenText } from './map-entities';
import { isPathInside } from './path';
import { decodeTextFile } from './text';

export interface ItemDropTarget {
  envirDirectory: string;
  engine: EngineId;
  itemName: string;
}

export interface MonsterDropSource {
  monster: string;
  rules: DropAnalysisRow[];
  spawns: MonsterSpawn[];
  fingerprints: Map<string, string>;
}

export interface ItemDropResult {
  envir: string;
  monGen: string;
  monGenFingerprint: string;
  monsters: MonsterDropSource[];
  issues: string[];
  dynamicNames: number;
}

export function checkedDropPath(envir: string, file: string): string {
  const real = fs.realpathSync(file);
  if (!isPathInside(envir, real)) throw new Error('文件指向当前服务端 Envir 目录之外');
  return real;
}

async function readConfig(file: string, maxBytes: number): Promise<string> {
  const fd = await fs.promises.open(file, 'r');
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('不是有效配置文件或超出读取大小限制');
    const buffer = Buffer.alloc(stat.size + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await fd.read(buffer, total, buffer.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total !== stat.size || (await fd.stat()).mtimeMs !== stat.mtimeMs) throw new Error('文件在扫描期间发生变化，请重新查询');
    return decodeTextFile(buffer.subarray(0, total)).text;
  } finally { await fd.close(); }
}

function fingerprint(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Verify the source and its static CALL chain against the exact decoded inputs used by the analysis. */
export async function verifyDropSources(envir: string, files: Map<string, string>): Promise<void> {
  for (const [file, expected] of files) {
    const text = await readConfig(checkedDropPath(envir, file), 32 * 1024 * 1024);
    if (fingerprint(text) !== expected) throw new Error(path.relative(envir, file) + ' 已变化，请重新查询掉落来源');
  }
}

// Only retain rows for this query. Reading every expanded table into a persistent
// index would retain hundreds of thousands of rows and stale shared CALL bodies.
export async function findItemDropSources(
  target: ItemDropTarget,
  cancelled = () => false,
): Promise<ItemDropResult | undefined> {
  const envir = fs.realpathSync(target.envirDirectory);
  const directory = checkedDropPath(envir, path.join(envir, 'MonItems'));
  const result: ItemDropResult = { envir, monGen: path.join(envir, 'MonGen.txt'), monGenFingerprint: '', monsters: [], issues: [], dynamicNames: 0 };
  const spawns = new Map<string, MonsterSpawn[]>();
  try {
    const text = await readConfig(checkedDropPath(envir, result.monGen), 32 * 1024 * 1024);
    result.monGenFingerprint = fingerprint(text);
    for (const spawn of parseMonGenText(text)) {
      const key = spawn.monsterName.toLowerCase();
      const current = spawns.get(key) || [];
      current.push(spawn);
      spawns.set(key, current);
    }
  } catch (error) {
    result.issues.push('MonGen.txt：' + errorMessage(error));
  }
  const item = target.itemName.trim().toLowerCase();
  const files = await fs.promises.readdir(directory, { withFileTypes: true });
  for (const entry of files) {
    if (cancelled()) return undefined;
    if (!/\.txt$/i.test(entry.name) || entry.isDirectory()) continue;
    try {
      const filePath = checkedDropPath(envir, path.join(directory, entry.name));
      if (!isPathInside(directory, filePath)) throw new Error('文件指向 MonItems 目录之外');
      const text = await readConfig(filePath, 4 * 1024 * 1024);
      const fingerprints = new Map<string, string>();
      const analysis = analyzeDropRatesWithExternal(text, target.engine, filePath, {
        onReadSource: (file, input) => fingerprints.set(file, fingerprint(input)),
      });
      const rules: DropAnalysisRow[] = [];
      for (const row of analysis.rows) {
        if (/^(?:[AS]\d+$|<\$)/i.test(row.item)) result.dynamicNames++;
        else if (row.item.toLowerCase() === item) rules.push(row);
      }
      if (analysis.warnings.length) {
        const first = analysis.warnings[0];
        const location = first.source ? path.relative(envir, first.source.filePath) : entry.name;
        result.issues.push(`${entry.name} 有 ${analysis.warnings.length} 条解析提示，首条在 ${location}:${first.line} · ${first.message}`);
      }
      if (rules.length) {
        const monster = entry.name.slice(0, -4);
        result.monsters.push({ monster, rules, fingerprints, spawns: spawns.get(monster.toLowerCase()) || [] });
      }
    } catch (error) {
      result.issues.push(entry.name + '：' + errorMessage(error));
    }
  }
  result.monsters.sort((a, b) => a.monster.localeCompare(b.monster, 'zh-CN'));
  return cancelled() ? undefined : result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
