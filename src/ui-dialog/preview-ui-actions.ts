import type { EngineId } from '../types';
import type { DialogActUiCommand } from './model';

const common = new Map<string, DialogActUiCommand>([
  ['MESSAGEBOX', 'messagebox'],
  ['SHOWPROGRESSBARDLG', 'show-progress-bar'],
  ['PLAYWINDOWEFFECT', 'play-window-effect'],
  ['SENDMOVEHINTMSG', 'send-move-hint'],
  ['OPENUPGRADEDLG', 'open-upgrade-dialog'],
  ['OPENCLIENTDLG', 'open-client-dialog'],
]);

const gom = new Map<string, DialogActUiCommand>([
  ['ADDCLIENTCONTROL', 'add-client-control'],
  ['SETNPCOPTIONS', 'set-npc-options'],
  ['UPDATENPCCOMPONENTS', 'update-npc-components'],
]);

/** Keep ACT discovery, display substitution and executed-line filtering on
 * the same engine-specific command list. */
export function previewUiAction(name: string, engine: EngineId): DialogActUiCommand | undefined {
  const normalized = name.toUpperCase();
  return common.get(normalized) ?? (engine === 'GOM' ? gom.get(normalized) : undefined);
}
