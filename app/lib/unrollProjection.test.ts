// Run with: npx tsx --test app/lib/unrollProjection.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { geoEqualEarth, geoGraticule10, geoOrthographic, geoPath } from 'd3-geo';
import { clampLatitude, createUnrollProjection, withShortSegments } from './unrollProjection.ts';

const BOX = { width: 552, height: 360, padding: 4 };
const PLACES: [number, number][] = [[-83, 40], [0, 0], [-60, -30], [-120, 65]];

function assertClose(actual: [number, number] | null, expected: [number, number] | null) {
  assert.ok(actual && expected);
  assert.ok(Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) < 0.5, `${actual} vs ${expected}`);
}

test('rolled up, it matches an orthographic globe', () => {
  const { projection, setView } = createUnrollProjection();
  setView({ ...BOX, center: [-83, 40], unroll: 0, zoom: 1 });
  const globe = geoOrthographic().rotate([83, -40]).translate([276, 180]).scale(176);
  for (const place of PLACES) assertClose(projection(place), globe(place));
});

test('rolled up, grid lines are cut off at the same place as on an orthographic globe', () => {
  const { projection, setView } = createUnrollProjection();
  for (const rotation of [[83, -40], [-13, 22], [-140, 35]] as [number, number][]) {
    setView({ ...BOX, center: [-rotation[0], -rotation[1]], unroll: 0, zoom: 1 });
    const globe = geoOrthographic().rotate(rotation).translate([276, 180]).scale(176).clipAngle(90);
    const expected = geoPath(globe).measure(geoGraticule10());
    const actual = geoPath(projection).measure(withShortSegments(geoGraticule10()));
    assert.ok(Math.abs(actual / expected - 1) < 0.005, `${actual} vs ${expected}`);
  }
});

test('unrolled, it matches an Equal Earth map that fills the width', () => {
  const { projection, setView } = createUnrollProjection();
  setView({ ...BOX, center: [0, 0], unroll: 1, zoom: 1 });
  const map = geoEqualEarth().fitExtent([[4, 4], [548, 356]], { type: 'Sphere' });
  for (const place of PLACES) assertClose(projection(place), map(place));
});

test('the drawing stays inside the box at every stage', () => {
  const { projection, setView, outline } = createUnrollProjection();
  for (const box of [BOX, { width: 342, height: 342, padding: 4 }]) {
    for (let unroll = 0; unroll <= 1; unroll += 0.05) {
      setView({ ...box, center: [-83 * (1 - unroll), 40 * (1 - unroll)], unroll, zoom: 1 });
      const [[left, top], [right, bottom]] = geoPath(projection).bounds(geoGraticule10());
      assert.ok(left >= 3 && top >= 3, `unroll ${unroll}`);
      assert.ok(right <= box.width - 3 && bottom <= box.height - 3, `unroll ${unroll}`);
      assert.doesNotMatch(outline(), /NaN|Infinity/);
    }
  }
});

test('the centre stays in the middle of the box when zoomed in', () => {
  const { projection, setView } = createUnrollProjection();
  for (const unroll of [0, 1]) {
    for (const zoom of [3, 8]) {
      setView({ ...BOX, center: [-83, 30], unroll, zoom });
      assertClose(projection([-83, 30]), [276, 180]);
    }
  }
});

test('a flat map never shows space past its top edge', () => {
  const { projection, setView } = createUnrollProjection();
  assert.equal(clampLatitude(60, { ...BOX, unroll: 1, zoom: 1 }), 0);
  for (const zoom of [2, 4, 8]) {
    const lat = clampLatitude(90, { ...BOX, unroll: 1, zoom });
    setView({ ...BOX, center: [0, lat], unroll: 1, zoom });
    assertClose(projection([0, 90]), [276, BOX.padding]);
  }
});

test('a globe tilts to the poles only once zoomed in', () => {
  assert.equal(clampLatitude(90, { ...BOX, unroll: 0, zoom: 1 }), 40);
  assert.equal(clampLatitude(-90, { ...BOX, unroll: 0, zoom: 2 }), -90);
});

test('a spot in the box leads back to the place drawn there', () => {
  const { projection, setView, placeAt } = createUnrollProjection();
  for (const unroll of [0, 0.5, 1]) {
    for (const zoom of [1, 8]) {
      setView({ width: 552, height: 360, padding: 4, center: [35, 30], unroll, zoom });
      const [x, y] = projection([37, 32])!;
      const [lon, lat] = placeAt(x, y)!;
      assert.ok(Math.abs(lon - 37) < 1e-4 && Math.abs(lat - 32) < 1e-4, `${unroll} ${zoom}: ${lon}, ${lat}`);
    }
    setView({ width: 552, height: 360, padding: 4, center: [0, 0], unroll, zoom: 1 });
    assert.equal(placeAt(1, 1), null);
  }
});

test('on a flat map, the place under the pointer stays there through a drag or pinch', () => {
  const { projection, setView, placeAt, centerAfterGesture } = createUnrollProjection();
  setView({ ...BOX, center: [20, 30], unroll: 1, zoom: 3 });
  const held = placeAt(400, 100)!;
  for (const zoom of [3, 4]) {
    setView({ ...BOX, center: [20, 30], unroll: 1, zoom: 3 });
    const center = centerAfterGesture({ x: 430, y: 120, dx: 30, dy: 20 }, zoom);
    setView({ ...BOX, center, unroll: 1, zoom });
    assertClose(projection(held), [430, 120]);
  }
});
