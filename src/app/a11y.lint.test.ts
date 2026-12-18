/**
 * Lightweight accessibility lint over all TSX files (the repo has no ESLint setup; this covers the
 * parts of eslint-plugin-jsx-a11y that matter here). Uses the TSX parser that ships with Vite.
 *
 * Rules:
 * - icon-only buttons need an accessible name (`aria-label` / `aria-labelledby`);
 * - `aria-label`, `title`, `placeholder` and `alt` texts come from `t()`, never literals (i18n);
 * - mouse handlers on static elements need a role, a tab stop and a key handler;
 * - `role="button"`-like elements need a tab stop; no positive `tabIndex`;
 * - images need `alt`; form fields need a label.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'rolldown/parseAst';
import { describe, expect, it } from 'vitest';
import { timingScale } from '../testing/budget';

const SRC = fileURLToPath(new URL('..', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return name.endsWith('.tsx') && !name.endsWith('.test.tsx') ? [p] : [];
  });
}

// Minimal ESTree/JSX shapes (only what the rules read).
interface Node {
  type: string;
  start: number;
  [k: string]: unknown;
}
interface Attr extends Node {
  type: 'JSXAttribute';
  name: { name: string };
  value: Node | null;
}
interface Element extends Node {
  type: 'JSXElement';
  openingElement: { name: Node & { name?: string }; attributes: Node[] };
  children: Node[];
}

const INTERACTIVE = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary', 'option', 'label']);
const STATIC = new Set(['div', 'span', 'li', 'ul', 'p', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'g', 'svg', 'path', 'rect', 'circle', 'text', 'td', 'tr', 'img', 'h1', 'h2', 'h3', 'h4', 'mark', 'em', 'strong', 'sup', 'small', 'figure', 'dt', 'dd', 'ol', 'table']);
/** Roles that are their own tab stop. */
const WIDGET_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'textbox', 'searchbox', 'combobox']);
/** Items of composite widgets: focus is managed by the container (roving tabindex or aria-activedescendant). */
const COMPOSITE_ITEMS = new Set(['option', 'treeitem', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'row', 'gridcell']);
const TEXT_ATTRS = ['aria-label', 'title', 'placeholder', 'alt', 'aria-placeholder', 'aria-roledescription', 'aria-valuetext'];

function tagName(el: Element): string {
  const n = el.openingElement.name;
  return n.type === 'JSXIdentifier' ? (n.name ?? '') : '';
}

function attrs(el: Element): { map: Map<string, Attr>; spread: boolean } {
  const map = new Map<string, Attr>();
  let spread = false;
  for (const a of el.openingElement.attributes) {
    if (a.type === 'JSXSpreadAttribute') spread = true;
    else if (a.type === 'JSXAttribute') map.set((a as Attr).name.name, a as Attr);
  }
  return { map, spread };
}

function literal(a: Attr | undefined): string | null {
  if (!a?.value) return null;
  if (a.value.type === 'Literal') return String(a.value.value);
  if (a.value.type === 'JSXExpressionContainer') {
    const e = a.value.expression as Node;
    if (e.type === 'Literal' && typeof e.value === 'string') return e.value;
    if (e.type === 'TemplateLiteral' && (e.expressions as Node[]).length === 0) return ((e.quasis as { value: { cooked: string } }[])[0]?.value.cooked) ?? '';
  }
  return null;
}

/** True when the element renders text a screen reader can use as its name. */
function hasText(nodes: Node[]): boolean {
  return nodes.some((c) => {
    if (c.type === 'JSXText') return String(c.value).trim() !== '';
    if (c.type === 'JSXExpressionContainer') return (c.expression as Node).type !== 'JSXEmptyExpression';
    if (c.type === 'JSXFragment') return hasText(c.children as Node[]);
    if (c.type === 'JSXElement') {
      const el = c as Element;
      const name = tagName(el);
      if (ICONS.has(name) || name === 'svg') return false;
      if (/^[A-Z]/.test(name) || el.openingElement.name.type !== 'JSXIdentifier') return true; // components may render text
      return hasText(el.children) || attrs(el).map.has('aria-label');
    }
    return false;
  });
}

/** Lucide icon components imported in the file being checked. */
let ICONS = new Set<string>();

/**
 * Visits every node with its ancestors. `parents` is one stack for the whole walk (valid only during
 * the `visit` call): a copy per node made the walk over all files ten times slower.
 */
function walk(node: unknown, visit: (n: Node, parents: readonly Node[]) => void, parents: Node[] = []): void {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit, parents);
    return;
  }
  if (!node || typeof node !== 'object' || typeof (node as Node).type !== 'string') return;
  const n = node as Node;
  visit(n, parents);
  parents.push(n);
  for (const [k, v] of Object.entries(n)) if (k !== 'type' && v && typeof v === 'object') walk(v, visit, parents);
  parents.pop();
}

