// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate, type UiLang } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import type { OwnPathInput, OwnTopicPath, StationInput, WorkLocator } from '../../ipc/api';
import type { PanelProps } from '../registry';
import { readingPassage } from '../plans/plans';
import { dossiers } from '../slides/dossiers';
import { TOPIC_PATHS } from './topics';

const calls: { fn: string; args: unknown[] }[] = [];

const OWN: OwnTopicPath = {
  id: 1,
  title: 'Mein Pfad',
  intro: 'Wozu dieser Weg?',
  origin: '',
  createdAt: 0,
  updatedAt: 0,
  stations: [
    { id: 10, kind: 'bible', range: [43_003_016, 43_003_016], work: null, target: '', title: 'Anfang', comment: 'Gott liebt die Welt.', question: 'Was heißt das für dich?' },
    { id: 11, kind: 'bible', range: [45_008_028, 45_008_028], work: null, target: '', title: '', comment: 'Alles dient zum Guten.', question: '' },
    { id: 12, kind: 'dossier', range: null, work: null, target: 'john-1-1', title: '', comment: '', question: '' },
  ],
};

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  inTauri: () => true,
  api: {
    listWorks: () => Promise.resolve([]),
    pdfOpen: (...args: unknown[]) => {
      calls.push({ fn: 'pdfOpen', args });
      return Promise.resolve();
    },
  },
  userApi: { listDocuments: () => Promise.resolve([]), listCollections: () => Promise.resolve([]) },
  locateApi: { works: (ls: WorkLocator[]) => Promise.resolve(ls.map((_, i) => ({ workId: 50, sectionId: 60, blockId: 70 + i, workTitle: 'Werk', workAuthor: 'Autor', sectionTitle: null }))) },
  topicPathsApi: {
    list: () => Promise.resolve([{ id: 1, title: OWN.title, intro: OWN.intro, origin: '', stationCount: 3, updatedAt: 0 }]),
    get: (id: number) => {
      calls.push({ fn: 'get', args: [id] });
      return Promise.resolve(OWN);
    },
    create: (input: OwnPathInput) => {
      calls.push({ fn: 'create', args: [input] });
      return Promise.resolve({ ...OWN, id: 1, title: input.title });
    },
    addStation: (pathId: number, station: StationInput) => {
      calls.push({ fn: 'addStation', args: [pathId, station] });
      return Promise.resolve(OWN);
    },
    updateStation: (...args: unknown[]) => {
      calls.push({ fn: 'updateStation', args });
      return Promise.resolve(OWN);
    },
    deleteStation: (...args: unknown[]) => {
      calls.push({ fn: 'deleteStation', args });
      return Promise.resolve(OWN);
    },
    reorder: (...args: unknown[]) => {
      calls.push({ fn: 'reorder', args });
      return Promise.resolve(OWN);
    },
    exportFile: (...args: unknown[]) => {
      calls.push({ fn: 'exportFile', args });
      return Promise.resolve('/tmp/Mein Pfad.szpath');
    },
    delete: (...args: unknown[]) => {
      calls.push({ fn: 'delete', args });
      return Promise.resolve();
    },
  },
}));

const { TopicsPanel } = await import('./TopicsPanel');

let current: Record<string, unknown> = {};

/** The panel with its params kept like dockview keeps them. */
function Harness({ initial }: { initial: Record<string, unknown> }) {
  const [params, setParams] = useState(initial);
  current = params;
  const props = { params, api: { updateParameters: (p: Record<string, unknown>) => setParams(p), id: 'p', title: 'x' } } as unknown as PanelProps;
  return createElement(TopicsPanel, props);
}

const tr = (lang: UiLang, key: string, vars?: Record<string, string | number>) => translate(lang, key, vars);

beforeEach(() => {
  calls.length = 0;
  useSettings.setState({ uiLang: 'de' });
});
afterEach(cleanup);

