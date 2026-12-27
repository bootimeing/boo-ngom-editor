import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { formatVariableGroupLabel } from '../utils/variable-statistics';
import type { PersonalTimerServer, PersonalTimerSlot, TimerPosition } from '../utils/personal-timers';
import {
  VariableListOptions, VariableListScanner, VariableListSnapshot,
  VariableListOccurrence, variableListSourceSummary, variableReferenceKindLabel,
} from '../utils/variable-list';

interface VariableListProviderOptions extends VariableListOptions {
  workspaceState: vscode.Memento;
  publish: (snapshot: VariableListSnapshot) => void;
  reset?: () => void;
  log: (message: string) => void;
  invalidateDependencies: () => void;
}
const variableOrder = new Intl.Collator('zh-CN', { numeric: true });

// Map insertion order is the sidebar order. Other engine-specific groups follow the main groups.
const globalVariable = { icon: 'globe', color: 'red', scope: '全局' };
const permanentVariable = { icon: 'database', color: 'green', scope: '永久' };
const temporaryVariable = (scope: string) => ({ icon: 'clock', color: 'blue', scope });
const personal = { color: 'purple', scope: '永久' };
const groupStyles = new Map([
  ['A', globalVariable], ['G', globalVariable],
  ['T', permanentVariable], ['U', permanentVariable],
  ['J', temporaryVariable('每日清空')], ['M', temporaryVariable('切图清空')],
  ['N', temporaryVariable('下线清空')], ['S', temporaryVariable('下线清空')],
  ['个人标识', { ...personal, icon: 'flag' }],
]);

function listIcon(icon: string, color?: string): vscode.ThemeIcon {
  return new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor('charts.' + color) : undefined);
}

class VariableListItem extends vscode.TreeItem {
  children?: VariableListItem[];
}

function timerLocation(label: string, pos: TimerPosition): VariableListItem {
  const item = new VariableListItem(label, vscode.TreeItemCollapsibleState.None);
  item.description = `${path.basename(pos.file)}:${pos.line + 1}`;
  item.tooltip = `${pos.file}:${pos.line + 1}\n${pos.text}`;
  item.command = { command: 'vscode.open', title: '跳转到脚本', arguments: [vscode.Uri.file(pos.file),
    { selection: new vscode.Range(pos.line, pos.start, pos.line, pos.end) }] };
  item.iconPath = listIcon('go-to-file', personal.color);
  return item;
}

// A shared number is one visible slot, but a definition in one host cannot satisfy another host's start.
function timerSlotItem(parentId: string, id: number, slots: PersonalTimerSlot[]): VariableListItem {
  const entry = new VariableListItem('@' + slots[0].label, vscode.TreeItemCollapsibleState.Collapsed);
  entry.id = parentId + ':' + id;
  const definitions = slots.flatMap(s => s.definition);
  const starts = slots.flatMap(s => s.start);
  const stops = slots.flatMap(s => s.stop);
  const problems: string[] = [];
  if (slots.some(s => !s.definition.length)) problems.push(definitions.length ? '部分缺定义' : '未找到定义');
  if (slots.some(s => s.definition.length > 1)) problems.push('重复定义');
  entry.description = [...problems, `定义 ${definitions.length}`, `启动 ${starts.length}`, `停止 ${stops.length}`].join(' · ');
  entry.tooltip = slots.map(s => `@${s.label}  定义 ${s.definition.length} · 启动 ${s.start.length} · 停止 ${s.stop.length}`).join('\n');
  entry.iconPath = listIcon(problems.length ? 'warning' : 'symbol-event', personal.color);
  entry.children = [...definitions.map(p => timerLocation('定义', p)), ...starts.map(p => timerLocation('启动', p)),
    ...stops.map(p => timerLocation('停止', p))];
  return entry;
}