function lint(text: string, rel: string): string[] {
  const ast = parseAst(text, { lang: 'tsx' }, rel);
  ICONS = new Set();
  for (const s of ast.body as unknown as Node[]) {
    if (s.type === 'ImportDeclaration' && (s.source as { value: string }).value === 'lucide-react') {
      for (const sp of s.specifiers as { local: { name: string } }[]) ICONS.add(sp.local.name);
    }
  }
  const line = (pos: number) => text.slice(0, pos).split('\n').length;
  const out: string[] = [];
  const report = (n: Node, msg: string) => {
    if (!/a11y-ignore/.test(text.split('\n')[line(n.start) - 1] ?? '') && !/a11y-ignore/.test(text.split('\n')[line(n.start) - 2] ?? '')) out.push(`${rel}:${line(n.start)} ${msg}`);
  };

  walk(ast, (n, parents) => {
    if (n.type !== 'JSXElement') return;
    const el = n as Element;
    const name = tagName(el);
    const { map, spread } = attrs(el);
    const has = (k: string) => map.has(k);
    const named = has('aria-label') || has('aria-labelledby');

    for (const k of TEXT_ATTRS) {
      const v = literal(map.get(k));
      // Names must be translated; a bare symbol ("×") is no name either.
      if (v != null && (/\p{L}{2,}/u.test(v) || (k === 'aria-label' && v.trim() !== ''))) report(n, `literal ${k}="${v}" (use t())`);
    }

    if (name === 'button' && !named && !spread && !hasText(el.children)) report(n, 'icon-only <button> without aria-label');

    const roleAttr = map.get('role');
    const role = literal(roleAttr) ?? (roleAttr ? 'option' : null); // a computed role is a composite item (menu bar)
    const tab = map.get('tabIndex');
    const tabLit = tab?.value?.type === 'JSXExpressionContainer' ? (tab.value.expression as Node) : null;
    if (tabLit?.type === 'Literal' && Number(tabLit.value) > 0) report(n, 'positive tabIndex');

    const mouse = has('onClick') || has('onMouseDown') || has('onDoubleClick');
    if (mouse && STATIC.has(name) && !spread) {
      const keyed = has('onKeyDown') || has('onKeyUp') || has('onKeyPress');
      if (!role) report(n, `<${name}> with mouse handler but no role`);
      else if (COMPOSITE_ITEMS.has(role)) {
        /* focus managed by the container */
      }
      else if (WIDGET_ROLES.has(role) && (!keyed || !tab)) report(n, `<${name} role="${role}"> needs tabIndex and a key handler`);
    }
    if (role && WIDGET_ROLES.has(role) && !INTERACTIVE.has(name) && !tab && !spread && STATIC.has(name)) report(n, `role="${role}" without tabIndex`);

    if (name === 'img' && !has('alt') && !spread) report(n, '<img> without alt');

    if ((name === 'input' || name === 'select' || name === 'textarea') && !spread) {
      const type = literal(map.get('type'));
      if (type === 'hidden' || type === 'file') return;
      const inLabel = parents.some((p) => p.type === 'JSXElement' && tagName(p as Element) === 'label');
      if (!named && !inLabel && !has('id')) report(n, `<${name}> without label`);
    }
  });
  return out;
}

describe('a11y lint (JSX)', () => {
  const files = sources(SRC);

  it('parses every TSX file', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  // Parses and walks every TSX file: about 4 ms a file alone on a desktop, several times that on the
  // slowest runner under the parallel run; the time limit grows with the files (× the timing scale).
  it('finds no violations', { timeout: Math.max(5_000, files.length * 50) * timingScale() }, () => {
    expect(files.flatMap((p) => lint(readFileSync(p, 'utf8'), relative(SRC, p)))).toEqual([]);
  });

  it('catches the violations it is meant to catch', () => {
    const fixture = [
      "import { X } from 'lucide-react';",
      'export const A = () => (<div>',
      '  <button onClick={f}><X size={16} /></button>',
      '  <span onClick={f}>x</span>',
      '  <button aria-label="Close">x</button>',
      '  <input value={v} />',
      '  <img src={s} />',
      '  <div role="button" onClick={f}>y</div>',
      '  <a tabIndex={2}>z</a>',
      '  <button aria-label={t(\'ok\')}><X /></button>',
      '  <label>Name <input value={v} /></label>',
      '  {/* a11y-ignore: decorative */}',
      '  <span onClick={f}>ignored</span>',
      '</div>);',
    ].join('\n');
    expect(lint(fixture, 'fixture.tsx')).toEqual([
      'fixture.tsx:3 icon-only <button> without aria-label',
      'fixture.tsx:4 <span> with mouse handler but no role',
      'fixture.tsx:5 literal aria-label="Close" (use t())',
      'fixture.tsx:6 <input> without label',
      'fixture.tsx:7 <img> without alt',
      'fixture.tsx:8 <div role="button"> needs tabIndex and a key handler',
      'fixture.tsx:8 role="button" without tabIndex',
      'fixture.tsx:9 positive tabIndex',
    ]);
  });
});
