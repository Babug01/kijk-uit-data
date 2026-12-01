import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, keepWay, parseOpl } from './build-tiles.mjs';

/** Same decoding as the app (src/lib/owntiles.ts). */
function decode(tile) {
  const elements = [];
  let id = 0, la = 0, lo = 0;
  const tags = new Map(tile.t);
  const nodeIds = tile.n.map((d, j) => {
    id += d; la += tile.a[j]; lo += tile.o[j];
    elements.push({ type: 'node', id, lat: la / 1e7, lon: lo / 1e7, ...(tags.has(j) ? { tags: tags.get(j) } : {}) });
    return id;
  });
  for (const [wid, refs, t] of tile.w) elements.push({ type: 'way', id: wid, nodes: refs.map((r) => nodeIds[r]), tags: t });
  return elements;
}

test('parses OPL with escaped tags', () => {
  const n = parseOpl('n13000000001 Thighway=give_way,direction=forward x5.1806 y52.0137');
  assert.equal(n.id, 13000000001);
  assert.deepEqual(n.tags, { highway: 'give_way', direction: 'forward' });
  assert.equal(n.lat, 52.0137);
  const w = parseOpl('w7 Thighway=residential,name=Laan%20%van%20%Nieuw%20%Oost-Indi%eb% Nn1,n2,n3');
  assert.equal(w.tags.name, 'Laan van Nieuw Oost-Indië');
  assert.deepEqual(w.refs, [1, 2, 3]);
  assert.deepEqual(parseOpl('n5 T x4.9 y52.3').tags, {});
});

test('keeps the same ways as the app query', () => {
  assert.equal(keepWay({ highway: 'residential' }), true);
  assert.equal(keepWay({ highway: 'service' }), true);
  assert.equal(keepWay({ highway: 'service', service: 'driveway' }), false);
  assert.equal(keepWay({ highway: 'footway' }), false);
  assert.equal(keepWay({ highway: 'footway', bicycle: 'designated' }), true);
  assert.equal(keepWay({ railway: 'tram' }), true);
  assert.equal(keepWay({ highway: 'steps' }), false);
});

test('builds tiles that round-trip', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kud-'));
  try {
    // Two ways near Houten; way 3 crosses into the next tile east (lon 5.19 -> 5.21, boundary at 5.19+).
    const opl = [
      'n1 T x5.1700000 y52.0300000',
      'n2 Thighway=give_way,note=dropped x5.1710000 y52.0301000',
      'n3 T x5.1720000 y52.0302000',
      'n4 T x5.2050000 y52.0303000',
      'n9 T x5.1000000 y52.1000000',
      'w1 Thighway=residential,name=Edelsteen,lit=yes Nn1,n2,n3',
      'w2 Thighway=service,service=driveway Nn3,n9',
      'w3 Thighway=secondary,maxspeed=70 Nn3,n4',
      'w4 Tbuilding=yes Nn1,n9',
    ].join('\n');
    writeFileSync(join(dir, 'in.opl'), opl);
    const out = join(dir, 'site');
    const r = await build(join(dir, 'in.opl'), out, '2026-12-01T00:00:00Z');
    assert.equal(r.ways, 2);
    assert.equal(r.nodes, 4);
    const meta = JSON.parse(readFileSync(join(out, 'v1', 'meta.json'), 'utf8'));
    assert.deepEqual(meta.tiles, ['172_2601', '173_2601']);
    assert.equal(meta.osmTimestamp, '2026-12-01T00:00:00Z');

    const els = decode(JSON.parse(readFileSync(join(out, 'v1', 't', '172_2601.json'), 'utf8')));
    const ways = els.filter((e) => e.type === 'way');
    assert.deepEqual(ways.map((w) => w.id).sort(), [1, 3]);
    assert.deepEqual(ways.find((w) => w.id === 1).tags, { highway: 'residential', name: 'Edelsteen' });
    const n2 = els.find((e) => e.id === 2);
    assert.deepEqual(n2.tags, { highway: 'give_way' });
    assert.equal(n2.lat, 52.0301);
    assert.equal(n2.lon, 5.171);

    const east = decode(JSON.parse(readFileSync(join(out, 'v1', 't', '173_2601.json'), 'utf8')));
    assert.deepEqual(east.filter((e) => e.type === 'way').map((w) => w.id), [3]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
