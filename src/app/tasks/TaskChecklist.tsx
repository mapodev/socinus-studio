/**
 * The checklist of the task started in this window (FEATURES L05): a small card at the bottom
 * left, never modal. Steps tick themselves (`tasks.ts`) and by hand; the card folds to one line
 * and closes for good with ×. Hidden in focus mode.
 */
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useT } from '../i18n';
import { useFocusMode } from '../appearance/focusMode';
import { progress, stepKey, taskDef, taskTitleKey } from './model';
import { dismissTask, setTaskCollapsed, toggleTaskStep, useTask } from './tasks';
import './texts';
import './tasks.css';

export function TaskChecklist() {
  const t = useT();
  const task = useTask();
  const focusMode = useFocusMode((s) => s.active);
  if (!task || focusMode) return null;
  const def = taskDef(task.id);
  if (!def) return null;
  const { done, total } = progress(task);
  const collapsed = task.collapsed === true;
  const title = t(taskTitleKey(task.id));
  return (
    <aside className={`task-checklist${collapsed ? ' collapsed' : ''}`} aria-label={`${t('task.checklist')}: ${title}`}>
      <div className="task-checklist-head">
        <span className="task-checklist-band" aria-hidden />
        <div className="task-checklist-titles">
          <span className="task-checklist-kicker">{t('task.checklist')}</span>
          <span className="task-checklist-title">
            {title}
            {task.input ? <span className="task-checklist-input"> · {task.input}</span> : null}
          </span>
        </div>
        <span className="task-checklist-progress" aria-label={t('task.progress', { done, total })}>
          {t('task.progress', { done, total })}
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-expanded={!collapsed}
          aria-label={collapsed ? t('task.expand') : t('task.collapse')}
          title={collapsed ? t('task.expand') : t('task.collapse')}
          onClick={() => setTaskCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        <button type="button" className="icon-btn" aria-label={t('task.dismiss')} title={t('task.dismiss')} onClick={dismissTask}>
          <X size={14} />
        </button>
      </div>
      {!collapsed && (
        <>
          <ul className="task-steps">
            {def.steps.map((s) => {
              const checked = task.done.includes(s.id);
              return (
                <li key={s.id} className={`task-step${checked ? ' done' : ''}`} data-step={s.id}>
                  <label>
                    <input type="checkbox" checked={checked} onChange={() => toggleTaskStep(s.id)} />
                    <span>{t(stepKey(task.id, s.id))}</span>
                  </label>
                </li>
              );
            })}
          </ul>
          {done === total && <p className="task-all-done">{t('task.allDone')}</p>}
        </>
      )}
    </aside>
  );
}
