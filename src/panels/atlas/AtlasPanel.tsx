/**
 * Bible atlas (V040 feature 7): an offline vector map (Natural Earth outlines as SVG, no tiles, no
 * network) with the OpenBible.info places and, switchable, the Socinian places. Follows the link
 * group: the places of the reader's verse (else its chapter) are marked and the map fits them. A
 * place lists its verses; a Socinian place shows its note and sources.
 */
import '../openviews/texts';
import '../openviews/openviews.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Maximize2, MapPin, Minus, Plus } from 'lucide-react';
import { inTauri } from '../../ipc/api';
import { openViewsApi, type AtlasMap, type PlaceDetail, type PlaceHit, type SocinianPlace } from '../../ipc/openviews';
import { useLinks, useSettings } from '../../app/store';
import { plural, useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { useSettledValue } from '../../app/useSettled';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { readingLabel } from '../plans/plans';
import { FULL_VIEW, LEVANT_VIEW, LON_SCALE, fitAspect, fitPoints, labelThreshold, panView, placeLabels, project, zoomView, type View } from '../openviews/model';
import { Attribution, Missing, RefLink, openPassage, useFiltered } from '../openviews/shared';

/** A view resting this long re-places markers and labels (gestures move only the view box). */
const SETTLE_MS = 120;

/** Verses listed for a place before "show more". */
const VERSE_PAGE = 80;

/** Search key of a place (module scope: a stable function keeps `useFiltered` memoised). */
const placeName = (x: { name: string }) => x.name;

function passageRange(p: { book: number; chapter: number; verse?: number; verseTo?: number } | null): [number, number] | null {
  if (!p) return null;
  const base = p.book * 1_000_000 + p.chapter * 1000;
  return p.verse ? [base + p.verse, base + (p.verseTo ?? p.verse)] : [base, base + 999];
}

export function AtlasPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const linked = useLinks((s) => (group ? s.passage[group] : null));
  const p = props.params;
  const selected = typeof p.place === 'string' ? p.place : null;
  const selectedSoc = typeof p.socinian === 'string' ? p.socinian : null;
  const showBible = p.bible !== false;
  const showSocinian = p.socinianLayer !== false;
  const setParams = (patch: Record<string, unknown>) => props.api.updateParameters({ ...props.params, ...patch });
  /** `setParams` for memoised markers: always the current params. */
  const paramsApi = useRef(setParams);
  paramsApi.current = setParams;

  const [map, setMap] = useState<AtlasMap | null>(null);
  const [socinian, setSocinian] = useState<SocinianPlace[]>([]);
  // One error per source: a load that succeeds again clears its own error only.
  const [errors, setErrors] = useState<Record<'map' | 'socinian' | 'places' | 'place', string | null>>({ map: null, socinian: null, places: null, place: null });
  const failed = (k: keyof typeof errors) => (e: unknown) => setErrors((x) => ({ ...x, [k]: errorText(e, t) }));
  const loaded = (k: keyof typeof errors) => setErrors((x) => (x[k] == null ? x : { ...x, [k]: null }));
  const error = errors.map ?? errors.socinian ?? errors.places ?? errors.place;
  const [view, setView] = useState<View>(LEVANT_VIEW);
  const [size, setSize] = useState<[number, number]>([800, 600]);
  const [hits, setHits] = useState<PlaceHit[] | null>(null);
  const [detail, setDetail] = useState<PlaceDetail | null>(null);
  const [shown, setShown] = useState(VERSE_PAGE);
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);

  // The map is the same in every language (loaded once, shared by all atlas panels); only the
  // Socinian places follow the UI language.
  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    openViewsApi
      .atlasMap()
      .then((m) => {
        if (!live) return;
        setMap(m);
        loaded('map');
      })
      .catch((e: unknown) => live && failed('map')(e));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!inTauri()) return;
    // A quick language switch must not let the slower, older answer win.
    let live = true;
    openViewsApi
      .atlasSocinian(lang)
      .then((list) => {
        if (!live) return;
        setSocinian(list);
        loaded('socinian');
      })
      .catch((e: unknown) => live && failed('socinian')(e));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  // Places of the linked passage: the verse, else the chapter.
  const range = passageRange(linked);
  useEffect(() => {
    if (!range || !inTauri()) {
      setHits(null);
      loaded('places');
      return;
    }
    let live = true;
    openViewsApi
      .placesAt(range[0], range[1])
      .then((h) => {
        if (!live) return;
        setHits(h);
        loaded('places');
        const pts = h.filter((x) => x.lon != null && x.lat != null).map((x) => project(x.lon!, x.lat!));
        if (pts.length > 0) setView(fitPoints(pts, 0.2, 1.2));
      })
      .catch((e: unknown) => live && failed('places')(e));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range?.[0], range?.[1]]);

  useEffect(() => {
    setShown(VERSE_PAGE);
    if (!selected || !inTauri()) {
      setDetail(null);
      loaded('place');
      return;
    }
    let live = true;
    openViewsApi
      .atlasPlace(selected)
      .then((d) => {
        if (!live) return;
        setDetail(d);
        loaded('place');
      })
      .catch((e: unknown) => live && failed('place')(e));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  // Element size → aspect of the view box.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setSize([e.contentRect.width, e.contentRect.height]));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const vb = fitAspect(view, size[0], size[1]);
  const unit = vb.w / Math.max(size[0], 1);

  // The map element exists unless the data says the atlas is not installed.
  const mapShown = !(map && !map.available);

  // Wheel zoom, drag to pan, click on a place: native listeners (one for all places).
  const vbRef = useRef(vb);
  vbRef.current = vb;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const unitRef = useRef(unit);
  unitRef.current = unit;
  const paramsRef = useRef(props.params);
  paramsRef.current = props.params;
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    let drag: { x: number; y: number; v: View; moved: boolean; target: Element | null } | null = null;
    // Pointer and wheel events come faster than frames: the map renders once per frame with the
    // latest view, not once per event.
    let pending: View | null = null;
    let frame = 0;
    const schedule = (v: View) => {
      pending = v;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const next = pending;
        pending = null;
        if (next) setView(next);
      });
    };
    /** The view on screen, or the one waiting for the next frame (several wheel ticks add up). */
    const current = () => (pending ? fitAspect(pending, sizeRef.current[0], sizeRef.current[1]) : vbRef.current);
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      schedule(zoomView(current(), Math.exp(e.deltaY * 0.0015), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height));
    };
    const down = (e: PointerEvent) => {
      // Only the primary button pans or chooses (a right click opens no drag).
      if (e.button !== 0) return;
      // The pressed element: with pointer capture, `pointerup` targets the svg itself.
      drag = { x: e.clientX, y: e.clientY, v: current(), moved: false, target: e.target as Element };
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) schedule(panView(drag.v, -dx * unitRef.current, -dy * unitRef.current));
    };
    const up = () => {
      const pressed = drag;
      drag = null;
      if (!pressed || pressed.moved) return;
      const target = pressed.target?.closest('[data-place],[data-socinian]');
      if (!target) return;
      const place = target.getAttribute('data-place');
      const soc = target.getAttribute('data-socinian');
      props.api.updateParameters({ ...paramsRef.current, place: place ?? null, socinian: soc ?? null });
    };
    // An interrupted gesture (system gesture, lost capture, window switch) ends the drag: later
    // hover moves must not pan the map.
    const cancel = () => {
      drag = null;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('lostpointercapture', cancel);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('lostpointercapture', cancel);
    };
  }, [props.api, mapShown]);

  const onKey = (e: React.KeyboardEvent) => {
    const step = vb.w * 0.1;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) setView(panView(vb, ...moves[e.key]!));
    else if (e.key === '+' || e.key === '=') setView(zoomView(vb, 0.7));
    else if (e.key === '-') setView(zoomView(vb, 1.4));
    else return;
    e.preventDefault();
  };

  // The base map does not change with the view: built once per data set.
  const basemap = useMemo(
    () =>
      map ? (
        <g transform={`scale(${LON_SCALE} 1)`}>
          {map.basemap.map((b, i) => (
            <path key={i} d={b.path} className={`ov-map-${b.layer}`} vectorEffect="non-scaling-stroke" />
          ))}
        </g>
      ) : null,
    [map],
  );

  const hitIds = useMemo(() => new Set((hits ?? []).map((h) => h.id)), [hits]);
  // Markers and labels follow the view once it rests: a drag or wheel gesture only moves the view
  // box (one attribute per frame), instead of rebuilding ~1,300 markers and the labels every frame.
  const settledKey = useSettledValue(`${vb.x} ${vb.y} ${vb.w} ${vb.h} ${unit}`, SETTLE_MS);
  const [sx, sy, sw, sh, sUnit] = settledKey.split(' ').map(Number) as [number, number, number, number, number];
  const threshold = labelThreshold(sw);
  const inView = (x: number, y: number) => x >= sx && x <= sx + sw && y >= sy && y <= sy + sh;
  const places = useMemo(() => (map?.places ?? []).filter((pl) => pl.lon != null && pl.lat != null).map((pl) => ({ ...pl, at: project(pl.lon!, pl.lat!) })), [map]);
  // The search covers Bible and Socinian places: every place on the map is reachable by keyboard.
  const searchable = useMemo(
    () => [
      ...(map?.places ?? []).map((pl) => ({ kind: 'bible' as const, id: pl.id, name: pl.name, verses: pl.verses, lon: pl.lon, lat: pl.lat })),
      ...socinian.map((so) => ({ kind: 'socinian' as const, id: so.id, name: so.nameHist && so.nameHist !== so.name ? `${so.name} (${so.nameHist})` : so.name, verses: 0, lon: so.lon, lat: so.lat })),
    ],
    [map, socinian],
  );
  const found = useFiltered(searchable, query, placeName).slice(0, 40);
  const soc = socinian.find((s) => s.id === selectedSoc) ?? null;
  const label = range ? readingLabel(range, lang) : '';

  const r = 4 * sUnit;
  const fontSize = 11.5 * sUnit;
  // Labels: places of the passage first, then by number of verses; none overlapping.
  const candidates = [
    ...(showSocinian && sw < 30
      ? socinian.map((so) => ({ id: `s:${so.id}`, text: so.name, at: project(so.lon, so.lat), rank: 1e6, kind: 'socinian' as const }))
      : []),
    ...(showBible
      ? places
          .filter((pl) => hitIds.has(pl.id) || pl.id === selected || pl.verses >= threshold)
          .map((pl) => {
            const strong = hitIds.has(pl.id) || pl.id === selected;
            return { id: pl.id, text: pl.name, at: pl.at, rank: strong ? 2e6 : pl.verses, kind: strong ? ('strong' as const) : ('place' as const) };
          })
      : []),
  ].filter((c) => inView(c.at[0], c.at[1]));
  const labels = placeLabels(candidates, r * 1.7, fontSize);
  const labelledKey = labels.map((l) => l.id).join('\n');
  /** A map marker as a button: Tab focuses it, Enter or Space chooses it. */
  const markerProps = (name: string, choose: () => void) => ({
    role: 'button',
    tabIndex: 0,
    'aria-label': name,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      choose();
    },
  });

  // Every Bible place as a marker (the browser clips what lies outside the view box); rebuilt
  // only when the places, the passage, the choice or the resting view change.
  const markers = useMemo(() => {
    if (!showBible) return null;
    const labelled = new Set(labelledKey.split('\n'));
    return places.map((pl) => {
      const [x, y] = pl.at;
      const hit = hitIds.has(pl.id);
      const sel = pl.id === selected;
      // The passage's places, the chosen one and the labelled ones take the focus (Tab); every
      // other place is reachable through the search.
      const focusable = hit || sel || labelled.has(pl.id);
      return (
        <circle
          key={pl.id}
          data-place={pl.id}
          cx={x}
          cy={y}
          r={hit || sel ? r * 1.5 : r * (pl.verses > 40 ? 1 : 0.7)}
          className={`atlas-place${hit ? ' hit' : ''}${sel ? ' selected' : ''}`}
          {...(focusable ? markerProps(pl.name, () => paramsApi.current({ place: pl.id, socinian: null })) : { 'aria-hidden': true })}
        >
          <title>{pl.name}</title>
        </circle>
      );
    });
    // `markerProps` and `paramsApi` are stable in effect (the latter reads the current params).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showBible, places, hitIds, selected, r, labelledKey]);

  return (
    <div className="panel ov-panel atlas-panel">
      <PanelHeader props={props}>
        <MapPin size={15} aria-hidden />
        <span className="panel-title">{t('panel.atlas')}</span>
        <input className="ov-search" type="search" value={query} placeholder={t('atlas.search')} aria-label={t('atlas.search')} onChange={(e) => setQuery(e.target.value)} />
      </PanelHeader>
      <div className="ov-toolbar">
        <label className="ov-check">
          <input type="checkbox" checked={showBible} onChange={(e) => setParams({ bible: e.target.checked })} />
          <span className="atlas-dot bible" aria-hidden /> {t('atlas.bible')}
        </label>
        <label className="ov-check">
          <input type="checkbox" checked={showSocinian} onChange={(e) => setParams({ socinianLayer: e.target.checked })} />
          <span className="atlas-dot socinian" aria-hidden /> {t('atlas.socinian')}
        </label>
        <span className="ov-spacer" />
        <button type="button" className="icon-btn" aria-label={t('atlas.zoomIn')} title={t('atlas.zoomIn')} onClick={() => setView(zoomView(vb, 0.7))}>
          <Plus size={15} />
        </button>
        <button type="button" className="icon-btn" aria-label={t('atlas.zoomOut')} title={t('atlas.zoomOut')} onClick={() => setView(zoomView(vb, 1.4))}>
          <Minus size={15} />
        </button>
        <button type="button" className="ov-link" onClick={() => setView(LEVANT_VIEW)}>
          {t('atlas.levant')}
        </button>
        <button type="button" className="icon-btn" aria-label={t('atlas.fit')} title={t('atlas.fit')} onClick={() => setView(FULL_VIEW)}>
          <Maximize2 size={14} />
        </button>
      </div>
      {error && <p className="error ov-message">{error}</p>}
      {!mapShown ? (
        <Missing />
      ) : (
        <div className="ov-split atlas-split">
          <div className="atlas-map" ref={box} role="application" aria-label={t('atlas.mapLabel')} tabIndex={0} onKeyDown={onKey}>
            <svg ref={svg} viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} preserveAspectRatio="xMidYMid meet">
              <rect className="ov-map-sea" x={FULL_VIEW.x - 50} y={FULL_VIEW.y - 50} width={FULL_VIEW.w + 100} height={FULL_VIEW.h + 100} aria-hidden />
              <g aria-hidden>{basemap}</g>
              {markers}
              {showSocinian &&
                socinian.map((s) => {
                  const [x, y] = project(s.lon, s.lat);
                  const sel = s.id === selectedSoc;
                  return (
                    <rect
                      key={s.id}
                      data-socinian={s.id}
                      x={x - r * 1.1}
                      y={y - r * 1.1}
                      width={r * 2.2}
                      height={r * 2.2}
                      className={`atlas-socinian${sel ? ' selected' : ''}`}
                      {...markerProps(s.name, () => setParams({ socinian: s.id, place: null }))}
                    >
                      <title>{s.name}</title>
                    </rect>
                  );
                })}
              {labels.map((l) => (
                <text key={l.id} x={l.x} y={l.y} fontSize={fontSize} aria-hidden className={`atlas-label${l.kind === 'strong' ? ' strong' : l.kind === 'socinian' ? ' socinian' : ''}`}>
                  {l.text}
                </text>
              ))}
            </svg>
          </div>
          <aside className="ov-side">
            {query.trim() ? (
              <ul className="ov-list">
                {found.length === 0 && <li className="muted ov-message">{t('ov.none')}</li>}
                {found.map((pl) => (
                  <li key={`${pl.kind}-${pl.id}`}>
                    <button
                      type="button"
                      className={`ov-row${(pl.kind === 'bible' ? selected : selectedSoc) === pl.id ? ' active' : ''}`}
                      onClick={() => {
                        setParams(pl.kind === 'bible' ? { place: pl.id, socinian: null } : { place: null, socinian: pl.id, socinianLayer: true });
                        if (pl.lon != null && pl.lat != null) setView(fitPoints([project(pl.lon, pl.lat)], 0.2, 1.5));
                      }}
                    >
                      <span className="ov-row-main">
                        <span className={`atlas-dot ${pl.kind}`} aria-hidden /> {pl.name}
                      </span>
                      <span className="ov-row-meta">{pl.kind === 'bible' ? t(plural('atlas.verses', pl.verses, lang), { n: pl.verses }) : t('atlas.socinian')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <>
                {soc && (
                  <section className="ov-card">
                    <h3 className="ov-card-title">{soc.name}</h3>
                    {soc.nameHist && soc.nameHist !== soc.name && <p className="muted small">{t('atlas.historical', { name: soc.nameHist })}</p>}
                    <p className="ov-note">{soc.note}</p>
                    <p className="muted small">
                      {t('atlas.sources')}: {soc.source}
                    </p>
                  </section>
                )}
                {detail && (
                  <section className="ov-card">
                    <h3 className="ov-card-title">{detail.name}</h3>
                    <p className="muted small">
                      {detail.types} · {t(plural('atlas.verses', detail.canonIds.length, lang), { n: detail.canonIds.length })}
                    </p>
                    {detail.lon == null && <p className="ov-note small">{t('atlas.noPosition')}</p>}
                    <div className="ov-refs">
                      {detail.canonIds.slice(0, shown).map((c) => (
                        <RefLink key={c} from={c} to={c} group={group} />
                      ))}
                    </div>
                    {detail.canonIds.length > shown && (
                      <button type="button" className="ov-link" onClick={() => setShown((n) => n + VERSE_PAGE * 4)}>
                        {t('ov.more', { n: Math.min(VERSE_PAGE * 4, detail.canonIds.length - shown) })}
                      </button>
                    )}
                  </section>
                )}
                {range && hits && (
                  <section className="ov-card">
                    <h3 className="ov-card-title">{t('atlas.inPassage', { ref: label })}</h3>
                    {hits.length === 0 && <p className="muted small">{t('atlas.noneInPassage', { ref: label })}</p>}
                    <ul className="ov-list">
                      {hits.map((h) => (
                        <li key={h.id}>
                          <button type="button" className={`ov-row${h.id === selected ? ' active' : ''}`} onClick={() => setParams({ place: h.id, socinian: null })}>
                            <span className="ov-row-main">
                              <span className="atlas-dot bible" aria-hidden /> {h.name}
                            </span>
                            <span className="ov-row-meta">{h.canonIds.map((c) => `${Math.floor(c / 1000) % 1000}:${c % 1000}`).join(', ')}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {group && range && (
                      <button type="button" className="ov-link" onClick={() => openPassage(range[0], range[1], group)}>
                        <BookOpen size={13} aria-hidden /> {t('ov.openReader')}
                      </button>
                    )}
                  </section>
                )}
                {!detail && !soc && !range && <p className="muted ov-message">{t('atlas.pick')}</p>}
              </>
            )}
          </aside>
        </div>
      )}
      <Attribution text={t('atlas.attribution')} />
    </div>
  );
}
