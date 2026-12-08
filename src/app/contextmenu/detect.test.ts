// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { detectTarget } from './detect';

/** The markup of the reader views (ChapterView, InterlinearView, ParallelView) in short. */
function reader(): HTMLElement {
  const root = document.createElement('div');
  root.className = 'rd-scroll';
  root.innerHTML = `
    <article data-ctx="chapter" class="rd-page">
      <h1 class="rd-title">John 3</h1>
      <div class="rd-heading"><span id="heading">Jesus and Nicodemus</span></div>
      <p class="rd-text">
        <span data-ctx="verse" data-verse="16" data-canon="43003016" class="rd-verse">
          <button class="rd-vnum" id="vnum">16</button>
          For <span data-ctx="word" data-tok="2" class="w linked" id="god">God</span> so
          <span data-ctx="word" data-tok="4" class="w"><span class="red" id="inner">loved</span></span>
          <span id="plain">the world</span>
        </span>
      </p>
    </article>
    <div data-ctx="chapter" class="rd-parallel">
      <div class="rd-par-cell" data-version="RNT1630">
        <span data-ctx="verse" data-verse="5" data-canon="43003005" class="rd-par-verse"><b id="par">Text</b></span>
      </div>
    </div>`;
  document.body.appendChild(root);
  return root;
}

const $ = (id: string) => document.getElementById(id)!;

afterEach(() => {
  document.body.innerHTML = '';
});

describe('context menu target detection', () => {
  it('a word wins over its verse and carries token, verse and canon', () => {
    const root = reader();
    expect(detectTarget($('god'), root)).toMatchObject({ kind: 'word', token: 2, verse: 16, canon: 43003016, version: null });
    // An inner span (red letters, italics) still belongs to the word.
    expect(detectTarget($('inner'), root)).toMatchObject({ kind: 'word', token: 4, verse: 16 });
    // A text node as event target.
    expect(detectTarget($('god').firstChild, root)).toMatchObject({ kind: 'word', token: 2 });
  });

  it('verse number, untagged text and buttons inside a verse give the verse', () => {
    const root = reader();
    for (const id of ['vnum', 'plain']) {
      const hit = detectTarget($(id), root);
      expect(hit).toMatchObject({ kind: 'verse', verse: 16, canon: 43003016, token: null });
      expect(hit?.verseEl).toBe(hit?.el);
    }
  });

  it('title, headings and empty page area give the chapter', () => {
    const root = reader();
    expect(detectTarget(root.querySelector('.rd-title'), root)?.kind).toBe('chapter');
    expect(detectTarget($('heading'), root)?.kind).toBe('chapter');
    expect(detectTarget(root.querySelector('.rd-page'), root)?.kind).toBe('chapter');
  });

  it('parallel columns name their edition', () => {
    const root = reader();
    expect(detectTarget($('par'), root)).toMatchObject({ kind: 'verse', verse: 5, canon: 43003005, version: 'RNT1630' });
  });

  it('nothing outside the marked parts, and nothing beyond the boundary', () => {
    const root = reader();
    expect(detectTarget(root, root)).toBeNull();
    const outer = document.createElement('div');
    outer.dataset.ctx = 'chapter';
    const inner = document.createElement('div');
    outer.appendChild(inner);
    document.body.appendChild(outer);
    expect(detectTarget(inner, inner)).toBeNull();
    expect(detectTarget(inner, outer)?.kind).toBe('chapter');
    expect(detectTarget(null, root)).toBeNull();
  });

  it('a word outside a verse is not a target', () => {
    const root = document.createElement('div');
    root.innerHTML = '<span data-ctx="word" data-tok="1" id="lonely">x</span>';
    document.body.appendChild(root);
    expect(detectTarget($('lonely'), root)).toBeNull();
  });
});
