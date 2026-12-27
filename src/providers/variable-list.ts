import * as path from 'path';
import * as vscode from 'vscode';
import { formatVariableGroupLabel } from '../utils/variable-statistics';
import type { PersonalTimerServer, TimerPosition } from '../utils/personal-timers';
import {
  isVariableListFile, VariableListOptions, VariableListScanner, VariableListSnapshot,
  VariableListOccurrence, variableListSourceSummary, variableReferenceKindLabel,
} from '../utils/variable-list';

interface VariableListProviderOptions extends VariableListOptions {
  workspaceState: vscode.Memento;
  publish: (snapshot: VariableListSnapshot) => void;
  log: (message: string) => void;
  invalidateDependencies: () => void;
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
  item.iconPath = new vscode.ThemeIcon('go-to-file');
  return item;
}

function timerTree(server: PersonalTimerServer, multiple: boolean): VariableListItem {
  const root = new VariableListItem('个人定时器', vscode.TreeItemCollapsibleState.Collapsed);
  root.id = 'personal-timers:' + server.envir;
  root.description = [server.engine, multiple ? vscode.workspace.asRelativePath(server.envir, true) : '',
    `已用 ${server.groups.reduce((n, g) => n + g.used, 0)}`].filter(Boolean).join(' · ');
  root.tooltip = server.envir + '\n已用按有效回调定义去重。只见启停的编号需核对。源码无法判断在线计时状态。';
  root.iconPath = new vscode.ThemeIcon('watch');
  root.children = server.groups.map(group => {
    const node = new VariableListItem(group.title, group.slots.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    node.id = root.id + ':' + group.prefix;
    node.description = `已用 ${group.used} / ${group.max + 1}` + (group.slots.length > group.used ? ` · 缺定义 ${group.slots.length - group.used}` : '');
    node.tooltip = `${group.target} 及其静态调用的 QD 入口\n@${group.prefix}0 至 @${group.prefix}${group.max}`;
    node.children = group.slots.map(slot => {
      const entry = new VariableListItem('@' + slot.label, vscode.TreeItemCollapsibleState.Collapsed);
      entry.id = node.id + ':' + slot.label;
      const status = !slot.definition.length ? '未找到定义' : slot.definition.length > 1 ? '重复定义' : '定义';
      entry.description = `${status} ${slot.definition.length} · 启动 ${slot.start.length} · 停止 ${slot.stop.length}`;
      entry.iconPath = new vscode.ThemeIcon(slot.definition.length === 1 ? 'symbol-event' : 'warning');
      entry.children = [...slot.definition.map(p => timerLocation('定义', p)), ...slot.start.map(p => timerLocation('启动', p)),
        ...slot.stop.map(p => timerLocation('停止', p))];
      return entry;
    });
    return node;
  });
  if (server.notices.length) {
    const warnings = new VariableListItem(`待核对（${server.notices.length}）`, vscode.TreeItemCollapsibleState.Collapsed);
    warnings.iconPath = new vscode.ThemeIcon('warning');
    warnings.children = server.notices.map(n => timerLocation(n.reason, n));
    root.children.push(warnings);
  }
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
  private timer?: ReturnType<typeof setTimeout>;
  private needsScan = true;
  private revision = 0;
  private disposed = false;
  constructor(private readonly options: VariableListProviderOptions) { this.scanner = new VariableListScanner(options); }
  getTreeItem(item: VariableListItem): vscode.TreeItem { return item; }
  refresh(): void { if (!this.disposed) this.emitter.fire(); }
  /** Manual refresh/M2 reload must also invalidate dependency and analysis caches. */
  clearCache(): void { this.invalidate(undefined, true); }
  resetWorkspace(): void {
    this.cached = undefined;
    this.invalidate(undefined, true);
  }
  invalidate(file?: string, immediate = false): void {
    if (this.disposed) return;
    this.revision++;
    this.needsScan = true;
    this.scanner.invalidate(file);
    this.options.invalidateDependencies();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (immediate) this.refresh();
    else this.timer = setTimeout(() => { this.timer = undefined; this.refresh(); }, 350);
  }
  getChildren(item?: VariableListItem): VariableListItem[] | Promise<VariableListItem[]> {
    if (item) return item.children || [];
    if (this.disposed) return [];
    if (this.cached && !this.needsScan) return this.cached;
    if (this.pending) return this.cached || this.pending;
    const revision = this.revision;
    const hadCached = !!this.cached;
    const roots = (vscode.workspace.workspaceFolders || []).filter(folder => folder.uri.scheme === 'file').map(folder => folder.uri.fsPath);
    // Refresh follows saved content. Drafts stay out even when another file is saved.
    const documents = vscode.workspace.textDocuments.filter(doc => !doc.isDirty && doc.uri.scheme === 'file' && isVariableListFile(doc.uri.fsPath))
      .map(doc => ({ filePath: doc.uri.fsPath, text: doc.getText() }));
    this.pending = this.scanner.scan(roots, documents, () => this.disposed || revision !== this.revision)
      .then(snapshot => {
        if (!snapshot || this.disposed || revision !== this.revision) return this.disposed ? [] : this.cached || [];
        this.options.publish(snapshot);
        for (const error of snapshot.errors) this.options.log(`变量扫描跳过: ${error}`);
        const items = this.buildItems(snapshot);
        if (!roots.length) items.push(new VariableListItem('(未打开工作区)', vscode.TreeItemCollapsibleState.None));
        else if (!items.length) items.push(new VariableListItem(snapshot.errors.length ? '(部分文件读取失败，请查看输出)' : '(未发现变量)', vscode.TreeItemCollapsibleState.None));
        else if (snapshot.errors.length) items.push(new VariableListItem('(部分文件读取失败，请查看输出)', vscode.TreeItemCollapsibleState.None));
        this.cached = items;
        this.needsScan = false;
        return items;
      }).catch(error => {
        if (this.disposed || revision !== this.revision) return this.disposed ? [] : this.cached || [];
        this.options.log(`变量扫描失败: ${String(error)}`);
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
    for (const [name, info] of snapshot.usages) {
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
      item.iconPath = new vscode.ThemeIcon(descriptions[name] ? 'bookmark' : 'symbol-variable');
      item.command = { command: 'boo.gotoVarOccurrence', title: '跳转', arguments: [name] };
      const children = groups.get(info.type) || [];
      children.push(item);
      groups.set(info.type, children);
    }
    const variables = [...groups].map(([type, children]) => {
      children.sort((a, b) => String(a.label).localeCompare(String(b.label), 'zh-CN', { numeric: true }));
      const group = new VariableListItem(formatVariableGroupLabel(type, children.length), vscode.TreeItemCollapsibleState.Collapsed);
      group.id = `variable-group:${type}`;
      group.children = children;
      group.iconPath = new vscode.ThemeIcon('folder');
      return group;
    });
    const timers = snapshot.timers ?? [];
    return [...timers.map(server => timerTree(server, timers.length > 1)), ...variables];
  }
  dispose(): void {
    this.disposed = true;
    this.revision++;
    if (this.timer) clearTimeout(this.timer);
    this.scanner.invalidate();
    this.emitter.dispose();
  }
}

/** Refresh after saves/explicit file operations; editor activity and disk churn keep the list visible. */
export function registerVariableListRefresh(context: vscode.ExtensionContext, provider: VariableListProvider): void {
  const relevant = (uri: vscode.Uri) => uri.scheme === 'file' && !!vscode.workspace.getWorkspaceFolder(uri);
  const change = (uri: vscode.Uri) => {
    if (!relevant(uri) || !/\.(txt|ini|csv|xlsx?)$/i.test(uri.fsPath)) return;
    // MapInfo changes alter map-code exclusions in every script.
    provider.invalidate(/^mapinfo\.txt$/i.test(path.basename(uri.fsPath)) ? undefined : uri.fsPath);
  };
  context.subscriptions.push(provider,
    vscode.workspace.onDidSaveTextDocument(doc => change(doc.uri)),
    vscode.workspace.onDidCreateFiles(event => { if (event.files.some(relevant)) provider.invalidate(); }),
    vscode.workspace.onDidDeleteFiles(event => { if (event.files.some(relevant)) provider.invalidate(); }),
    vscode.workspace.onDidRenameFiles(event => { if (event.files.some(file => relevant(file.oldUri) || relevant(file.newUri))) provider.invalidate(); }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => provider.resetWorkspace())
  );
}
