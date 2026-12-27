import * as vscode from 'vscode';
import { formatScriptRange } from '../utils/script-formatting';
import { CONFIG_TABLES } from '../utils/table-configs';

function caseInsensitiveGlob(name: string): string {
  return name.replace(/[a-z]/g, letter => '[' + letter + letter.toUpperCase() + ']');
}

// Also support known configuration files explicitly opened in Plain Text mode.
// Don't claim the formatter for arbitrary notes or other languages.
const selector: vscode.DocumentSelector = [
  { language: 'gomscript', scheme: 'file' },
  { language: 'gomscript', scheme: 'untitled' },
  ...[...CONFIG_TABLES, 'monitems/**/*.txt'].map(pattern => ({
    language: 'plaintext', scheme: 'file', pattern: '**/' + caseInsensitiveGlob(pattern),
  })),
];

function formattingEdits(document: vscode.TextDocument, range: vscode.Range, options: vscode.FormattingOptions) {
  const changes = formatScriptRange(document.fileName, line => document.lineAt(line).text, range, options,
    vscode.workspace.getConfiguration('boo', document.uri).get<string>('engine', 'GOM').toUpperCase() === 'GOM');
  return changes.map(({ line, start, end, text }) =>
    vscode.TextEdit.replace(new vscode.Range(line, start, line, end), text));
}

function formatEditor(selectionOnly: boolean) {
  return (editor: vscode.TextEditor, edit: vscode.TextEditorEdit) => {
    const { document, options } = editor;
    if (!vscode.languages.match(selector, document)) return;
    const ranges = selectionOnly
      ? editor.selections.map(s => s.isEmpty ? document.lineAt(s.active.line).range : s)
      : [new vscode.Range(new vscode.Position(0, 0), document.lineAt(document.lineCount - 1).range.end)];
    const formatting = {
      tabSize: typeof options.tabSize === 'number' ? options.tabSize : 4,
      insertSpaces: options.insertSpaces !== false,
    };
    // Multiple empty cursors on the same row expand to the same line.
    const editedLines = new Set<number>();
    for (const range of ranges) {
      for (const change of formattingEdits(document, range, formatting)) {
        if (editedLines.has(change.range.start.line)) continue;
        editedLines.add(change.range.start.line);
        edit.replace(change.range, change.newText);
      }
    }
  };
}

export function registerScriptFormatting(context: vscode.ExtensionContext): void {
  // VS Code owns the native action titles. Use them when they already match,
  // otherwise contribute Chinese actions instead of a second pair of menus.
  context.subscriptions.push(
    vscode.commands.registerTextEditorCommand('boo.formatScript', formatEditor(false)),
    vscode.commands.registerTextEditorCommand('boo.formatDocument', formatEditor(false)),
    vscode.commands.registerTextEditorCommand('boo.formatSelection', formatEditor(true)),
  );
  if (vscode.env.language.toLowerCase() === 'zh-cn') {
    context.subscriptions.push(vscode.languages.registerDocumentRangeFormattingEditProvider(selector, {
      provideDocumentRangeFormattingEdits(document, range, options, token) {
        return token.isCancellationRequested ? [] : formattingEdits(document, range, options);
      },
    }));
    return;
  }

  const updateMenu = () => {
    const editor = vscode.window.activeTextEditor;
    const enabled = !!editor && vscode.languages.match(selector, editor.document) > 0;
    void vscode.commands.executeCommand('setContext', 'boo.chineseFormatMenu', enabled);
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(updateMenu),
    vscode.workspace.onDidOpenTextDocument(doc => {
      if (doc === vscode.window.activeTextEditor?.document) updateMenu();
    }),
  );
  updateMenu();
}
