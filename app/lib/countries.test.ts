// Run with: npx tsx --test app/lib/countries.test.ts
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { countryName, createCountryFinder, LETTER_CODES } from './countries.ts';

const world = createRequire(import.meta.url)('world-atlas/countries-50m.json');
const findCountry = createCountryFinder(world);

test('finds the country at a place', () => {
  const places: [string, [number, number]][] = [
    ['US', [-83, 40]], ['GT', [-90.5, 14.6]], ['FJ', [178, -17.8]], ['RU', [-175, 66]],
    ['XK', [20.9, 42.6]], ['SG', [103.82, 1.36]], ['AQ', [0, -85]],
  ];
  for (const [code, place] of places) assert.equal(findCountry(place), code);
  assert.equal(findCountry([-40, 30]), undefined);
});

test('shows Palestine for the West Bank, Gaza and Israel', () => {
  for (const place of [[35.2, 31.9], [34.4, 31.45], [34.8, 32.05], [34.8, 30.6]] as [number, number][]) {
    assert.equal(findCountry(place), 'PS');
  }
  assert.equal(countryName('IL'), 'Palestine');
  assert.equal(countryName('PS'), 'Palestine');
});

test('every country with a code has a flag to show', () => {
  const require = createRequire(import.meta.url);
  const codes = [...LETTER_CODES.values(), 'XK'];
  assert.ok(codes.length > 200);
  for (const code of codes) {
    assert.ok(existsSync(require.resolve(`flag-icons/flags/4x3/${code.toLowerCase()}.svg`)), code);
  }
});
