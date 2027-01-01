// Run with: npx tsx --test app/lib/outlines.test.ts
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { geoPath } from 'd3-geo';
import { mesh } from 'topojson-client';
import { splitIntoPieces } from './outlines.ts';
import { createUnrollProjection, withShortSegments } from './unrollProjection.ts';

const world = createRequire(import.meta.url)('world-atlas/countries-110m.json');
const coast = withShortSegments(mesh(world, world.objects.countries));

test('skipping what is out of view does not change what is drawn', () => {
  const pieces = splitIntoPieces(coast);
  const { projection, setView, visibleCap } = createUnrollProjection();
  const path = geoPath(projection);
  for (const center of [[-83, 40], [175, -38], [20, 75]] as [number, number][]) {
    for (const unroll of [0, 0.3, 0.7, 1]) {
      for (const zoom of [1, 3, 8]) {
        setView({ width: 552, height: 360, padding: 4, center, unroll, zoom });
        const all = path.measure(coast);
        const some = path.measure(pieces.touching(visibleCap()));
        assert.ok(Math.abs(some - all) <= 1e-6 * all + 1e-6, `${center} ${unroll} ${zoom}: ${some} vs ${all}`);
      }
    }
  }
});
