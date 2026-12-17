/**
 * Chains (feature A1, Thompson-style chain references) in the cross-references panel: the list (new,
 * import), and one chain to edit — title and introduction, its passages in order with a note each,
 * move up/down, remove, append the current passage or a typed one, walk from the first passage,
 * export as a `.szchain` file, delete. Every change is one undo step (Rust side).
 */
import { useEffect, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, FileDown, FileUp, Footprints, Plus, Trash2 } from 'lucide-react';
import { crosslinksApi, CROSSLINK_LIMITS, type CanonPair, type Chain, type ChainMember } from '../../ipc/api';
import { refLabel } from '../../panels/work/refs';
import { trackSave } from '../autosave';
import { confirmPart, confirmStep } from '../confirm';
import { useT } from '../i18n';
import { useSettings, type LinkGroup } from '../store';
import { errorText, useUserData } from '../userData';
import { moved, parseTarget } from './model';
import { goTo } from './OwnLinks';
import './texts';
import './crosslinks.css';

type Say = (text: string, error?: boolean) => void;

export function ChainsView({ current, group, chainId, onOpen }: { current: CanonPair; group: LinkGroup | null; chainId: number | null; onOpen: (id: number | null) => void }) {
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const say: Say = (text, error) => setMessage({ text, error });
  return (
    <div className="ch-view">
      {message && (
        <p className={message.error ? 'error' : 'ch-message'} role={message.error ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}
      {chainId == null ? <ChainList onOpen={onOpen} say={say} /> : <ChainEditor id={chainId} current={current} group={group} onBack={() => onOpen(null)} say={say} />}
    </div>
  );
}

function ChainList({ onOpen, say }: { onOpen: (id: number) => void; say: Say }) {
  const t = useT();
  const chains = useUserData(() => crosslinksApi.chains(), ['crosslinks'], []);
  const [title, setTitle] = useState('');
  const create = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    crosslinksApi.createChain({ title: title.trim() }).then(
      (c) => {
        setTitle('');
        onOpen(c.id);
      },
      (err: unknown) => say(errorText(err, t), true),
    );
  };
  const importFile = () =>
    crosslinksApi.importChain().then(
      (c) => {
        if (!c) return;
        say(t('chain.imported', { title: c.title }));
        onOpen(c.id);
      },
      (err: unknown) => say(errorText(err, t), true),
    );
  const list = chains.data ?? [];
  return (
    <>
      <form className="ch-bar ch-new" onSubmit={create}>
        <input value={title} maxLength={CROSSLINK_LIMITS.title} placeholder={t('chain.newTitle')} aria-label={t('chain.newTitle')} onChange={(e) => setTitle(e.target.value)} />
        <button type="submit" disabled={!title.trim()}>
          <Plus size={13} aria-hidden /> {t('chain.create')}
        </button>
        <button type="button" className="ch-import" onClick={() => void importFile()}>
          <FileUp size={13} aria-hidden /> {t('chain.import')}
        </button>
      </form>
      {chains.data && list.length === 0 && <p className="xl-empty">{t('chain.empty')}</p>}
      <ul className="ch-list">
        {list.map((c) => (
          <li key={c.id} data-chain={c.id}>
            <button type="button" onClick={() => onOpen(c.id)}>
              {c.title}
              <span className="ch-count">{t('chain.count', { n: c.memberCount })}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function MemberRow({ m, index, count, onMove, onRemove, onNote, onGo }: { m: ChainMember; index: number; count: number; onMove: (d: -1 | 1) => void; onRemove: () => void; onNote: (note: string) => void; onGo: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [note, setNote] = useState(m.note);
  useEffect(() => setNote(m.note), [m.note]);
  return (
    <li className="ch-member" data-member={m.id}>
      <div className="ch-member-main">
        <button type="button" className="xl-ref" onClick={onGo}>
          {refLabel(m.range[0], m.range[1], lang)}
        </button>
        <textarea
          className="ch-note"
          rows={1}
          value={note}
          maxLength={CROSSLINK_LIMITS.note}
          placeholder={t('chain.memberNote')}
          aria-label={t('chain.memberNote')}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => note.trim() !== m.note && onNote(note)}
        />
      </div>
      <span className="ch-member-tools">
        <button type="button" className="icon-btn ch-up" aria-label={t('chain.up')} title={t('chain.up')} disabled={index === 0} onClick={() => onMove(-1)}>
          <ArrowUp size={13} />
        </button>
        <button type="button" className="icon-btn ch-down" aria-label={t('chain.down')} title={t('chain.down')} disabled={index + 1 >= count} onClick={() => onMove(1)}>
          <ArrowDown size={13} />
        </button>
        <button type="button" className="icon-btn ch-remove" aria-label={t('chain.remove')} title={t('chain.remove')} onClick={onRemove}>
          <Trash2 size={13} />
        </button>
      </span>
    </li>
  );
}

function ChainEditor({ id, current, group, onBack, say }: { id: number; current: CanonPair; group: LinkGroup | null; onBack: () => void; say: Say }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const res = useUserData(() => crosslinksApi.chain(id), ['crosslinks'], [id]);
  const chain: Chain | null = res.data ?? null;
  const [title, setTitle] = useState('');
  const [intro, setIntro] = useState('');
  const [typed, setTyped] = useState('');
  useEffect(() => {
    if (!chain) return;
    setTitle(chain.title);
    setIntro(chain.intro);
  }, [chain?.title, chain?.intro]); // eslint-disable-line react-hooks/exhaustive-deps -- the stored text, not every reload
  const fail = (e: unknown) => say(errorText(e, t), true);
  if (res.error && !chain) return <p className="error">{errorText(res.error, t)}</p>;
  if (!chain) return null;

  const ids = chain.members.map((m) => m.id);
  const add = (range: CanonPair) => crosslinksApi.addMember(id, { range }).catch(fail);
  const addTyped = (e: FormEvent) => {
    e.preventDefault();
    const pair = parseTarget(typed, lang);
    if (!pair) return say(t('xlink.badTarget'), true);
    void add(pair).then(() => setTyped(''));
  };
  const remove = async () => {
    if (!(await confirmStep(t('chain.deleteConfirm', { title: confirmPart(chain.title) })))) return;
    crosslinksApi.deleteChain(id).then(onBack, fail);
  };
  const exportFile = () =>
    crosslinksApi.exportChain(id).then((path) => path && say(t('chain.exported', { path })), fail);

  return (
    <>
      <div className="ch-bar">
        <button type="button" className="ch-back" onClick={onBack}>
          <ArrowLeft size={13} aria-hidden /> {t('chain.back')}
        </button>
      </div>
      <form
        className="ch-edit"
        onSubmit={(e) => {
          e.preventDefault();
          crosslinksApi.updateChain(id, title, intro).catch(fail);
        }}
      >
        <input className="ch-title" value={title} maxLength={CROSSLINK_LIMITS.title} aria-label={t('chain.newTitle')} onChange={(e) => setTitle(e.target.value)} />
        <textarea className="ch-intro" rows={2} value={intro} maxLength={CROSSLINK_LIMITS.intro} placeholder={t('chain.intro')} aria-label={t('chain.intro')} onChange={(e) => setIntro(e.target.value)} />
        <div className="ch-actions">
          <button type="submit" disabled={!title.trim() || (title.trim() === chain.title && intro.trim() === chain.intro)}>
            {t('chain.saveText')}
          </button>
        </div>
      </form>
      <ol className="ch-members">
        {chain.members.map((m, i) => (
          <MemberRow
            key={m.id}
            m={m}
            index={i}
            count={chain.members.length}
            onGo={() => goTo(group, m.range, id)}
            onMove={(d) => void crosslinksApi.reorder(id, moved(ids, i, d)).catch(fail)}
            onRemove={() => void crosslinksApi.deleteMember(m.id).catch(fail)}
            onNote={(note) => void trackSave(crosslinksApi.updateMember(m.id, { range: m.range, note: note.trim() })).catch(fail)}
          />
        ))}
      </ol>
      <div className="ch-actions">
        <button type="button" className="ch-add-here" onClick={() => void add(current)}>
          <Plus size={13} aria-hidden /> {t('chain.addHere')} ({refLabel(current[0], current[1], lang)})
        </button>
      </div>
      <form className="ch-bar ch-add" onSubmit={addTyped}>
        <input value={typed} placeholder={t('chain.addHint')} aria-label={t('chain.addTyped')} onChange={(e) => setTyped(e.target.value)} />
        <button type="submit" disabled={!typed.trim()}>
          {t('chain.addTyped')}
        </button>
      </form>
      <div className="ch-actions">
        <button type="button" className="ch-walk" disabled={chain.members.length === 0} onClick={() => chain.members[0] && goTo(group, chain.members[0].range, id)}>
          <Footprints size={13} aria-hidden /> {t('chain.walk')}
        </button>
        <button type="button" className="ch-export" onClick={() => void exportFile()}>
          <FileDown size={13} aria-hidden /> {t('chain.export')}
        </button>
        <button type="button" className="ch-delete" onClick={() => void remove()}>
          <Trash2 size={13} aria-hidden /> {t('chain.delete')}
        </button>
      </div>
    </>
  );
}
