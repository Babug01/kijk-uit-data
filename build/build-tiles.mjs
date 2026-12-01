// Builds Kijk Uit road tiles from an OSM OPL file (osmium cat -f opl,add_metadata=false).
// Usage: node build/build-tiles.mjs <roads.opl> <outDir> [osmTimestamp]
// Same selection as the app's Overpass query; same tile grid (0.02 deg lat x 0.03 deg lon).
import { createReadStream, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TILE_LAT = 0.02;
export const TILE_LON = 0.03;

const CAR_AND_CYCLE = new Set([
  'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link',
  'tertiary', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'road', 'track', 'cycleway',
]);
const SKIP_SERVICE = new Set(['parking_aisle', 'driveway', 'drive-through', 'emergency_access']);
const RAIL = new Set(['rail', 'light_rail', 'tram']);

const WAY_KEYS = new Set([
  'highway', 'name', 'oneway', 'junction', 'maxspeed', 'priority_road', 'service', 'surface', 'railway',
  'motor_vehicle', 'access', 'motorcar', 'area', 'bicycle', 'tunnel', 'bridge',
]);
const NODE_KEYS = new Set([
  'highway', 'crossing', 'crossing_ref', 'crossing:markings', 'railway', 'direction', 'traffic_sign', 'traffic_sign:forward', 'traffic_sign:backward',
]);

export function keepWay(t) {
  const h = t.highway;
  if (h && CAR_AND_CYCLE.has(h)) return true;
  if (h === 'service') return !SKIP_SERVICE.has(t.service ?? '');
  if (h === 'path' || h === 'footway') return t.bicycle === 'designated' || t.bicycle === 'yes';
  return RAIL.has(t.railway ?? '');
}

const unescape = (s) => (s.includes('%') ? s.replace(/%([0-9a-fA-F]+)%/g, (_, h) => String.fromCodePoint(parseInt(h, 16))) : s);

/** Parse one OPL line into { type, id, tags, lon, lat, refs }. */
export function parseOpl(line) {
  const parts = line.split(' ');
  const head = parts[0];
  const o = { type: head[0], id: Number(head.slice(1)), tags: {}, lon: NaN, lat: NaN, refs: null };
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    const f = p[0];
    const v = p.slice(1);
    if (f === 'T') {
      if (!v) continue;
      for (const kv of v.split(',')) {
        const eq = kv.indexOf('=');
        if (eq > 0) o.tags[unescape(kv.slice(0, eq))] = unescape(kv.slice(eq + 1));
      }
    } else if (f === 'x') o.lon = Number(v);
    else if (f === 'y') o.lat = Number(v);
    else if (f === 'N') o.refs = v ? v.split(',').map((r) => Number(r.slice(1))) : [];
  }
  return o;
}

function pick(tags, keys) {
  let out = null;
  for (const k in tags) {
    if (!keys.has(k)) continue;
    out ??= {};
    out[k] = tags[k];
  }
  return out;
}

async function* lines(file) {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const l of rl) if (l) yield l;
}

