/**
 * Preview of a workspace template: a schematic SVG of its arrangement, drawn from the same tree that
 * builds it (`model.ts`). A small window with its dock groups — tabs on top (the one in front marked),
 * a dot for panels linked in group A, and a sketch of what each panel shows (text, a chart, a list,
 * a slide …). A reader with split panes draws its panes, each with its edition. `detail` (the large
 * preview) adds icons and names. Colours come from the theme (`templates.css`).
 */
import type { ComponentType } from 'react';
import {
  BookOpen,
  BookText,
  ChartColumn,
  Compass,
  House,
  Languages,
  LayoutPanelTop,
  Library,
  ListOrdered,
  Mic,
  MonitorPlay,
  NotebookPen,
  NotebookTabs,
  PanelRight,
  Presentation,
  Search,
  type LucideProps,
} from 'lucide-react';
import type { LayoutNode } from '../../core/split/layoutTree';
import { parseSplit, MAIN, type SplitState } from '../../panels/reader/split/state';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { groupBoxes, type Box, type TemplateNode, type TemplatePanel } from './model';

export const PANEL_ICONS: Record<string, ComponentType<LucideProps>> = {
  home: House,
  reader: BookOpen,
  lexicon: Languages,
  search: Search,
  library: Library,
  work: BookText,
  guide: Compass,
  context: PanelRight,
  notes: NotebookPen,
  collections: ListOrdered,
  slides: Presentation,
  wordstudy: ChartColumn,
  sermon: Mic,
  prompter: MonitorPlay,
  preachinglog: NotebookTabs,
};

export function panelIcon(component: string): ComponentType<LucideProps> {
  return PANEL_ICONS[component] ?? LayoutPanelTop;
}

type Sketch = 'text' | 'chart' | 'list' | 'slide' | 'prompter' | 'home' | 'editor';

const SKETCH: Record<string, Sketch> = {
  home: 'home',
  wordstudy: 'chart',
  search: 'list',
  collections: 'list',
  preachinglog: 'list',
  library: 'list',
  bookmarks: 'list',
  history: 'list',
  plans: 'list',
  topics: 'list',
  persons: 'list',
  quotes: 'list',
  highlights: 'list',
  slides: 'slide',
  prompter: 'prompter',
  sermon: 'editor',
  notes: 'editor',
  study: 'editor',
};

