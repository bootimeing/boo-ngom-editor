import * as vscode from 'vscode';
import { describeScriptSectionLabel, findScriptSectionSymbols } from '../utils/document-symbols';
import { LanguageIndex, normalizeEngineId } from '../utils/command-index';

const DOC_SELECTOR: vscode.DocumentSelector = [
  { language: 'gomscript', scheme: 'file' },
  { language: 'gomscript', scheme: 'untitled' },
  { language: 'plaintext', scheme: 'file', pattern: '**/*.[tT][xX][tT]' }
];

export function registerSymbolProvider(getIndex: () => LanguageIndex): vscode.Disposable {
  return vscode.languages.registerDocumentSymbolProvider(DOC_SELECTOR, {
    provideDocumentSymbols(document) {
      const allText = document.getText();
      const index = getIndex();
      const engine = normalizeEngineId(vscode.workspace.getConfiguration('boo', document.uri).get('engine', index.engine));
      const triggers = index.triggersByEngine.get(engine);
      return findScriptSectionSymbols(allText, label => describeScriptSectionLabel(label, triggers, engine)).map(section => {
        const range = new vscode.Range(
          document.positionAt(section.rangeStart),
          document.positionAt(section.rangeEnd)
        );
        const selectionRange = new vscode.Range(
          document.positionAt(section.selectionStart),
          document.positionAt(section.selectionEnd)
        );
        return new vscode.DocumentSymbol(
          section.name,
          section.detail,
          section.kind === 'function' ? vscode.SymbolKind.Module : vscode.SymbolKind.Boolean,
          range,
          selectionRange
        );
      });
    }
  });
}
