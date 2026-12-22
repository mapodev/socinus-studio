/**
 * Template files (PLAN-1.0.0 §4.2, PT2): a workspace template exported as a small JSON file and read
 * back by "Import template…". The file holds only an arrangement — splits with sizes, groups of
 * panels by kind — and a few parameters per panel that describe a workspace, never data of the user:
 *
 * ```json
 * { "format": "socinus-studio-template", "version": 1, "name": "Exegesis (mine)",
 *   "layout": { "kind": "split", "dir": "row", "sizes": [0.6, 0.4], "children": [
 *     { "kind": "group", "panels": [{ "component": "reader", "params": { "group": "A", "version": "KJV" } }] },
 *     { "kind": "group", "panels": [{ "component": "lexicon" }] } ] } }
 * ```
 *
 * Reading is strict: bounded size, depth and counts, no keys besides the ones above, panel kinds the
 * app knows (a template naming an unknown panel is refused), parameters from a fixed list (link group
 * A/B/C or none; a reader's edition code and split view). Nothing in a file is ever run or evaluated:
 * it becomes a dockview layout built by `toSerialized`, like a built-in template.
 */
import { parseSplit, type SplitState } from '../../panels/reader/split/state';
import { normalizeTree, templatePanels, type TemplateNode, type TemplatePanel } from './model';

export const TEMPLATE_FORMAT = 'socinus-studio-template';
export const TEMPLATE_VERSION = 1;
/** Largest template file read (also the cap of the Rust picker, `commands/templates.rs`). */
export const MAX_TEMPLATE_FILE_BYTES = 64 * 1024;
export const MAX_NAME_LENGTH = 80;
export const MAX_DEPTH = 6;
export const MAX_GROUPS = 16;
export const MAX_PANELS = 24;
export const MAX_TABS = 8;
export const MAX_CHILDREN = 8;

/** Why a file was refused (text key `templates.error.<code>`). */
export type TemplateFileError = 'size' | 'json' | 'format' | 'version' | 'name' | 'layout' | 'panel' | 'limits';

export class TemplateFileProblem extends Error {
  constructor(
    readonly code: TemplateFileError,
    /** The unknown panel kind for `panel`. */
    readonly detail?: string,
  ) {
    super(`template file: ${code}${detail ? ` (${detail})` : ''}`);
  }
}

/**
 * The text key for a failed import: a refused file (`TemplateFileProblem`) or an error of the open
 * dialog's read (`[template-size]`, `[template-json]`, `[template-io]` from `commands/templates.rs`);
 * null for anything else.
 */
export function templateErrorKey(e: unknown): string | null {
  if (e instanceof TemplateFileProblem) return `templates.error.${e.code}`;
  const m = /^\[template-(size|json|io)\]/.exec(e instanceof Error ? e.message : String(e));
  return m ? `templates.error.${m[1]}` : null;
}

const fail = (code: TemplateFileError, detail?: string): never => {
  throw new TemplateFileProblem(code, detail);
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Only the named keys, each optional unless `required`. */
function onlyKeys(o: Record<string, unknown>, allowed: readonly string[], code: TemplateFileError): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) fail(code);
}

/** A template name: trimmed, 1–80 characters, no control characters. Null when unusable. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > 0 && [...s].length <= MAX_NAME_LENGTH ? s : null;
}

const EDITION = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;
const LINK_GROUPS = ['A', 'B', 'C'] as const;

/** A split view state in its file form: tree and panes with source, mode and coupling (no own places). */
function splitForFile(s: SplitState): Record<string, unknown> {
  const panes: Record<string, unknown> = {};
  for (const [id, p] of Object.entries(s.panes)) panes[id] = { source: p.source, mode: p.mode, coupled: p.coupled };
  return { tree: s.tree, panes };
}

/**
 * The parameters of a panel a template keeps: the link group, and for a reader its edition and split
 * view. Everything else (documents, searches, places, one-time requests) is left out. `strict`
 * refuses a file whose parameters are not of that form instead of leaving them out.
 */
