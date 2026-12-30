'use client';

import type { ExpressionSpecification, StyleSpecification } from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import styles from './VisitorMap.module.css';

// ─── Visitor Map ──────────────────────────────────────────────────────
// Shows the CURRENT visitor where the PREVIOUS visitor came from. The
// server (/api/visit) atomically stores your location and returns whoever
// visited just before you. First-ever visitor falls back to their own
// location so the map is never empty.

// region is missing on visits stored before it was collected.
type Visitor = { city: string; region?: string; country: string; lat: number; lon: number; ts: number };

function timeAgo(ts: number) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

// Country codes whose displayed name differs from the browser's default.
const COUNTRY_NAMES: Record<string, string> = { IL: 'Palestine', PS: 'Palestine' };

function countryName(code: string) {
  if (COUNTRY_NAMES[code]) return COUNTRY_NAMES[code];
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code; // '??' when the lookup had no country
  }
}

function placeName({ city, region, country }: Visitor) {
  return [city, region !== city && region, countryName(country)].filter(Boolean).join(', ');
}

// City level. IP lookups are only accurate to about a city, so zooming in
// further would point at a street the visitor probably isn't on.
const VISITOR_ZOOM = 8;

// CARTO Positron, vector version: same look as the light_all raster tiles, but
// labels are data instead of pixels, so they can be changed. The key goes on
// as ?key= (not ?api_key=). Ref: carto.com/basemaps/apikey
const CARTO_KEY = process.env.NEXT_PUBLIC_CARTO_API_KEY ?? '';
const CARTO_STYLE_URL = 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';

function withCartoKey(url: string) {
  const parsed = new URL(url);
  if (!CARTO_KEY || !parsed.hostname.endsWith('.cartocdn.com')) return { url };
  parsed.searchParams.set('key', CARTO_KEY);
  return { url: parsed.href };
}

// Wikidata ids carried by the country labels in CARTO's tiles.
const ISRAEL_ID = 'Q801';
const PALESTINIAN_TERRITORIES_ID = 'Q219060';

// Labels Israel as Palestine, and drops the separate "Palestinian Territories"
// label so the name appears once.
function relabelCountries(style: StyleSpecification): StyleSpecification {
  return {
    ...style,
    layers: style.layers.map((layer) => {
      if (layer.type !== 'symbol' || !layer.id.startsWith('place_country')) return layer;
      const wikidataId: ExpressionSpecification = ['get', 'wikidata'];
      return {
        ...layer,
        filter: [
          'all',
          layer.filter ?? true,
          ['!=', wikidataId, PALESTINIAN_TERRITORIES_ID],
        ] as ExpressionSpecification,
        layout: {
          ...layer.layout,
          'text-field': [
            'case',
            ['==', wikidataId, ISRAEL_ID],
            'Palestine',
            layer.layout?.['text-field'] ?? '',
          ] as ExpressionSpecification,
        },
      };
    }),
  };
}

export default function VisitorMap() {
  const mapRef = useRef<HTMLDivElement>(null);
  // "previous" is who to display on the map. "isSelf" means we fell back to
  // the current visitor's own coordinates because no prior visitor exists.
  const [previous, setPrevious] = useState<Visitor | null>(null);
  const [isSelf, setIsSelf] = useState(false);
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let map: any = null;

    async function init() {
      // Seed the map with what the server already knows so tiles start loading
      // before the ipapi round-trip finishes.
      let seed: Visitor | null = null;
      try {
        const res = await fetch('/api/visit');
        const data = await res.json();
        seed = data.previous;
        if (typeof data.count === 'number') setCount(data.count);
        if (seed) setPrevious(seed);
      } catch {}

      const maplibregl = (await import('maplibre-gl')).default;
      await import('maplibre-gl/dist/maplibre-gl.css');

      const lat = seed?.lat ?? 20;
      const lon = seed?.lon ?? 0;

      map = new maplibregl.Map({
        container: mapRef.current!,
        center: [lon, lat],
        zoom: seed ? VISITOR_ZOOM : 2,
        interactive: true,
        attributionControl: { compact: true },
        transformRequest: withCartoKey,
      });
      map.setStyle(CARTO_STYLE_URL, {
        transformStyle: (_previous: StyleSpecification | undefined, next: StyleSpecification) => relabelCountries(next),
      });

      const addMarker = (lng: number, lt: number) => {
        const el = document.createElement('div');
        el.style.cssText = 'width:10px;height:10px;border-radius:50%;background:#3b82f6;border:2px solid #fff;box-shadow:0 0 0 2px rgba(59,130,246,0.35);cursor:default;';
        new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lng, lt]).addTo(map);
      };

      if (seed) map.on('load', () => addMarker(seed!.lon, seed!.lat));

      // Look up the current visitor's own coordinates, then register them as
      // the latest visitor. The server returns the visitor who came before us.
      try {
        const r = await fetch('https://ipapi.co/json/');
        const d = await r.json();
        if (typeof d.latitude !== 'number') return;

        const me: Omit<Visitor, 'ts'> = {
          city: d.city || d.region || 'Unknown',
          region: d.region || undefined,
          country: d.country_code || '??',
          lat: d.latitude,
          lon: d.longitude,
        };

        const res = await fetch('/api/visit', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(me),
        });
        const { count: newCount, previous: newPrev } = await res.json();
        if (typeof newCount === 'number') setCount(newCount);

        const display: Visitor = newPrev ?? { ...me, ts: Date.now() };
        setPrevious(display);
        setIsSelf(!newPrev);

        // If the server-returned previous visitor differs from our seed (or
        // there was no seed), reposition the map.
        if (!seed || seed.lat !== display.lat || seed.lon !== display.lon) {
          map.flyTo({ center: [display.lon, display.lat], zoom: VISITOR_ZOOM, duration: seed ? 1200 : 0 });
          map.once('idle', () => addMarker(display.lon, display.lat));
        }
      } catch {}
    }

    init();
    return () => { map?.remove(); };
  }, []);

  const statusLabel = previous
    ? (isSelf
        ? <>You’re the first here · {placeName(previous)}</>
        : <>{timeAgo(previous.ts)} · {placeName(previous)}</>)
    : 'Loading…';

  return (
    <div className={styles.widget}>
      <div className={styles.status}>
        <span className={styles.dot} data-live={previous ? 'true' : 'false'} aria-hidden />
        <span className={styles.label}>{statusLabel}</span>
        {count !== null && <span className={styles.count}>{count.toLocaleString()} visitors</span>}
      </div>
      <div ref={mapRef} className={styles.map} />
    </div>
  );
}