export async function build(oplFile, outDir, osmTimestamp = null) {
  // Pass 1: ways.
  const ways = [];
  const needed = new Set();
  for await (const l of lines(oplFile)) {
    if (l[0] !== 'w') continue;
    const w = parseOpl(l);
    if (!w.refs || w.refs.length < 2 || !keepWay(w.tags)) continue;
    ways.push({ id: w.id, refs: w.refs, tags: pick(w.tags, WAY_KEYS) ?? {} });
    for (const r of w.refs) needed.add(r);
  }
  // Pass 2: only the nodes those ways use.
  const index = new Map();
  let lat = new Int32Array(1 << 20);
  let lon = new Int32Array(1 << 20);
  const ids = [];
  const nodeTags = new Map();
  for await (const l of lines(oplFile)) {
    if (l[0] !== 'n') continue;
    const sp = l.indexOf(' ');
    const id = Number(l.slice(1, sp));
    if (!needed.has(id)) continue;
    const n = parseOpl(l);
    if (Number.isNaN(n.lat)) continue;
    const i = ids.length;
    if (i >= lat.length) {
      const grow = (a) => { const b = new Int32Array(a.length * 2); b.set(a); return b; };
      lat = grow(lat);
      lon = grow(lon);
    }
    ids.push(id);
    lat[i] = Math.round(n.lat * 1e7);
    lon[i] = Math.round(n.lon * 1e7);
    index.set(id, i);
    const t = pick(n.tags, NODE_KEYS);
    if (t) nodeTags.set(i, t);
  }
  needed.clear();

  // Assign ways to every tile they touch (long segments sampled every ~500 m).
  const tileWays = new Map();
  const keyOf = (la, lo) => `${Math.floor(lo / 1e7 / TILE_LON)}_${Math.floor(la / 1e7 / TILE_LAT)}`;
  let south = Infinity, west = Infinity, north = -Infinity, east = -Infinity;
  ways.forEach((w, wi) => {
    const keys = new Set();
    let prev = -1;
    w.refs = w.refs.filter((r) => index.has(r));
    for (const r of w.refs) {
      const i = index.get(r);
      keys.add(keyOf(lat[i], lon[i]));
      if (prev >= 0) {
        const dLat = lat[i] - lat[prev];
        const dLon = lon[i] - lon[prev];
        const steps = Math.floor(Math.hypot(dLat * 0.0111, dLon * 0.0069) / 500);
        for (let s = 1; s <= steps; s++) keys.add(keyOf(lat[prev] + (dLat * s) / (steps + 1), lon[prev] + (dLon * s) / (steps + 1)));
      }
      south = Math.min(south, lat[i]); north = Math.max(north, lat[i]);
      west = Math.min(west, lon[i]); east = Math.max(east, lon[i]);
      prev = i;
    }
    if (w.refs.length < 2) return;
    for (const k of keys) {
      const list = tileWays.get(k);
      if (list) list.push(wi);
      else tileWays.set(k, [wi]);
    }
  });

  const tileDir = join(outDir, 'v1', 't');
  rmSync(join(outDir, 'v1'), { recursive: true, force: true });
  mkdirSync(tileDir, { recursive: true });
  let bytes = 0;
  for (const [key, wis] of tileWays) {
    const nodeSet = new Set();
    for (const wi of wis) for (const r of ways[wi].refs) nodeSet.add(index.get(r));
    const order = [...nodeSet].sort((a, b) => ids[a] - ids[b]);
    const local = new Map(order.map((g, j) => [g, j]));
    const n = [], a = [], o = [], t = [];
    let pid = 0, pla = 0, plo = 0;
    order.forEach((g, j) => {
      n.push(ids[g] - pid); a.push(lat[g] - pla); o.push(lon[g] - plo);
      pid = ids[g]; pla = lat[g]; plo = lon[g];
      const tags = nodeTags.get(g);
      if (tags) t.push([j, tags]);
    });
    const w = wis.map((wi) => [ways[wi].id, ways[wi].refs.map((r) => local.get(index.get(r))), ways[wi].tags]);
    const json = JSON.stringify({ v: 1, n, a, o, t, w });
    bytes += json.length;
    writeFileSync(join(tileDir, `${key}.json`), json);
  }
  const meta = {
    version: 1,
    built: new Date().toISOString(),
    osmTimestamp,
    source: 'https://download.geofabrik.de/europe/netherlands.html',
    attribution: 'Map data (c) OpenStreetMap contributors, ODbL 1.0',
    tileLat: TILE_LAT,
    tileLon: TILE_LON,
    bbox: [south / 1e7, west / 1e7, north / 1e7, east / 1e7],
    tiles: [...tileWays.keys()].sort(),
  };
  writeFileSync(join(outDir, 'v1', 'meta.json'), JSON.stringify(meta));
  return { ways: ways.length, nodes: ids.length, tiles: tileWays.size, megabytes: Math.round(bytes / 1e6) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [opl, out, ts] = process.argv.slice(2);
  if (!opl || !out) {
    console.error('usage: node build/build-tiles.mjs <roads.opl> <outDir> [osmTimestamp]');
    process.exit(1);
  }
  const t0 = Date.now();
  const r = await build(opl, out, ts || null);
  console.log(`${r.ways} ways, ${r.nodes} nodes, ${r.tiles} tiles, ${r.megabytes} MB in ${Math.round((Date.now() - t0) / 1000)} s`);
}