function timerTree(server: PersonalTimerServer, multiple: boolean): VariableListItem {
  const root = new VariableListItem('个人定时器', vscode.TreeItemCollapsibleState.Collapsed);
  root.id = 'personal-timers:' + server.envir;
  root.iconPath = listIcon('watch', personal.color);
  root.tooltip = `${server.engine} · ${server.envir}\n按时间单位和编号统计已定义的回调。同一编号可展开查看所有来源。\n只见启停的编号需核对，源码无法判断在线计时状态。`;
  let total = 0;
  root.children = (['秒级', '毫秒级'] as const).map(unit => {
    const seconds = unit === '秒级';
    const groups = server.groups.filter(g => (g.prefix === 'OnTimer' ? '秒级' : '毫秒级') === unit);
    const byNumber = new Map<number, PersonalTimerSlot[]>();
    for (const group of groups) for (const slot of group.slots) {
      const id = Number(slot.label.slice(group.prefix.length));
      const slots = byNumber.get(id) || [];
      slots.push(slot);
      byNumber.set(id, slots);
    }
    const rows = [...byNumber].sort(([a], [b]) => a - b);
    const used = rows.filter(([, slots]) => slots.some(s => s.definition.length)).length;
    const missing = rows.filter(([, slots]) => slots.some(s => !s.definition.length)).length;
    total += used;
    const node = new VariableListItem(unit, vscode.TreeItemCollapsibleState.Collapsed);
    const unitId = root.id + (seconds ? ':seconds' : ':milliseconds');
    const capacity = Math.max(0, ...groups.map(g => g.max + 1));
    node.id = unitId;
    node.description = `已用 ${used} / ${capacity}` + (missing ? ` · 缺定义 ${missing}` : '');
    node.iconPath = listIcon('watch', personal.color);
    node.children = rows.map(([id, slots]) => timerSlotItem(unitId, id, slots));
    // An unresolved CALL can contain either kind of timer. Keep its source accessible from both units.
    const notices = server.notices.filter(n => {
      if (/^#CALL/i.test(n.text)) return true;
      const timer = /(?:ON|OFF)TIMER(EX|MS)?/i.exec(n.text);
      return (timer?.[1] ? '毫秒级' : '秒级') === unit;
    });
    if (notices.length) {
      const warnings = new VariableListItem(`待核对（${notices.length}）`, vscode.TreeItemCollapsibleState.Collapsed);
      warnings.id = node.id + ':notices';
      warnings.iconPath = listIcon('warning', personal.color);
      warnings.children = notices.map(n => timerLocation(n.reason, n));
      node.children.push(warnings);
    }
    if (!node.children.length) node.collapsibleState = vscode.TreeItemCollapsibleState.None;
    return node;
  });
  root.description = [personal.scope, `已用 ${total}`, multiple ? vscode.workspace.asRelativePath(server.envir, true) : ''].filter(Boolean).join(' · ');
  return root;
}

function occurrenceEvidence(occurrence: VariableListOccurrence): string {
  const location = `${vscode.workspace.asRelativePath(occurrence.file, true)}:${occurrence.line + 1}`;
  const source = occurrence.source;
  if (!source) return location;
  const status = source.status ? { resolved: '值域完整', partial: '部分推导', unresolved: '未解出编号' }[source.status] : '';
  const heading = `${location} · ${variableReferenceKindLabel(source.kind)}${status ? `（${status}）` : ''}`;
  const reasons = (source.reasons || []).slice(0, 3).map(reason => `  原因：${reason}`);
  const trace = (source.trace || []).slice(-8).map(step => `  第${step.line + 1}行：${step.description}`);
  return [heading, `  表达式：${source.expression}`, ...reasons, ...trace].join('\n');
}

export class VariableListProvider implements vscode.TreeDataProvider<VariableListItem>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<VariableListItem | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly scanner: VariableListScanner;
  private cached?: VariableListItem[];
  private pending?: Promise<VariableListItem[]>;
  private manual?: { force: boolean; promise: Promise<void> };
  private problem?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private needsScan = true;
  private revision = 0;
  private disposed = false;
  constructor(private readonly options: VariableListProviderOptions) { this.scanner = new VariableListScanner(options); }
  getTreeItem(item: VariableListItem): vscode.TreeItem { return item; }
  refresh(): void { if (!this.disposed) this.emitter.fire(); }
  /** A language or workspace change (or explicit rebuild) invalidates all script analysis. */
  clearCache(): void {
    this.scanner.invalidate();
    this.invalidate(undefined, true);
  }
  resetWorkspace(): void {
    this.cached = undefined;
    this.options.reset?.();
    this.clearCache();
  }
  dependsOn(file: string): boolean { return this.scanner.dependsOn(file); }
  /** M2 may finish while a save is being scanned. Recheck external changes
   * after that scan, unless a newer event already requested an update. */
  recheck(): void {
    if (!this.pending || this.timer) return this.invalidate(undefined, true);
    const revision = this.revision;
    void this.pending.then(() => {
      if (revision === this.revision && !this.pending) this.invalidate(undefined, true);
    });
  }
  refreshNow(force = false): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.manual && (!force || this.manual.force)) return this.manual.promise;
    if (force) this.clearCache();
    else this.invalidate(undefined, true);
    const promise = this.finishRefresh(this.revision, force);
    this.manual = { force, promise };
    vscode.window.setStatusBarMessage(force ? '$(sync~spin) 正在重建变量列表' : '$(sync~spin) 正在刷新变量列表', promise);
    return promise;
  }
  private async finishRefresh(revision: number, force: boolean): Promise<void> {
    // A hidden tree may not query the provider. Also wait out a superseded scan
    // before starting its replacement, even when getChildren returns the old tree.
    do {
      void this.getChildren();
      await this.pending;
    } while (revision === this.revision && !this.disposed && this.needsScan);
    if (this.disposed || revision !== this.revision) return;
    this.manual = undefined;
    vscode.window.setStatusBarMessage(this.problem || (force ? '变量列表已重建' : '变量列表已刷新'), this.problem ? 5000 : 2000);
  }
  invalidate(file?: string | readonly string[], immediate = false): void {
    if (this.disposed) return;
    this.revision++;
    this.needsScan = true;
    this.manual = undefined;
    if (this.pending) this.scanner.cancel();
    if (file) this.scanner.invalidate(file);
    this.options.invalidateDependencies();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (immediate) this.refresh();
    else this.timer = setTimeout(() => { this.timer = undefined; this.refresh(); }, 350);
  }
  getChildren(item?: VariableListItem): VariableListItem[] | Promise<VariableListItem[]> {
    if (item) return item.children || [];
    if (this.disposed) return [];
    if (this.cached && (!this.needsScan || this.timer)) return this.cached;
    if (this.pending) return this.cached || this.pending;
    const revision = this.revision;
    const hadCached = !!this.cached;
    const roots = (vscode.workspace.workspaceFolders || []).filter(folder => folder.uri.scheme === 'file').map(folder => folder.uri.fsPath);
    // Read the saved files, including after external replacements. Open or dirty editors can be stale.
    this.pending = this.scanner.scan(roots, [], () => this.disposed || revision !== this.revision)
      .then(snapshot => {
        if (this.disposed || revision !== this.revision) return this.disposed ? [] : this.cached || [];
        if (!snapshot) throw new Error('变量扫描已取消');
        for (const error of snapshot.errors) this.options.log(`变量扫描跳过: ${error}`);
        const items = this.buildItems(snapshot);
        if (!roots.length) items.push(new VariableListItem('(未打开工作区)', vscode.TreeItemCollapsibleState.None));
        else if (!items.length) items.push(new VariableListItem(snapshot.errors.length ? '(部分文件读取失败，请查看输出)' : '(未发现变量)', vscode.TreeItemCollapsibleState.None));
        else if (snapshot.errors.length) items.push(new VariableListItem('(部分文件读取失败，请查看输出)', vscode.TreeItemCollapsibleState.None));
        this.options.publish(snapshot);
        this.problem = !roots.length ? '未打开工作区' : snapshot.errors.length ? '部分文件读取失败，请查看输出' : undefined;
        this.cached = items;
        this.needsScan = false;
        return items;
      }).catch(error => {
        if (this.disposed || revision !== this.revision) return this.disposed ? [] : this.cached || [];
        this.options.log(`变量扫描失败: ${String(error)}`);
        this.problem = '变量扫描失败，请查看输出';
        this.needsScan = false;
        return this.cached ||= [new VariableListItem('(变量扫描失败，请查看输出)', vscode.TreeItemCollapsibleState.None)];
      }).finally(() => {
        this.pending = undefined;
        // Never let a late result resurrect an old workspace or an old document.
        if (!this.disposed && revision !== this.revision && !this.timer) this.refresh();
        else if (!this.disposed && revision === this.revision && hadCached) this.refresh();
      });
    // An existing list remains interactive until a complete replacement is ready.
    return this.cached || this.pending;
  }
  private buildItems(snapshot: VariableListSnapshot): VariableListItem[] {
    const descriptions = this.options.workspaceState.get<Record<string, string>>('boo.varDescs', {});
    const groups = new Map<string, VariableListItem[]>();
    let pendingFlags = 0;
    for (const [name, info] of snapshot.usages) {
      // Keep the actual inferred/possible slots and their source spans. Only hide the standalone expressions.
      if (info.type === '系统字段读取' || info.type.startsWith('嵌套变量')) continue;
      const type = info.type.startsWith('个人标识') ? '个人标识' : info.type;
      if (type === '个人标识' && info.unknownCount === info.count) pendingFlags++;
      const files = [...info.files];
      const displayFiles = files.slice(0, 3).map(file => vscode.workspace.asRelativePath(file, true)).join(',');
      const item = new VariableListItem(name, vscode.TreeItemCollapsibleState.None);
      item.id = `variable:${name}`;
      const sourceSummary = variableListSourceSummary(info);
      const positions = snapshot.occurrences?.get(name) || [];
      const evidence = positions.slice(0, 12).map(occurrenceEvidence);
      item.description = descriptions[name] || `${info.count}处${info.possibleCount ? ' · 可能引用' : info.unknownCount ? ' · 未解动态' : info.inferredCount ? ' · 确定推导' : ''} [${displayFiles}${files.length > 3 ? '...' : ''}]`;
      item.tooltip = [descriptions[name], `源码引用 ${info.count}处 · ${files.length}个文件`, sourceSummary,
        '计数为源码引用位置，不是运行次数；多个可能编号来自同一表达式时分别展示。',
        ...files, ...evidence, positions.length > evidence.length ? `另有${positions.length - evidence.length}处，可循环跳转查看。` : '',
        '确定推导表示到达该语句时可知编号，不表示线上已经执行。', '点击跳转，再次点击循环'].filter(Boolean).join('\n');
      item.iconPath = listIcon(descriptions[name] ? 'bookmark' : 'symbol-variable', groupStyles.get(type)?.color);
      item.command = { command: 'boo.gotoVarOccurrence', title: '跳转', arguments: [name] };
      const children = groups.get(type) || [];
      children.push(item);
      groups.set(type, children);
    }
    const variables: VariableListItem[] = [];
    const extra: VariableListItem[] = [];
    for (const type of new Set([...groupStyles.keys(), ...groups.keys()])) {
      const children = groups.get(type);
      if (!children) continue;
      children.sort((a, b) => variableOrder.compare(String(a.label), String(b.label)));
      const style = groupStyles.get(type);
      const pending = type === '个人标识' ? pendingFlags : 0;
      const group = new VariableListItem(formatVariableGroupLabel(type, children.length - pending), vscode.TreeItemCollapsibleState.Collapsed);
      group.id = `variable-group:${type}`;
      group.children = children;
      group.iconPath = listIcon(style?.icon ?? 'folder', style?.color);
      group.description = pending ? `${personal.scope} · 待核对 ${pending}` : style?.scope;
      if (style) variables.push(group);
      else extra.push(group);
    }
    const timers = snapshot.timers ?? [];
    return [...variables, ...timers.map(server => timerTree(server, timers.length > 1)), ...extra];
  }
  dispose(): void {
    this.disposed = true;
    this.revision++;
    if (this.timer) clearTimeout(this.timer);
    this.scanner.cancel();
    this.scanner.invalidate();
    this.options.reset?.();
    this.emitter.dispose();
  }
}

