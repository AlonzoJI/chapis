'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import siteStyles from '@/app/site.module.css';
import styles from './VisitorMap.module.css';

// Loaded separately so the country outlines stay out of the main bundle.
const Globe = dynamic(() => import('./Globe'), { ssr: false });

// ─── Visitor Map ──────────────────────────────────────────────────────
// Shows the CURRENT visitor where the PREVIOUS visitor came from. The
// server (/api/visit) atomically stores your location and returns whoever
// visited just before you. First-ever visitor falls back to their own
// location so the globe is never empty.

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

export default function VisitorMap() {
  // "previous" is who to display on the globe. "isSelf" means we fell back to
  // the current visitor's own coordinates because no prior visitor exists.
  const [previous, setPrevious] = useState<Visitor | null>(null);
  const [isSelf, setIsSelf] = useState(false);
  const [isFlat, setIsFlat] = useState(false);
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    async function init() {
      // Show what the server already knows before the ipapi round-trip finishes.
      try {
        const res = await fetch('/api/visit');
        const data = await res.json();
        if (typeof data.count === 'number') setCount(data.count);
        if (data.previous) setPrevious(data.previous);
      } catch {}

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
      } catch {}
    }

    init();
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
      <div className={styles.globe}>
        <Globe
          point={previous}
          flat={isFlat}
          label={`${isFlat ? 'World map' : 'Globe'}${previous ? ` with a marker on ${placeName(previous)}` : ''}`}
        />
      </div>
      <div className={styles.actions}>
        <button type="button" className={siteStyles.moreButton} onClick={() => setIsFlat(flat => !flat)}>
          {isFlat ? 'roll into globe' : 'unroll globe'}
        </button>
      </div>
    </div>
  );
}
