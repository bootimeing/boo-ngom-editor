import * as path from 'path';
import * as vscode from 'vscode';
import { ItemDropResult, ItemDropTarget, MonsterDropSource, checkedDropPath, findItemDropSources, verifyDropSources } from '../utils/item-drop-sources';

interface SourceChoice extends vscode.QuickPickItem {
  source?: { filePath: string; line: number; fingerprints: Map<string, string> };
}

function sourceChoices(monster: MonsterDropSource, result: ItemDropResult): SourceChoice[] {
  const { envir, monGen } = result;
  const choices: SourceChoice[] = [];
  for (const rule of monster.rules) {
    const source = rule.source;
    if (!source) continue;
    const chain = (source.callChain || []).map(call => `${path.relative(envir, call.filePath)}:${call.line} ${call.label}`);
    const details = [
      rule.quantity ? '数量 ' + rule.quantity : '',
      rule.formula.length > 1 ? rule.formula.join(' × ') : '',
      rule.baselineFraction ? '基准 ' + rule.baselineFraction : rule.approximateBaseline || '基准未确定',
      ...new Set([...rule.runtimeReasons, ...rule.unknownReasons]),
      ...chain,
    ];
    choices.push({
      label: `爆率 ${rule.sourceRate} · ${path.relative(envir, source.filePath)}:${source.line}`,
      description: rule.section,
      detail: details.filter(Boolean).join(' · '),
      source: { filePath: source.filePath, line: source.line, fingerprints: monster.fingerprints },
    });
  }
  const spawnSources = new Map(monster.fingerprints);
  spawnSources.set(monGen, result.monGenFingerprint);
  for (const spawn of monster.spawns) {
    choices.push({
      label: `${spawn.mapName}  (${spawn.x}, ${spawn.y})`,
      description: `刷怪范围 ${spawn.range} · MonGen.txt:${spawn.lineNumber}`,
      source: { filePath: monGen, line: spawn.lineNumber, fingerprints: spawnSources },
    });
  }
  return choices;
}

export async function showItemDropSources(target: ItemDropTarget, isCurrent: () => boolean): Promise<void> {
  try {
    const result = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title: '查询掉落来源 · ' + target.itemName, cancellable: true,
    }, (_, token) => findItemDropSources(target, () => token.isCancellationRequested || !isCurrent()));
    if (!result || !isCurrent()) return;
    const notices = [
      result.issues.length ? `${result.issues.length} 个文件有读取或解析提示` : '',
      result.dynamicNames ? `${result.dynamicNames} 条动态物品名无法静态匹配` : '',
    ].filter(Boolean);
    const itemTitle = target.itemName + ' · 掉落来源';
    if (!result.monsters.length && !result.issues.length) {
      await vscode.window.showInformationMessage(`${target.itemName} 在已保存的 MonItems 中未找到静态物品名。${notices.join('；')}`);
      return;
    }
    const picks = result.monsters.map(monster => ({
      label: monster.monster, value: monster as MonsterDropSource | undefined,
      description: `${monster.rules.length} 条爆率 · ${monster.spawns.length} 处刷怪`,
      detail: [...new Set(monster.spawns.map(s => s.mapName))].join('、') || 'MonGen.txt 未匹配到刷怪位置',
    }));
    if (result.issues.length) picks.push({ label: '查看读取或解析提示', value: undefined,
      description: `${result.issues.length} 个文件`, detail: '有未解析的配置，结果可能不完整' });
    while (isCurrent()) {
      const selected = await vscode.window.showQuickPick(picks, {
        title: itemTitle, matchOnDetail: true, matchOnDescription: true,
        placeHolder: [`匹配 ${result.monsters.length} 种怪物，可搜索怪物或地图`, ...notices].join(' · '),
      });
      if (!selected || !isCurrent()) return;
      if (!selected.value) {
        await vscode.window.showQuickPick(result.issues, { title: itemTitle + ' · 文件提示', placeHolder: '关闭或选择一条后返回怪物列表' });
        continue;
      }
      const back = { label: '$(arrow-left) 返回怪物列表' };
      const choice = await vscode.window.showQuickPick<SourceChoice>([...sourceChoices(selected.value, result), back], {
        title: itemTitle + ' · ' + selected.label, matchOnDetail: true, matchOnDescription: true,
        placeHolder: '选爆率或坐标跳至原行；基准几率按静态配置计算，条件与实际掉落由引擎决定',
      });
      if (!choice || !isCurrent()) return;
      if (!choice.source) continue;
      await verifyDropSources(result.envir, choice.source.fingerprints);
      if (!isCurrent()) return;
      const uri = vscode.Uri.file(checkedDropPath(result.envir, choice.source.filePath));
      const doc = await vscode.workspace.openTextDocument(uri);
      if (!isCurrent()) return;
      if (doc.isDirty || choice.source.line > doc.lineCount) {
        throw new Error('源文件有未保存修改或行号已变化，请保存后重新查询');
      }
      const line = doc.lineAt(choice.source.line - 1);
      await vscode.window.showTextDocument(doc, { selection: line.range, preview: true });
      return;
    }
  } catch (error) {
    if (isCurrent()) await vscode.window.showWarningMessage('掉落来源查询失败：' + (error instanceof Error ? error.message : String(error)));
  }
}