/** Refresh after saves/explicit file operations; editor activity and disk churn keep the list visible. */
export function registerVariableListRefresh(context: vscode.ExtensionContext, provider: VariableListProvider): void {
  const change = async (uris: readonly vscode.Uri[], mayAddFolder = false) => {
    const files: string[] = [];
    const unknown: string[] = [];
    for (const uri of uris) {
      if (uri.scheme !== 'file') continue;
      const inWorkspace = !!vscode.workspace.getWorkspaceFolder(uri);
      if ((inWorkspace && /\.(txt|ini|csv|xlsx?)$/i.test(uri.fsPath)) || provider.dependsOn(uri.fsPath)) files.push(uri.fsPath);
      else if (inWorkspace && mayAddFolder) unknown.push(uri.fsPath);
    }
    if (files.length) provider.invalidate(files);
    // File-operation events also cover entire folders, including dotted names.
    // If a scan is already scheduled, its directory walk handles these too.
    else for (const file of unknown) {
      try {
        if ((await fs.promises.lstat(file)).isDirectory()) return provider.invalidate(file);
      } catch { /* The old path of a rename is normally gone. */ }
    }
  };
  context.subscriptions.push(provider,
    vscode.workspace.onDidSaveTextDocument(doc => void change([doc.uri])),
    vscode.workspace.onDidCreateFiles(event => void change(event.files, true)),
    vscode.workspace.onDidDeleteFiles(event => void change(event.files)),
    vscode.workspace.onDidRenameFiles(event => void change(event.files.flatMap(file => [file.oldUri, file.newUri]), true)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => provider.resetWorkspace())
  );
}
