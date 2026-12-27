import type { EngineId } from '../types';

export function isConditionBlock(line: string, engine: EngineId): boolean {
  return /^#(?:IF|OR)\b/i.test(line) || (engine === 'GOM' && /^#IFCOUNT\b/i.test(line));
}

const blocks = [
  {
    name: '#IFCOUNT', scope: 'script',
    snippet: '#IFCOUNT(${1:N0})\n${2}\n#ACT\n${3}',
    detail: '按变量指定至少要满足的条件条数',
    help: '每次进入时读取条数，支持 N0 和间接取值。0 直接通过，正数达到条数就停止检测。负数、非整数或超过总条数走 #ELSEACT。普通 #IF(0) 仍要求全部成立。',
  },
  {
    name: '#HealthBars', scope: 'script',
    snippet: '#HealthBars{${1:0}\n${2}\n#HealthBars}',
    detail: '设置块内 MONGENEX 刷怪的额外血量份数',
    help: '在同一 #ACT 或 #ELSEACT 中用 #HealthBars{N 和 #HealthBars} 包围 MONGENEX。N 为 0～2147483647 的整数。总血量按单份最大 HP × (N + 1) 计算，受当前模式上限限制。',
  },
  {
    name: '#SpawnIcon', scope: 'both',
    snippet: '#SpawnIcon{${1:74} ${2:30} ${3:25} ${4:0} ${5:10} ${6:0} ${7:200}\n${8}\n#SpawnIcon}',
    detail: '为块内刷怪指定图标动画',
    help: '依次填写资源库号 0～32767、起始图片号 0～65535、X 和 Y 偏移 -32768～32767、张数 1～255、效果 0 普通或 1 混合、帧间隔 0～32767 毫秒。在 MonGen、loadgen 子文件或 NPC 动作段内成对闭合。脚本中仅作用于 MONGENEX。',
  },
  {
    name: '#CollectMonster', scope: 'mon',
    snippet: '#CollectMonster{\n${1}\n#CollectMonster}',
    detail: '采集怪刷怪区块',
    help: '在 MonGen.txt 内用 #CollectMonster{ 和 #CollectMonster} 包住采集怪的刷怪行。采集类怪物 Race=30，自定义采集类怪物 Race=157。',
  },
];

export function gomBlocks(monGen: boolean) {
  return blocks.filter(block => block.scope === 'both' || block.scope === (monGen ? 'mon' : 'script'));
}

export function gomBlockHelp(line: string, monGen: boolean, column: number): string | undefined {
  const head = /^\s*(#[A-Za-z]+)\b/.exec(line);
  if (!head || column < line.indexOf('#')) return;
  const key = head[1].toUpperCase();
  if (!monGen && key === '#IF' && /^\s*#IF\s*\(\s*\d+\s*\)/i.test(line)) {
    return '**#IF(条数)**\n\n正数为至少应成立的条数，达到条数即停止。#IF(0) 要求全部成立。';
  }
  const block = gomBlocks(monGen).find(item => item.name.toUpperCase() === key);
  if (block) return '**' + block.name + '**　' + block.detail + '\n\n' + block.help;
}