describe('topics panel: own paths', () => {
  it('lists own paths below the curated ones in DE, EN and PL', async () => {
    for (const lang of ['de', 'en', 'pl'] as const) {
      useSettings.setState({ uiLang: lang });
      render(createElement(Harness, { initial: {} }));
      expect(screen.getByRole('heading', { name: tr(lang, 'topics.own.heading') })).toBeTruthy();
      expect(await screen.findByText(OWN.title)).toBeTruthy();
      expect(screen.getByText(tr(lang, 'topics.own.new'))).toBeTruthy();
      expect(screen.getByText(tr(lang, 'topics.own.local'))).toBeTruthy();
      cleanup();
    }
  });

  it('walks a curated path: progress, next and back, the link group moves along', async () => {
    const path = TOPIC_PATHS[0]!;
    render(createElement(Harness, { initial: { pathId: path.id } }));
    fireEvent.click(await screen.findByRole('button', { name: tr('de', 'topics.own.walk') }));
    await screen.findByText(tr('de', 'topics.walk.progress', { n: 1, total: path.stations.length }));
    expect(useLinks.getState().passage.A).toEqual(readingPassage(path.stations[0]!.refs[0]!));
    expect(screen.getByText(path.stations[0]!.why.de)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'topics.walk.next') }));
    await screen.findByText(tr('de', 'topics.walk.progress', { n: 2, total: path.stations.length }));
    expect(useLinks.getState().passage.A).toEqual(readingPassage(path.stations[1]!.refs[0]!));
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('2');
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'topics.walk.prev') }));
    await screen.findByText(tr('de', 'topics.walk.progress', { n: 1, total: path.stations.length }));
    expect(useLinks.getState().passage.A).toEqual(readingPassage(path.stations[0]!.refs[0]!));
    // the last station ends the walk
    act(() => undefined);
    render(createElement(Harness, { initial: { pathId: path.id, step: path.stations.length - 1 } }));
    const finish = await screen.findByRole('button', { name: tr('de', 'topics.walk.finish') });
    fireEvent.click(finish);
    await waitFor(() => expect(current.step).toBeNull());
  });

  it('walks an own path in English with the commentary and the question', async () => {
    useSettings.setState({ uiLang: 'en' });
    render(createElement(Harness, { initial: { own: 1, step: 0 } }));
    await screen.findByText(tr('en', 'topics.walk.progress', { n: 1, total: 3 }));
    expect(await screen.findByText('Gott liebt die Welt.')).toBeTruthy();
    expect(await screen.findByText('Was heißt das für dich?')).toBeTruthy();
    expect(await screen.findByText(tr('en', 'topics.own.question'))).toBeTruthy();
    // The reader follows the station in an effect after the render: wait for it on a slow runner.
    await waitFor(() => expect(useLinks.getState().passage.A).toEqual(readingPassage([43_003_016, 43_003_016])));
    fireEvent.click(screen.getByRole('button', { name: tr('en', 'topics.walk.next') }));
    await screen.findByText(tr('en', 'topics.walk.progress', { n: 2, total: 3 }));
    await waitFor(() => expect(useLinks.getState().passage.A).toEqual(readingPassage([45_008_028, 45_008_028])));
  });

  it('duplicates a curated path to edit, with its work passages', async () => {
    useSettings.setState({ uiLang: 'pl' });
    const path = TOPIC_PATHS[0]!;
    render(createElement(Harness, { initial: { pathId: path.id } }));
    const dup = await screen.findByRole('button', { name: tr('pl', 'topics.own.duplicate') });
    await waitFor(() => expect((dup as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(dup);
    await waitFor(() => expect(calls.some((c) => c.fn === 'create')).toBe(true));
    const input = calls.find((c) => c.fn === 'create')!.args[0] as OwnPathInput;
    expect(input.origin).toBe(path.id);
    expect(input.title).toContain(tr('pl', 'topics.own.copySuffix'));
    expect(input.stations!.some((s) => s.kind === 'work' && s.work?.blockId === 70)).toBe(true);
    await waitFor(() => expect(current.own).toBe(1));
    expect(await screen.findByText(tr('pl', 'topics.own.duplicated', { title: input.title }))).toBeTruthy();
  });

  it('adds, edits, reorders and removes stations of an own path', async () => {
    render(createElement(Harness, { initial: { own: 1 } }));
    await screen.findByRole('heading', { name: OWN.title });
    // add a Bible passage typed in German
    fireEvent.change(screen.getByLabelText(tr('de', 'topics.own.passage')), { target: { value: 'Röm 5,8' } });
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'topics.own.add') }));
    await waitFor(() => expect(calls.find((c) => c.fn === 'addStation')?.args).toEqual([1, { kind: 'bible', range: [45_005_008, 45_005_008] }]));
    // an unknown passage is refused before any call
    fireEvent.change(screen.getByLabelText(tr('de', 'topics.own.passage')), { target: { value: 'xyz' } });
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'topics.own.add') }));
    expect(await screen.findByText(tr('de', 'topics.own.badPassage'))).toBeTruthy();
    // a dossier
    fireEvent.change(screen.getByLabelText(tr('de', 'topics.own.kindLabel')), { target: { value: 'dossier' } });
    const dossier = dossiers('de')[0]!.id;
    fireEvent.change(screen.getByLabelText(tr('de', 'topics.own.kind.dossier')), { target: { value: dossier } });
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'topics.own.add') }));
    await waitFor(() => expect(calls.filter((c) => c.fn === 'addStation').at(-1)?.args).toEqual([1, { kind: 'dossier', target: dossier }]));
    // move the first station down
    fireEvent.click(screen.getAllByRole('button', { name: tr('de', 'topics.own.down') })[0]!);
    await waitFor(() => expect(calls.find((c) => c.fn === 'reorder')?.args).toEqual([1, [11, 10, 12]]));
    // edit the commentary of the second station
    fireEvent.click(screen.getAllByRole('button', { name: tr('de', 'topics.own.editStation') })[1]!);
    fireEvent.change(screen.getByLabelText(tr('de', 'topics.own.comment')), { target: { value: 'Neu' } });
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'topics.own.save') }));
    await waitFor(() => expect(calls.find((c) => c.fn === 'updateStation')?.args).toEqual([11, { title: '', comment: 'Neu', question: '' }]));
    // remove the third
    fireEvent.click(screen.getAllByRole('button', { name: tr('de', 'topics.own.remove') })[2]!);
    await waitFor(() => expect(calls.find((c) => c.fn === 'deleteStation')?.args).toEqual([12]));
    // share as a file and print
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'topics.own.export') }));
    expect(await screen.findByText(tr('de', 'topics.own.exported', { path: '/tmp/Mein Pfad.szpath' }))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: tr('de', 'topics.own.print') }));
    await waitFor(() => expect(calls.some((c) => c.fn === 'pdfOpen')).toBe(true));
    const data = calls.find((c) => c.fn === 'pdfOpen')!.args[1] as { blocks: { text: string }[] };
    expect(data.blocks[0]!.text).toBe(OWN.title);
    expect(data.blocks.map((b) => b.text)).toContain('Frage zum Nachdenken: Was heißt das für dich?');
  });

  it('the palette action hands a station over; the user picks the path', async () => {
    render(createElement(Harness, { initial: { addStation: { kind: 'entity', target: 'book:43' }, nav: 1 } }));
    const bar = await screen.findByRole('group', { name: tr('de', 'topics.action.addHere') });
    expect(bar.textContent).toContain('Johannes');
    const select = within(bar).getByLabelText(tr('de', 'topics.own.heading'));
    await waitFor(() => expect(select.querySelectorAll('option').length).toBe(3));
    fireEvent.change(select, { target: { value: '1' } });
    fireEvent.click(screen.getAllByRole('button', { name: tr('de', 'topics.own.add') })[0]!);
    await waitFor(() => expect(calls.find((c) => c.fn === 'addStation')?.args).toEqual([1, { kind: 'entity', target: 'book:43' }]));
    await waitFor(() => expect(current).toMatchObject({ addStation: null, own: 1 }));
  });
});
