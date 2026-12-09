/**
 * Undo, Redo and History buttons of the top bar. They always mean app undo (also while a text
 * field has focus); tooltips name the action and the shortcut ("Undo Delete Highlight (⌘Z)").
 */
import { History, Redo2, Undo2 } from 'lucide-react';
import { formatKeys, IS_MAC, runAction } from '../actions';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { panelDef } from '../../panels/registry';
import { menuLabel, redo, undo } from './index';
import { useUndoStore } from './store';
import './undo.css';

export function UndoButtons() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const state = useUndoStore((s) => s.state);
  const undoTip = state?.undo ? `${menuLabel('undo', state.undo, lang)} (${formatKeys('mod+z')})` : t('undo.nothing');
  const redoTip = state?.redo ? `${menuLabel('redo', state.redo, lang)} (${formatKeys(IS_MAC ? 'mod+shift+z' : 'mod+y')})` : t('undo.nothingRedo');
  return (
    <div className="undo-buttons" role="group" aria-label={t('undo.button.undo')}>
      <button type="button" className="icon-btn" disabled={!state?.canUndo} onClick={() => void undo()} title={undoTip} aria-label={undoTip}>
        <Undo2 size={16} />
      </button>
      <button type="button" className="icon-btn" disabled={!state?.canRedo} onClick={() => void redo()} title={redoTip} aria-label={redoTip}>
        <Redo2 size={16} />
      </button>
      {panelDef('history') && (
        <button
          type="button"
          className="icon-btn"
          onClick={() => runAction('panel-history')}
          title={`${t('undo.button.history')} (${formatKeys('mod+alt+z')})`}
          aria-label={t('undo.button.history')}
        >
          <History size={16} />
        </button>
      )}
    </div>
  );
}
