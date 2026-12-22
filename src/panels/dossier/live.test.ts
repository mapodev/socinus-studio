/** A dispute dossier on air (package S7): its free index fields only. */
import { describe, expect, it } from 'vitest';
import { cleanRunItem } from '../../live/scene/model';
import { dossierEntry } from './live';

describe('dossier entries', () => {
  it('sends title, question and passage of John 1:1', () => {
    const e = dossierEntry('joh-1-1', 'en')!;
    expect(e).toMatchObject({ kind: 'dossier', dossierId: 'joh-1-1', reference: 'John 1:1' });
    expect(e.title.length).toBeGreaterThan(0);
    expect(e.question.length).toBeGreaterThan(0);
    expect(Object.keys(cleanRunItem(e)!).sort()).toEqual(['dossierId', 'id', 'kind', 'question', 'reference', 'title']);
  });

  it('sends nothing for an unknown dossier', () => {
    expect(dossierEntry('no-such-dossier', 'de')).toBeNull();
  });
});
