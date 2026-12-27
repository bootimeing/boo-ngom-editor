import { EngineId } from '../types';

/**
 * Audited output identities shared by discovery and unknown-write invalidation.
 * These positions describe writes; they do not claim the command is simulated.
 * Run a deterministic implementation first, then use this registry as fallback.
 * Indexes are zero based, and never include ordinary input operands.
 */
const commonOutputs: Readonly<Record<string, readonly number[]>> = {
  MOVR: [0], SETSTRINGBLANK: [0], TEXTLENGTH: [1],
  READCONFIGFILEITEM: [3], GETDBITEMFIELDVALUE: [2],
  GETDBMONSTERFIELDVALUE: [2], GETBINDMONEY: [1], GETRANDOMLINETEXT: [1],
  GETSTRINGPOSEX: [2, 3], CHECKITEMADDVALUE: [4],
  CHECKNAMEDATETIMELIST: [2, 3, 4, 5], CHECKNAMELISTPOSITION: [3],
};

const engineOutputs: Readonly<Record<EngineId, Readonly<Record<string, readonly number[]>>>> = {
  GOM: {
    GETITEMSNUMBER: [1], GETITEMCOUNT: [2], GETMAPMONCOUNT: [2], GETSTATEVALUE: [1],
    GETSKILLKEY: [1], GETSTONECOUNT: [1], CALCUMOD: [2, 3], GETRANDOMTEXTS: [2, 3],
    JSONGETNODEVALUE: [2], JSONGETNODEARRLEN: [2],
    GETDBIDXITEMFIELDVALUE: [2], GETITEMFIELDVALUE: [2], GETEQUIPSTAT: [3], GETUPGRADECOUNT: [1],
    GETCUSTOMITEMVALUE: [2, 3, 4, 5, 6], GETMONAFFIXINFO: [1], GETMONAFFIX: [2], QUERYMAPTARGETS: [9],
    CHECKTIMEINTERVAL: [4], CHECKTIME: [4], GETDATETIME: [1], SORTSTRING: [2], TAKESELECTEDBAGITEMS: [0],
    GETCROSSPLAYERCOUNT: [0], GETCROSSPLAYERCOUNTBYREGION: [1], REPAIRALL: [0, 1], GETSLAVEINFO: [1, 2, 4, 5, 6],
    CSVGETCELLTEXT: [3], CSVGETCELLINFO: [1, 2], CSVFINDTEXTROW: [5], GETLISTSTRINGEX: [2],
    GETITEMNAMEBYMAKEINDEX: [1], CALCPER: [2], PERCENT: [0], GETRANDOMLINETEXTEX: [1],
    CHECKBAGITEM: [1], CHECKSLAVENAME: [1], CHECKITEMADDVALUEEX: [4], CHECKREVIVAL: [0], CHECKSKILL: [4, 5],
    CHECKUSERDATE: [3, 4], FINDMONPOINT: [2, 3, 4], GETGUILDMEMBERCOUNT: [1], GETSHOPITEMCOUNT: [1, 3],
  },
  GEE: {
    TEXTLENGTHW: [1],
    CSVGETCELLTEXT: [3], CSVGETCELLINFO: [1, 2], CSVFINDTEXTROW: [5], CALCPERCENT: [2],
    CACHEGETSTRINGPOSEX: [2, 3], CHECKUSERDATE: [3, 4], FINDMONPOINT: [2, 3], GETGUILDMEMBERCOUNT: [1],
  },
  '996PC': {
    GETNEWITEMADDVALUE: [2], TAKEBAGITEM: [6], SELLBAGITEM: [1, 2],
    GETCAMP: [0], GETRANKLEVELBYNO: [2],
    GETITEMNAMEBYMAKEINDEX: [1], GETDBIDXITEMFIELDVALUE: [2], HUMVARRANK: [1], CALCPER: [2], PERCENT: [0],
    CHECKBAGITEM: [1], CHECKREVIVAL: [0], CHECKCACHEGETSTRINGPOSEX: [2, 3],
  },
};

