// @vitest-environment happy-dom
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { InlineText } from './WorkText';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const handlers = { onRef: () => {}, onFootnote: () => {}, onGlossary: () => {}, onLink: () => {} } as never;
const show = async (text: string, marks: { kind: string; start: number; end: number }[]) => {
  const host = document.body.appendChild(document.createElement('div'));
  await act(async () => createRoot(host).render(<InlineText text={text} marks={marks as never} refs={[]} handlers={handlers} />));
  return host;
};
const visible = (host: HTMLElement) => {
  const copy = host.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[hidden]').forEach((el) => el.remove());
  return copy.textContent;
};

describe('InlineText', () => {
  afterEach(() => document.body.replaceChildren());

  it('hides the rest of a cover picture and keeps it for text positions', async () => {
    const text = 'image\nRacovian Catechism\nRaków 1605';
    const host = await show(text, [{ kind: 'fett', start: 6, end: 24 }]);
    expect(visible(host)).toBe('Racovian Catechism\nRaków 1605');
    expect(host.textContent).toBe(text);
  });

  it('shows the word itself everywhere else', async () => {
    const text = 'image of the invisible God';
    expect(visible(await show(text, []))).toBe(text);
  });
});
