"""Atlas data: OpenBible.info places (points + verses) and a clipped Natural Earth base map.

Usage: python3 -I scripts/atlas.py <raw-dir> <out-dir>
- orte.tsv: one row per ancient place, best identification only (highest time_total score).
  OSM-derived geometry is never copied; osm_flag marks points whose coordinates come from OSM
  (coordinates_source.type == "osm" or geometry_credit "osm" with a representative point).
- ort-verse.tsv: place id -> OSIS verse (for "verses of this place" and "place in this verse").
- grundkarte.geojson: Natural Earth land, coastline, rivers, lakes clipped to the Bible/Socinian
  region, coordinates rounded to 0.01 degree (about 1 km, enough for an overview map).
"""
import json
import sys
from pathlib import Path

RAW, OUT = Path(sys.argv[1]), Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)
BBOX = (-20.0, -36.0, 100.0, 66.0)  # lon_min, lat_min, lon_max, lat_max: Europe, all of Africa, Asia to Bengal
# Bible lands and Socinian Europe: every river and lake. Outside only the large ones (Natural Earth
# scalerank <= MAJOR_RANK), so the wider map stays light to draw.
CORE = (-11.0, 20.0, 63.0, 60.0)
MAJOR_RANK = 4
ROUND = 2


def clean(s):
    return str(s if s is not None else "").replace("\t", " ").replace("\n", " ")


def places():
    geo = RAW / "openbible-geo"
    modern = {}
    for line in open(geo / "modern.jsonl", encoding="utf-8"):
        m = json.loads(line)
        modern[m["id"]] = m
    rows, verses = [], []
    for line in open(geo / "ancient.jsonl", encoding="utf-8"):
        a = json.loads(line)
        best = None
        for ident in a.get("identifications", []):
            score = ident.get("score", {}).get("time_total", 0)
            for res in ident.get("resolutions", []):
                if res.get("lonlat") and (best is None or score > best[0]):
                    best = (score, ident, res)
        lon = lat = ""
        score = ltype = mid = osm = ""
        if best:
            score, ident, res = best
            lon, lat = (round(float(x), 5) for x in res["lonlat"].split(","))
            ltype = res.get("lonlat_type", "")
            mid = res.get("modern_basis_id") or ident.get("id", "")
            src = modern.get(mid, {}).get("coordinates_source", {}).get("type")
            roles = res.get("geojson_roles", {})
            osm = "1" if src == "osm" or (ltype == "representative point" and "precise" in roles
                                           and "geometry" not in roles) else ""
        vs = [v["osis"] for v in a.get("verses", [])]
        rows.append([a["id"], a["friendly_id"], ",".join(a.get("types", [])), lon, lat, ltype, score,
                     mid, osm, len(vs), f"https://www.openbible.info/geo/ancient/{a['id']}/{a.get('url_slug','')}"])
        verses += [(a["id"], v) for v in vs]
    with open(OUT / "orte.tsv", "w", encoding="utf-8") as f:
        f.write("id\tname\ttypes\tlon\tlat\tlonlat_type\tscore_0_1000\tmodern_id\tosm_flag\tn_verses\turl\n")
        for r in rows:
            f.write("\t".join(clean(x) for x in r) + "\n")
    with open(OUT / "ort-verse.tsv", "w", encoding="utf-8") as f:
        f.write("id\tosis\n")
        for r in verses:
            f.write("\t".join(r) + "\n")
    return len(rows), sum(1 for r in rows if r[3] != ""), sum(1 for r in rows if r[8]), len(verses)


# --- clipping -----------------------------------------------------------------------------------
def inside(p):
    return BBOX[0] <= p[0] <= BBOX[2] and BBOX[1] <= p[1] <= BBOX[3]


def rnd(p):
    return [round(p[0], ROUND), round(p[1], ROUND)]


