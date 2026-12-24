/**
 * A drawn sketch of a scene in one canvas format (package N): backgrounds in their colours, texts
 * in their size and colour, cameras, windows and the verse layers as labelled boxes, and in 9:16
 * the parts the vertical-video apps cover. Used by the template galleries; nothing is decoded or
 * captured for it.
 */
import { useId } from 'react';
import { useT } from '../../app/i18n';
import { COUNTDOWN_MARK, type CanvasFormat, type ColourSource, type Scene, type Source, type TextSource } from '../scene/model';
import { coveredInsets, defaultZones } from '../content/safe';
import { screenRole } from '../templates/scenes';

type T = (key: string, vars?: Record<string, string | number>) => string;

/** Lines of a text as wrapped in a box `w` wide (an estimate: half a font size per character). */
function linesOf(source: TextSource, w: number, h: number): string[] {
  const text = source.text.replaceAll(COUNTDOWN_MARK, source.countdown?.mode === 'until' ? source.countdown.at : '5:00');
  const perLine = Math.max(1, Math.floor(w / (source.size * (source.font === 'mono' ? 0.62 : 0.52))));
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let cur = '';
    for (const word of para.split(/\s+/)) {
      if (cur && (cur + ' ' + word).length > perLine && source.wrap) {
        out.push(cur);
        cur = word;
      } else cur = cur ? `${cur} ${word}` : word;
    }
    out.push(cur);
  }
  return out.slice(0, Math.max(1, Math.floor(h / (source.size * 1.25))));
}

const FONT: Record<TextSource['font'], string> = { display: 'var(--font-display)', text: 'var(--font-text)', small: 'var(--font-small)', hebrew: 'var(--font-hebrew)', mono: 'var(--font-mono)' };

function Paint({ source, x, y, w, h, gradient, t }: { source: Source; x: number; y: number; w: number; h: number; gradient: string; t: T }) {
  const label = (text: string, fill: string, stroke: string, textFill: string) => (
    <g>
      <rect x={x} y={y} width={w} height={h} fill={fill} stroke={stroke} strokeWidth={Math.max(2, Math.min(w, h) * 0.01)} />
      <text x={x + w / 2} y={y + h / 2} fill={textFill} fontSize={Math.max(18, Math.min(h * 0.16, w * 0.08))} fontFamily="var(--font-small)" textAnchor="middle" dominantBaseline="middle">
        {text}
      </text>
    </g>
  );
  switch (source.kind) {
    case 'colour':
      return <rect x={x} y={y} width={w} height={h} fill={source.colour2 ? `url(#${gradient})` : source.colour} />;
    case 'camera':
      return label(source.name || t('live.kind.camera'), '#3b4250', '#6b7587', '#e7ebf2');
    case 'screen': {
      const role = screenRole(source.id);
      return label(source.name || t('live.kind.screen'), role === 'chat' ? '#1f1a33' : '#141b2b', '#4f5d7a', '#c9d3e6');
    }
    case 'verse':
      return source.layout === 'lowerThird'
        ? label(t('live.templates.preview.verse'), '#141414e6', '#c8a25a', '#f4efe4')
        : label(t('live.templates.preview.verse'), '#f4efe4', '#c8a25a', '#2b2418');
    case 'text': {
      const lines = linesOf(source, w, h);
      const lh = source.size * 1.25;
      const top = y + (h - lh * lines.length) / 2 + lh / 2;
      const anchor = source.align === 'centre' ? 'middle' : source.align === 'end' ? 'end' : 'start';
      const tx = source.align === 'centre' ? x + w / 2 : source.align === 'end' ? x + w - source.size * 0.3 : x + source.size * 0.3;
      return (
        <g>
          {source.background ? <rect x={x} y={y} width={w} height={h} fill={source.background} /> : null}
          {lines.map((l, i) => (
            <text key={i} x={tx} y={top + i * lh} fill={source.colour} fontSize={source.size} fontWeight={source.bold ? 700 : 400} fontFamily={FONT[source.font]} textAnchor={anchor} dominantBaseline="middle">
              {l}
            </text>
          ))}
        </g>
      );
    }
    default:
      return label(t(`live.kind.${source.kind}`), '#2a2f3a', '#5b6475', '#d8dde6');
  }
}

/** Linear gradient of a colour source (CSS angle convention: 180° = top to bottom). */
function Gradient({ id, source }: { id: string; source: ColourSource }) {
  const a = ((source.angle - 90) * Math.PI) / 180;
  const [dx, dy] = [Math.cos(a) / 2, Math.sin(a) / 2];
  const stops = [{ colour: source.colour, at: 0 }, ...source.stops, { colour: source.colour2 ?? source.colour, at: 1 }].sort((p, q) => p.at - q.at);
  const children = stops.map((s, i) => <stop key={i} offset={s.at} stopColor={s.colour} />);
  return source.shape === 'radial' ? (
    <radialGradient id={id}>{children}</radialGradient>
  ) : (
    <linearGradient id={id} x1={0.5 - dx} y1={0.5 - dy} x2={0.5 + dx} y2={0.5 + dy}>
      {children}
    </linearGradient>
  );
}

export function TemplatePreview({ scene, sources, format, label }: { scene: Scene; sources: readonly Source[]; format: Pick<CanvasFormat, 'id' | 'base'>; label?: string }) {
  const t = useT();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const { w: W, h: H } = format.base;
  const covered = coveredInsets(defaultZones(format.base));
  return (
    <svg className="live-template-preview" viewBox={`0 0 ${W} ${H}`} style={{ aspectRatio: `${W} / ${H}` }} role="img" aria-label={label} preserveAspectRatio="xMidYMid meet">
      <defs>
        {sources.map((s) => (s.kind === 'colour' && s.colour2 ? <Gradient key={s.id} id={`${uid}-${s.id}`} source={s} /> : null))}
        <clipPath id={`${uid}-frame`}>
          <rect width={W} height={H} />
        </clipPath>
      </defs>
      <rect width={W} height={H} fill="#000" />
      <g clipPath={`url(#${uid}-frame)`}>
        {scene.items.map((item) => {
          const source = sources.find((s) => s.id === item.sourceId);
          const l = item.layouts[format.id];
          if (!source || !l || l.hidden || !item.visible) return null;
          return <Paint key={item.id} source={source} x={l.x * W} y={l.y * H} w={l.w * W} h={l.h * H} gradient={`${uid}-${source.id}`} t={t} />;
        })}
      </g>
      {H > W ? (
        <g className="live-template-covered" fill="#ff5a5a" fillOpacity={0.16}>
          <rect width={W} height={covered.top * H} />
          <rect y={(1 - covered.bottom) * H} width={W} height={covered.bottom * H} />
          <rect x={(1 - covered.right) * W} y={covered.top * H} width={covered.right * W} height={(1 - covered.top - covered.bottom) * H} />
        </g>
      ) : null}
    </svg>
  );
}
