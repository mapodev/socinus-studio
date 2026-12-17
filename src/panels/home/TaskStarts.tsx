/**
 * Start page: task starts (FEATURES L05). A click on a task asks for its one input (a passage or a
 * topic; none for reading a work), Start lays out the window for it and shows its checklist.
 */
import { useId, useRef, useState, type ComponentType, type FormEvent } from 'react';
import { BookOpen, BookText, Mic, Radio, Scale, Users, type LucideProps } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { readTaskInput, TASKS, taskTextKey, taskTitleKey, type TaskDef, type TaskId } from '../../app/tasks/model';
import { startTask } from '../../app/tasks/tasks';
import '../../app/tasks/texts';

const ICONS: Record<string, ComponentType<LucideProps>> = { Mic, BookOpen, Scale, BookText, Users, Radio };

function TaskForm({ def, onCancel }: { def: TaskDef; onCancel: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = readTaskInput(def, text, lang);
    if (!r.ok) {
      setError(t(`task.error.${r.error}`));
      input.current?.focus();
      return;
    }
    setError(null);
    startTask(def, r.input, r.passage);
  };
  return (
    <form className="home-task-form" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onCancel()} data-task={def.id}>
      {def.input === 'none' ? (
        <p className="home-task-none">{t('task.input.none')}</p>
      ) : (
        <label>
          {t(`task.input.${def.input}`)}
          <input
            ref={input}
            // The form opens on a click on its task: the input is what comes next.
            autoFocus
            value={text}
            placeholder={t(`task.input.${def.input}.example`)}
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
      )}
      <span className="home-task-actions">
        <button type="submit" className="primary">
          {t('task.start')}
        </button>
        <button type="button" onClick={onCancel}>
          {t('task.cancel')}
        </button>
      </span>
      {error && (
        <p id={errorId} className="home-task-error" role="alert">
          {error}
        </p>
      )}
      <p className="home-task-hint">{t('task.replaces')}</p>
    </form>
  );
}

export function TaskStarts() {
  const t = useT();
  const [open, setOpen] = useState<TaskId | null>(null);
  const def = TASKS.find((d) => d.id === open);
  return (
    <section className="home-section" aria-label={t('task.heading')}>
      <h2 className="home-h">{t('task.heading')}</h2>
      <div className="home-tasks">
        {TASKS.map((d) => {
          const Icon = ICONS[d.icon] ?? BookOpen;
          return (
            <button key={d.id} type="button" className="home-task" aria-expanded={open === d.id} data-task={d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>
              <span className="home-kind" aria-hidden>
                <Icon size={15} />
              </span>
              <span className="home-task-text">
                <span className="home-task-title">{t(taskTitleKey(d.id))}</span>
                <span className="home-task-sub">{t(taskTextKey(d.id))}</span>
              </span>
            </button>
          );
        })}
      </div>
      {def && <TaskForm key={def.id} def={def} onCancel={() => setOpen(null)} />}
    </section>
  );
}