/**
 * Additions were cross-checked against the engine's own local manual:
 * - GOM commands-functional-b: GetDBMonsterFieldValue / GetItemNameByMakeIndex;
 *   game-features-a: GetBindMoney; commands-functional-a: PERCENT / CalcPer.
 * - GEE/LFM variables: GetBindMoney; server-map: GetDBMonsterFieldValue;
 *   commands-functional-a: CalcPercent; commands-functional-b: CacheGetStringPosEx.
 * - 996PC commands-functional-b: GetDBMonsterFieldValue / GetDBIdxItemFieldValue;
 *   PERCENT own-help 功能操作命令/百分比.htm explicitly assigns N1=(N2/N3)*100,
 *   so its first operand is an output, independently of GOM's same-name entry;
 *   variables: GetBindMoney / HumVarRank / SortHumVar;
 *   new-features: GetItemNameByMakeIndex; commands-check: CheckCacheGetStringPosEx.
 * The remaining entries preserve the previously audited preview output contract.
 */
export function runtimePreviewOutputIndexes(command: string, engine: EngineId, parts: readonly string[] = []): readonly number[] | undefined {
  const name = command.toUpperCase();
  if (engine === 'GOM' && name === 'MOVRONLY') return parts.slice(3).map((_, index) => index + 3);
  return engineOutputs[engine][name] || commonOutputs[name];
}

/**
 * SortHumVar writes prefix1, prefix2, ... instead of the prefix variable itself.
 * Keep it out of direct targets. Resolve only already discovered/known positive
 * decimal suffixes (or a separately bounded static count), never an unbounded
 * invented family. The 996PC manual's example reads S$变量排序1 / N$变量排序1.
 */
export function runtimePreviewOutputFamilyIndexes(command: string, engine: EngineId): readonly number[] | undefined {
  if (engine === 'GOM' && command.toUpperCase() === 'QUERYMAPTARGETS') return [4, 5, 6, 7, 8];
  return engine === '996PC' && command.toUpperCase() === 'SORTHUMVAR' ? [1, 2] : undefined;
}

/** GOM writes prefix_0 through prefix_(count-1), leaving later rows untouched. */
export function isRuntimeFamilyMember(name: string, prefix: string, parts: readonly string[], engine: EngineId): boolean {
  if (!name.startsWith(prefix)) return false;
  const suffix = name.slice(prefix.length);
  if (engine === '996PC') return /^[1-9]\d*$/.test(suffix);
  if (engine !== 'GOM' || !/^_(0|[1-9]\d*)$/.test(suffix)) return false;
  const limit = Number(parts[2]);
  return !(limit > 0) || Number(suffix.slice(1)) < limit;
}

/** CLEARVAR uses a count. An invalid static range is a no-op, never a partial clear. */
export function clearVariableRange(parts: readonly string[], engine: EngineId) {
  const start = /^(S|N)(\d+)$/i.exec(parts[0] || '');
  if (!start || engine === '996PC') return;
  const family = start[1].toUpperCase();
  if (engine === 'GEE' && family !== 'S') return;
  const first = Number(start[2]);
  const count = /^[+-]?\d+$/.test(parts[1] || '') ? Number(parts[1]) : undefined;
  if (first >= 1000 || (count !== undefined && (count <= 0 || first + count > 1000))) return;
  return { family, first, end: count === undefined ? 1000 : first + count, dynamic: count === undefined };
}

/** Fixed implicit registers, not a guess based on variable-shaped arguments. */
export function runtimePreviewImplicitOutputs(command: string, engine: EngineId): readonly string[] | undefined {
  const name = command.toUpperCase();
  if (name === 'CHECKNAMELISTPOSITION' && engine !== '996PC') return ['P0'];
  // AddMirrorMap success/failure and MirrorMapTime results are independent
  // runtime writes. Neither may retain an earlier direct database IDX value.
  if ((name === 'ADDMIRRORMAP' || name === 'MIRRORMAPTIME') && engine !== 'GEE') return ['D99'];
  return undefined;
}
