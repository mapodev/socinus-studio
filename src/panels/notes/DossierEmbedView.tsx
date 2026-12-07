/**
 * Node view of an embedded dispute dossier (a saved rebuttal, ADR 0002). The document holds only
 * the dossier id and language; the text is resolved here for display (dossier read throttle in
 * Rust), cannot be selected or copied, and is never written back into the document.
 */
import { useEffect, useState, type SyntheticEvent } from 'react';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { dossierApi, type DossierEmbed } from '../../ipc/dossier';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { termLabel } from '../dossier/terms';
import '../dossier/texts';
import '../rebuttal/texts';

const block = (e: SyntheticEvent) => e.preventDefault();

export function DossierEmbedView({ node, selected }: ReactNodeViewProps) {
  const t = useT();
  const id = node.attrs.dossierId as string | null;
  const lang = (node.attrs.lang as string | null) ?? 'en';
  const [embed, setEmbed] = useState<DossierEmbed | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    dossierApi
      .embeds([{ id, lang }], 'display')
      .then(([e]) => {
        if (!alive || !e) return;
        setEmbed(e);
        setError(e.error === 'missing' ? t('notes.dossierMissing') : e.error ? errorText(e.error, t) : null);
      })
      .catch((e: unknown) => alive && setError(errorText(e, t)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, lang]);

  if (!id) return <NodeViewWrapper className="verse-embed broken" />;
  const reading = embed?.socinian;
  return (
    <NodeViewWrapper
      className={`verse-embed dossier-embed protected${selected ? ' selected' : ''}`}
      data-drag-handle
      onCopy={block}
      onCut={block}
      onContextMenu={block}
    >
      <div className="verse-embed-ref">
        <span>{embed?.title ?? id}</span>
        {embed?.label && <span className="verse-embed-source">{embed.label}</span>}
      </div>
      <div className="verse-embed-text" contentEditable={false}>
        {error ? (
          <span className="error">{error}</span>
        ) : !embed ? (
          <span className="muted">{t('notes.loading')}</span>
        ) : (
          <>
            {embed.common && (
              <p className="dossier-embed-part">
                <strong>{t('rebuttal.received')}:</strong> {embed.common}
              </p>
            )}
            {reading && (
              <>
                <p className="dossier-embed-part">
                  <strong>{t('rebuttal.socinian')}:</strong> {reading.summary}
                </p>
                {reading.arguments.length > 0 && (
                  <ul className="dossier-embed-list">
                    {reading.arguments.map((a, i) => (
                      <li key={i}>
                        <strong>{t(`dossier.kind.${a.kind}`)}:</strong> {a.text}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {embed.terms.length > 0 && (
              <ul className="dossier-embed-list">
                {embed.terms.map((k) => (
                  <li key={`${k.testament}${k.strong}`}>
                    {termLabel(k)}
                    {k.note && <span className="verse-embed-source"> — {k.note}</span>}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      <div className="verse-embed-hint">{t('notes.embedProtected')}</div>
    </NodeViewWrapper>
  );
}