export function templateParams(component: string, raw: unknown, strict: boolean): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) return strict ? fail('layout') : undefined;
  if (strict) onlyKeys(raw, component === 'reader' ? ['group', 'version', 'split'] : ['group'], 'layout');
  const out: Record<string, unknown> = {};
  if ('group' in raw) {
    const g = raw.group;
    if (g === null || (typeof g === 'string' && (LINK_GROUPS as readonly string[]).includes(g))) out.group = g;
    else if (strict) fail('layout');
  }
  if (component === 'reader') {
    if ('version' in raw) {
      if (typeof raw.version === 'string' && EDITION.test(raw.version)) out.version = raw.version;
      else if (strict) fail('layout');
    }
    if ('split' in raw && raw.split != null) {
      if (strict) {
        if (!isObject(raw.split)) fail('layout');
        const sp = raw.split as Record<string, unknown>;
        onlyKeys(sp, ['tree', 'panes'], 'layout');
        if (sp.panes !== undefined) {
          if (!isObject(sp.panes)) fail('layout');
          for (const [id, v] of Object.entries(sp.panes as Record<string, unknown>)) {
            if (!/^p\d{1,3}$/.test(id) || !isObject(v)) fail('layout');
            const p = v as Record<string, unknown>;
            onlyKeys(p, ['source', 'mode', 'coupled'], 'layout');
            if (typeof p.source !== 'string' || !EDITION.test(p.source)) fail('layout');
            if (p.mode !== undefined && p.mode !== 'read' && p.mode !== 'interlinear') fail('layout');
            if (p.coupled !== undefined && typeof p.coupled !== 'boolean') fail('layout');
          }
        }
      }
      const s = parseSplit(raw.split);
      const declared = isObject((raw.split as Record<string, unknown>).panes) ? Object.keys((raw.split as Record<string, unknown>).panes as object).length : 0;
      // Strict: every pane of the file is one of the view (none dropped as broken or unplaced).
      if (s && Object.values(s.panes).every((p) => EDITION.test(p.source)) && (!strict || Object.keys(s.panes).length === declared)) out.split = splitForFile(s);
      else if (strict) fail('layout');
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The tree with each panel reduced to what a template keeps (`templateParams`). */
export function templateTree(tree: TemplateNode): TemplateNode {
  if (tree.kind === 'group') {
    return {
      ...tree,
      panels: tree.panels.map((p): TemplatePanel => {
        const params = templateParams(p.component, p.params, false);
        return params ? { component: p.component, params } : { component: p.component };
      }),
    };
  }
  return { ...tree, children: tree.children.map(templateTree) };
}

/**
 * The text of a template file for `tree` named `name`. `known`: the panel kinds of this app; the text
 * is read back as an import would (`parseTemplateFile`), so a workspace the import refuses (too many
 * tabs, panels or levels) throws that problem instead of becoming a file no one can import.
 */
export function templateFileText(name: string, tree: TemplateNode, known: ReadonlySet<string>): string {
  const n = normalizeTree(templateTree(tree));
  if (!n) throw new TemplateFileProblem('layout');
  // Four places, never 0 (a file with a zero size is refused): a sliver stays a sliver.
  const sizes = (node: TemplateNode): TemplateNode =>
    node.kind === 'group' ? node : { ...node, sizes: node.sizes.map((s) => Math.max(0.0001, Math.round(s * 10000) / 10000)), children: node.children.map(sizes) };
  const text = `${JSON.stringify({ format: TEMPLATE_FORMAT, version: TEMPLATE_VERSION, name: cleanName(name) ?? 'Template', layout: sizes(n) }, null, 2)}\n`;
  parseTemplateFile(text, known);
  return text;
}

export interface TemplateFile {
  name: string;
  tree: TemplateNode;
}

/**
 * Reads a template file (strict, see the module comment). `known`: the panel kinds of this app.
 * Throws `TemplateFileProblem` with the reason.
 */
export function parseTemplateFile(text: string, known: ReadonlySet<string>): TemplateFile {
  if (new TextEncoder().encode(text).length > MAX_TEMPLATE_FILE_BYTES) fail('size');
  let raw: unknown;
  try {
    // A byte order mark (editors on Windows write one) is not part of the JSON.
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return fail('json');
  }
  if (!isObject(raw)) return fail('format');
  if (raw.format !== TEMPLATE_FORMAT) fail('format');
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version)) fail('format');
  if ((raw.version as number) > TEMPLATE_VERSION || (raw.version as number) < 1) fail('version');
  onlyKeys(raw, ['format', 'version', 'name', 'layout'], 'format');
  const name = cleanName(raw.name) ?? fail('name');

  let groups = 0;
  let panels = 0;
  const node = (x: unknown, depth: number): TemplateNode => {
    if (depth > MAX_DEPTH) fail('limits');
    if (!isObject(x)) return fail('layout');
    if (x.kind === 'group') {
      onlyKeys(x, ['kind', 'panels', 'active'], 'layout');
      if (!Array.isArray(x.panels) || x.panels.length === 0) fail('layout');
      const list = x.panels as unknown[];
      if (list.length > MAX_TABS || ++groups > MAX_GROUPS) fail('limits');
      const out: TemplatePanel[] = list.map((p) => {
        if (!isObject(p)) return fail('layout');
        onlyKeys(p, ['component', 'params'], 'layout');
        if (typeof p.component !== 'string' || p.component.length === 0 || p.component.length > 40) fail('layout');
        const component = p.component as string;
        if (!known.has(component) || component === '__proto__') fail('panel', component.slice(0, 40));
        if (++panels > MAX_PANELS) fail('limits');
        const params = templateParams(component, p.params, true);
        return params ? { component, params } : { component };
      });
      if (x.active !== undefined && (typeof x.active !== 'number' || !Number.isInteger(x.active) || x.active < 0 || x.active >= out.length)) fail('layout');
      return { kind: 'group', panels: out, ...(typeof x.active === 'number' && x.active > 0 ? { active: x.active } : {}) };
    }
    if (x.kind === 'split') {
      onlyKeys(x, ['kind', 'dir', 'sizes', 'children'], 'layout');
      if (x.dir !== 'row' && x.dir !== 'column') fail('layout');
      if (!Array.isArray(x.children) || x.children.length < 1) fail('layout');
      const children = x.children as unknown[];
      if (children.length > MAX_CHILDREN) fail('limits');
      if (!Array.isArray(x.sizes) || x.sizes.length !== children.length) fail('layout');
      const sizes = (x.sizes as unknown[]).map((s) => (typeof s === 'number' && Number.isFinite(s) && s > 0 && s <= 1e6 ? s : fail('layout')));
      return { kind: 'split', dir: x.dir as 'row' | 'column', sizes, children: children.map((c) => node(c, depth + 1)) };
    }
    return fail('layout');
  };
  const tree = normalizeTree(node(raw.layout, 0));
  if (!tree || templatePanels(tree).length === 0) fail('layout');
  return { name, tree: tree! };
}

/** `name`, or `name (2)`, `name (3)` … — the first that is not in `taken`. */
export function uniqueName(name: string, taken: readonly string[]): string {
  const set = new Set(taken);
  if (!set.has(name)) return name;
  for (let n = 2; ; n += 1) {
    const suffix = ` (${n})`;
    const base = [...name].slice(0, MAX_NAME_LENGTH - suffix.length).join('');
    if (!set.has(`${base}${suffix}`)) return `${base}${suffix}`;
  }
}