/** A stable pseudo-random number in [0, 1) for a string and an index (line lengths, bar heights). */
function noise(seed: string, i: number): number {
  let h = 2166136261 ^ i;
  for (let k = 0; k < seed.length; k += 1) h = Math.imul(h ^ seed.charCodeAt(k), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

const r1 = (n: number) => Math.round(n * 100) / 100;

function Lines({ box, seed, step = 4.2, height = 1.5, from = 0, accentFirst = false }: { box: Box; seed: string; step?: number; height?: number; from?: number; accentFirst?: boolean }) {
  const n = Math.max(0, Math.floor((box.h - from) / step));
  return (
    <>
      {Array.from({ length: n }, (_, i) => {
        const w = i === 0 && accentFirst ? box.w * 0.42 : box.w * (0.58 + 0.4 * noise(seed, i));
        return <rect key={i} className={i === 0 && accentFirst ? 'tpl-line tpl-strong' : 'tpl-line'} x={r1(box.x)} y={r1(box.y + from + i * step)} width={r1(Math.max(2, w))} height={height} rx={height / 2} />;
      })}
    </>
  );
}

function paneBoxes(node: LayoutNode, box: Box, gap: number): { id: string; box: Box }[] {
  if (node.kind === 'pane') return [{ id: node.id, box }];
  const n = node.children.length;
  const sum = node.sizes.reduce((a, b) => a + b, 0) || 1;
  const along = (node.dir === 'row' ? box.w : box.h) - gap * (n - 1);
  let at = node.dir === 'row' ? box.x : box.y;
  return node.children.flatMap((c, i) => {
    const len = (along * (node.sizes[i] ?? 1 / n)) / sum;
    const b = node.dir === 'row' ? { x: at, y: box.y, w: len, h: box.h } : { x: box.x, y: at, w: box.w, h: len };
    at += len + gap;
    return paneBoxes(c, b, gap);
  });
}

function SplitSketch({ split, box, seed, detail, mainLabel }: { split: SplitState; box: Box; seed: string; detail: boolean; mainLabel: string }) {
  const t = useT();
  return (
    <>
      {paneBoxes(split.tree, box, 1.6).map(({ id, box: b }) => {
        const p = id === MAIN ? null : split.panes[id];
        const interlinear = p?.mode === 'interlinear';
        const label = id === MAIN ? mainLabel : `${p?.source ?? ''}${interlinear ? ` · ${t('templates.interlinear')}` : ''}`;
        const inner = { x: b.x + 1.6, y: b.y + (detail ? 6.2 : 2.6), w: b.w - 3.2, h: b.h - (detail ? 7.6 : 4) };
        return (
          <g key={id} className="tpl-pane-g">
            <rect className={`tpl-pane${id === MAIN ? ' tpl-pane-main' : ''}`} x={r1(b.x)} y={r1(b.y)} width={r1(b.w)} height={r1(b.h)} rx={1.6} />
            {detail && (
              <text className="tpl-pane-label" x={r1(b.x + 1.8)} y={r1(b.y + 4.3)}>
                {label}
              </text>
            )}
            {interlinear ? (
              Array.from({ length: Math.max(0, Math.floor(inner.h / 6.4)) }, (_, i) => (
                <g key={i}>
                  {Array.from({ length: Math.max(1, Math.floor(inner.w / 7)) }, (_, k) => {
                    const w = 3.2 + 2.4 * noise(`${seed}${id}`, i * 13 + k);
                    const x = inner.x + k * 7;
                    return x + w <= inner.x + inner.w ? (
                      <g key={k}>
                        <rect className="tpl-line tpl-accent" x={r1(x)} y={r1(inner.y + i * 6.4)} width={r1(w)} height={1.5} rx={0.75} />
                        <rect className="tpl-line" x={r1(x)} y={r1(inner.y + i * 6.4 + 2.4)} width={r1(w * 0.8)} height={1.1} rx={0.55} />
                      </g>
                    ) : null;
                  })}
                </g>
              ))
            ) : (
              <Lines box={inner} seed={`${seed}${id}`} step={3.4} height={1.3} />
            )}
          </g>
        );
      })}
    </>
  );
}

function Sketch({ p, box, seed, detail, mainLabel }: { p: TemplatePanel; box: Box; seed: string; detail: boolean; mainLabel: string }) {
  const split = p.component === 'reader' ? parseSplit(p.params?.split) : null;
  if (split) return <SplitSketch split={split} box={box} seed={seed} detail={detail} mainLabel={(p.params?.version as string | undefined) ?? mainLabel} />;
  switch (SKETCH[p.component] ?? 'text') {
    case 'home': {
      const cols = 3;
      const tw = (box.w - (cols - 1) * 2) / cols;
      const th = Math.min(7, (box.h - 9) / 2 - 1);
      return (
        <>
          <rect className="tpl-pill" x={r1(box.x + box.w * 0.15)} y={r1(box.y + 1)} width={r1(box.w * 0.7)} height={4} rx={2} />
          {th > 1.5 &&
            Array.from({ length: cols * 2 }, (_, i) => (
              <rect key={i} className="tpl-tile" x={r1(box.x + (i % cols) * (tw + 2))} y={r1(box.y + 8 + Math.floor(i / cols) * (th + 2))} width={r1(tw)} height={r1(th)} rx={1.4} />
            ))}
        </>
      );
    }
    case 'chart': {
      const n = Math.max(3, Math.min(9, Math.floor(box.w / 5)));
      const bw = (box.w - (n - 1) * 1.6) / n;
      return (
        <>
          <rect className="tpl-line tpl-strong" x={r1(box.x)} y={r1(box.y)} width={r1(box.w * 0.4)} height={1.6} rx={0.8} />
          {Array.from({ length: n }, (_, i) => {
            const h = (box.h - 5) * (0.25 + 0.75 * noise(seed, i));
            return <rect key={i} className="tpl-bar" x={r1(box.x + i * (bw + 1.6))} y={r1(box.y + box.h - h)} width={r1(bw)} height={r1(Math.max(1, h))} rx={0.8} />;
          })}
        </>
      );
    }
    case 'list': {
      const n = Math.max(1, Math.floor(box.h / 5));
      return (
        <>
          {Array.from({ length: n }, (_, i) => (
            <g key={i}>
              <rect className="tpl-dot" x={r1(box.x)} y={r1(box.y + i * 5)} width={2.6} height={2.6} rx={0.8} />
              <rect className="tpl-line" x={r1(box.x + 4.2)} y={r1(box.y + i * 5 + 0.6)} width={r1(Math.max(2, (box.w - 4.2) * (0.5 + 0.45 * noise(seed, i))))} height={1.4} rx={0.7} />
            </g>
          ))}
        </>
      );
    }
    case 'slide': {
      const w = Math.min(box.w, ((box.h - 6) * 16) / 9);
      const h = (w * 9) / 16;
      const x = box.x + (box.w - w) / 2;
      const strip = Math.min(4, (box.w - 4) / 4);
      return (
        <>
          <rect className="tpl-slide" x={r1(x)} y={r1(box.y)} width={r1(w)} height={r1(h)} rx={1.4} />
          <rect className="tpl-line tpl-on-slide" x={r1(x + w * 0.2)} y={r1(box.y + h * 0.38)} width={r1(w * 0.6)} height={1.6} rx={0.8} />
          <rect className="tpl-line tpl-on-slide" x={r1(x + w * 0.3)} y={r1(box.y + h * 0.58)} width={r1(w * 0.4)} height={1.2} rx={0.6} />
          {box.h - h > 4 &&
            Array.from({ length: 4 }, (_, i) => (
              <rect key={i} className={i === 0 ? 'tpl-thumbslide on' : 'tpl-thumbslide'} x={r1(box.x + i * (strip * 1.6 + 1))} y={r1(box.y + h + 2)} width={r1(strip * 1.6)} height={r1(strip)} rx={0.6} />
            ))}
        </>
      );
    }
    case 'prompter': {
      const n = Math.max(1, Math.floor(box.h / 5.2));
      return (
        <>
          <rect className="tpl-cue" x={r1(box.x)} y={r1(box.y)} width={1.4} height={r1(box.h)} rx={0.7} />
          {Array.from({ length: n }, (_, i) => (
            <rect key={i} className={i === 1 ? 'tpl-line tpl-accent' : 'tpl-line'} x={r1(box.x + 3.5)} y={r1(box.y + i * 5.2)} width={r1(Math.max(2, (box.w - 3.5) * (0.7 + 0.28 * noise(seed, i))))} height={2.4} rx={1.2} />
          ))}
        </>
      );
    }
    case 'editor':
      return (
        <>
          <rect className="tpl-line tpl-strong" x={r1(box.x)} y={r1(box.y)} width={r1(box.w * 0.5)} height={2.2} rx={1.1} />
          <Lines box={{ ...box, x: box.x + 2.5, w: box.w - 2.5 }} seed={seed} from={5} step={3.8} height={1.3} />
          <rect className="tpl-cue" x={r1(box.x)} y={r1(box.y + 5)} width={1} height={r1(Math.max(0, box.h - 5))} rx={0.5} />
        </>
      );
    default:
      return <Lines box={box} seed={seed} accentFirst />;
  }
}

/** viewBox of every preview (cards and the large preview scale it). */
export const VIEW = { w: 160, h: 100 } as const;

export interface ThumbnailProps {
  tree: TemplateNode;
  /** The large preview: icons, panel names and pane editions. */
  detail?: boolean;
  label: string;
  className?: string;
}

export function Thumbnail({ tree, detail = false, label, className }: ThumbnailProps) {
  const t = useT();
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const mainLabel = detail ? `${defaultVersion}` : '';
  const dock: Box = { x: 4, y: 10, w: VIEW.w - 8, h: VIEW.h - 14 };
  const groups = groupBoxes(tree, dock, 2.4);
  return (
    <svg className={`tpl-thumb${detail ? ' tpl-detail' : ''}${className ? ` ${className}` : ''}`} viewBox={`0 0 ${VIEW.w} ${VIEW.h}`} role="img" aria-label={label} preserveAspectRatio="xMidYMid meet">
      <rect className="tpl-window" x={0.5} y={0.5} width={VIEW.w - 1} height={VIEW.h - 1} rx={6} />
      <circle className="tpl-light" cx={6.5} cy={5.3} r={1.3} />
      <circle className="tpl-light" cx={10.7} cy={5.3} r={1.3} />
      <circle className="tpl-light" cx={14.9} cy={5.3} r={1.3} />
      <rect className="tpl-titlebar" x={VIEW.w / 2 - 18} y={4.1} width={36} height={2.4} rx={1.2} />
      {groups.map(({ group: g, box }, gi) => {
        const n = g.panels.length;
        const active = g.panels[g.active ?? 0] ?? g.panels[0]!;
        const tabW = Math.max(3, Math.min(detail ? 26 : 16, (box.w - 4 - (n - 1) * 1.4) / n));
        const linked = active.params?.group === 'A';
        const Icon = panelIcon(active.component);
        const body: Box = { x: box.x + 2.4, y: box.y + 7.2 + (detail ? 6 : 0), w: box.w - 4.8, h: box.h - 9.6 - (detail ? 6 : 0) };
        return (
          <g key={gi} className="tpl-group" style={{ ['--i' as string]: gi }}>
            <rect className="tpl-cell" x={r1(box.x)} y={r1(box.y)} width={r1(box.w)} height={r1(box.h)} rx={2.6} />
            {g.panels.map((p, i) => (
              <rect key={i} className={p === active ? 'tpl-tab on' : 'tpl-tab'} x={r1(box.x + 2 + i * (tabW + 1.4))} y={r1(box.y + 1.8)} width={r1(tabW)} height={3.2} rx={1.6} />
            ))}
            {linked && <circle className="tpl-link" cx={r1(box.x + box.w - 3.4)} cy={r1(box.y + 3.4)} r={1.3} />}
            {detail && (
              <g className="tpl-name">
                <Icon x={r1(box.x + 2.2)} y={r1(box.y + 7)} width={5} height={5} strokeWidth={2.2} aria-hidden />
                <text x={r1(box.x + 8.4)} y={r1(box.y + 10.9)}>
                  {t(`panel.${active.component}`)}
                </text>
              </g>
            )}
            {body.w > 3 && body.h > 2 && <Sketch p={active} box={body} seed={`${active.component}${gi}`} detail={detail} mainLabel={mainLabel || t('templates.mainEdition')} />}
          </g>
        );
      })}
    </svg>
  );
}