def clip_line(coords):
    runs, cur = [], []
    for p in coords:
        if inside(p):
            cur.append(rnd(p))
        elif cur:
            runs.append(cur)
            cur = []
    if cur:
        runs.append(cur)
    out = []
    for r in runs:
        dedup = [r[0]] + [q for i, q in enumerate(r[1:]) if q != r[i]]
        if len(dedup) >= 2:
            out.append(dedup)
    return out


def clip_ring(ring):
    """Sutherland-Hodgman against the bbox rectangle."""
    def edge(pts, keep, cut):
        res = []
        for i, cur in enumerate(pts):
            prev = pts[i - 1]
            if keep(cur):
                if not keep(prev):
                    res.append(cut(prev, cur))
                res.append(cur)
            elif keep(prev):
                res.append(cut(prev, cur))
        return res

    def at_x(x):
        return lambda a, b: [x, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])]

    def at_y(y):
        return lambda a, b: [a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]), y]

    pts = ring[:-1] if ring and ring[0] == ring[-1] else ring
    for keep, cut in ((lambda p: p[0] >= BBOX[0], at_x(BBOX[0])), (lambda p: p[0] <= BBOX[2], at_x(BBOX[2])),
                      (lambda p: p[1] >= BBOX[1], at_y(BBOX[1])), (lambda p: p[1] <= BBOX[3], at_y(BBOX[3]))):
        if not pts:
            return []
        pts = edge(pts, keep, cut)
    pts = [rnd(p) for p in pts]
    pts = [p for i, p in enumerate(pts) if i == 0 or p != pts[i - 1]]
    return pts + [pts[0]] if len(pts) >= 3 else []


def touches_core(parts):
    """Some point of the clipped geometry (lists of [lon, lat]) lies in the core region."""
    stack = [parts]
    while stack:
        x = stack.pop()
        if x and isinstance(x[0], (int, float)):
            if CORE[0] <= x[0] <= CORE[2] and CORE[1] <= x[1] <= CORE[3]:
                return True
        else:
            stack.extend(x)
    return False


def wanted(layer, props, parts):
    if layer in ("land", "coast"):
        return True
    rank = props.get("scalerank")
    return touches_core(parts) or (isinstance(rank, (int, float)) and rank <= MAJOR_RANK)


def basemap():
    ne = RAW / "natural-earth"
    feats = []
    for fn, layer in (("ne_50m_land.geojson", "land"), ("ne_50m_coastline.geojson", "coast"),
                      ("ne_10m_lakes.geojson", "lake"), ("ne_10m_rivers_lake_centerlines.geojson", "river")):
        data = json.loads((ne / fn).read_text(encoding="utf-8"))
        for f in data["features"]:
            g, props = f.get("geometry") or {}, f.get("properties") or {}
            name = props.get("name") or props.get("NAME") or ""
            if g.get("type") in ("LineString", "MultiLineString"):
                lines = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
                parts = [r for ln in lines for r in clip_line(ln)]
                if parts and wanted(layer, props, parts):
                    feats.append({"type": "Feature", "properties": {"layer": layer, "name": name},
                                  "geometry": {"type": "MultiLineString", "coordinates": parts}})
            elif g.get("type") in ("Polygon", "MultiPolygon"):
                polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
                outp = []
                for poly in polys:
                    rings = [clip_ring(r) for r in poly]
                    if rings and rings[0]:
                        outp.append([r for r in rings if r])
                if outp and wanted(layer, props, outp):
                    feats.append({"type": "Feature", "properties": {"layer": layer, "name": name},
                                  "geometry": {"type": "MultiPolygon", "coordinates": outp}})
    fc = {"type": "FeatureCollection", "bbox": list(BBOX),
          "attribution": "Made with Natural Earth (public domain), naturalearthdata.com", "features": feats}
    (OUT / "grundkarte.geojson").write_text(json.dumps(fc, separators=(",", ":"), ensure_ascii=False),
                                            encoding="utf-8")
    return len(feats)


if __name__ == "__main__":
    print("places total/with coords/osm-flag/verse links:", places())
    print("basemap features:", basemap())
