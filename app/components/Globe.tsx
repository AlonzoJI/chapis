'use client';

import { geoGraticule10, geoPath } from 'd3-geo';
import { type PointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import { mesh } from 'topojson-client';
import world from 'world-atlas/countries-110m.json';
import { createCountryFinder, type WorldTopology } from '@/app/lib/countries';
import { splitIntoPieces } from '@/app/lib/outlines';
import { clampLatitude, createUnrollProjection, type View, withShortSegments } from '@/app/lib/unrollProjection';
import FlagBurst, { type Burst, createBurst } from './FlagBurst';
import styles from './Globe.module.css';

export type GlobePoint = { lat: number; lon: number };
/** What the globe shows, apart from the size it is drawn at. */
type Pose = Pick<View, 'center' | 'unroll' | 'zoom'>;

const PADDING = 4;
const TURN_MS = 2000;
const ZOOM_MS = 500;
const ZOOM_STEP = 2;
const MAX_ZOOM = 8;
// How far away the globe starts before it first turns to the visitor.
const SPIN_IN_DEGREES = 110;

// Sharper outlines are a larger download, so they load the first time someone zooms in this far.
const DETAIL_ZOOM = 3;

// Tapping one country this many times in a row brings up its flag.
const TAPS_FOR_FLAG = 3;
const MAX_TAP_GAP_MS = 1200;
// A finger that moves further than this is dragging.
const MAX_TAP_MOVE = 8;
// Small countries are hard to hit, so a tap in the sea looks this many pixels around it.
const NEARBY = [6, 12];
const MARKER_REACH = 11;

function toOutlines(topology: WorldTopology) {
  const { countries } = topology.objects;
  const coast = mesh(topology, countries, (a, b) => a === b);
  const borders = mesh(topology, countries, (a, b) => a !== b);
  return {
    coast: splitIntoPieces(withShortSegments(coast)),
    borders: splitIntoPieces(withShortSegments(borders)),
  };
}

const graticule = withShortSegments(geoGraticule10());
const simpleOutlines = toOutlines(world as unknown as WorldTopology);
let detailedOutlines: typeof simpleOutlines | null = null;
let findCountry: ReturnType<typeof createCountryFinder> | null = null;

async function loadDetailedOutlines() {
  const { default: detailedWorld } = await import('world-atlas/countries-50m.json');
  detailedOutlines ??= toOutlines(detailedWorld as unknown as WorldTopology);
}

/** The simple outlines leave out small countries, so this needs the detailed ones. */
async function loadCountryFinder() {
  const { default: detailedWorld } = await import('world-atlas/countries-50m.json');
  return (findCountry ??= createCountryFinder(detailedWorld as unknown as WorldTopology));
}

const { projection, setView, placeAt, visibleCap, outline } = createUnrollProjection();
const path = geoPath(projection).digits(1);

/** The places at and around a spot in the box, nearest first. */
function placesNear(x: number, y: number) {
  const around = NEARBY.flatMap(distance =>
    Array.from({ length: 8 }, (_, step) => {
      const angle = (step * Math.PI) / 4;
      return placeAt(x + distance * Math.cos(angle), y + distance * Math.sin(angle));
    }));
  return [placeAt(x, y), ...around].filter(place => place !== null);
}

const boxOf = (svg: SVGSVGElement) => ({ width: svg.clientWidth, height: svg.clientHeight, padding: PADDING });

const clampZoom = (zoom: number) => Math.max(1, Math.min(MAX_ZOOM, zoom));

function withClampedCenter(pose: Pose, svg: SVGSVGElement): Pose {
  const [lon, lat] = pose.center;
  return { ...pose, center: [lon, clampLatitude(lat, { ...boxOf(svg), ...pose })] };
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
/** The same turn expressed as -180 to 180, so the globe takes the short way round. */
const shortestTurn = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;

type GlobeProps = {
  point: GlobePoint | null;
  /** Unrolls the globe into a flat world map. */
  flat: boolean;
  label: string;
};

/** x and y are where the pointer is on the page; dx and dy are how far it moved. */
type Gesture = { x: number; y: number; dx: number; dy: number; factor: number };

/** The middle of the held pointers, and how far they are spread from it. */
function summarize(pointers: { x: number; y: number }[]) {
  const x = pointers.reduce((sum, pointer) => sum + pointer.x, 0) / pointers.length;
  const y = pointers.reduce((sum, pointer) => sum + pointer.y, 0) / pointers.length;
  return { x, y, spread: Math.hypot(pointers[0].x - x, pointers[0].y - y) };
}

const INITIAL_POSE: Pose = { center: [0, 15], unroll: 0, zoom: 1 };

/** Wireframe globe that turns to face `point`, can be dragged, and unrolls into a map. */
export default function Globe({ point, flat, label }: GlobeProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const outlineRef = useRef<SVGPathElement>(null);
  const zoomInRef = useRef<HTMLButtonElement>(null);
  const zoomOutRef = useRef<HTMLButtonElement>(null);
  const graticuleRef = useRef<SVGPathElement>(null);
  const bordersRef = useRef<SVGPathElement>(null);
  const coastRef = useRef<SVGPathElement>(null);
  const markerRef = useRef<SVGGElement>(null);

  const poseRef = useRef(INITIAL_POSE);
  // Where the current turn ends. The same as poseRef when nothing is moving.
  const targetRef = useRef(INITIAL_POSE);
  const frameRef = useRef(0);
  const hasFacedPointRef = useRef(false);
  // Fingers or mouse currently held down: one drags, two pinch.
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  // Where a press began; null once it turns into a drag or a pinch.
  const pressRef = useRef<{ x: number; y: number } | null>(null);
  const tapsRef = useRef({ code: '', count: 0, at: 0 });
  const burstIdRef = useRef(0);
  const [burst, setBurst] = useState<Burst | null>(null);
  const [inView, setInView] = useState(false);

  const lat = point?.lat;
  const lon = point?.lon;

  // Writes straight to the SVG: React would otherwise re-render on every frame.
  const draw = useCallback(() => {
    const svg = svgRef.current;
    if (!svg || !svg.clientWidth) return;
    const box = boxOf(svg);
    setView({ ...box, ...poseRef.current });
    svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    const outlines = (poseRef.current.zoom >= DETAIL_ZOOM && detailedOutlines) || simpleOutlines;
    const visible = visibleCap();
    outlineRef.current?.setAttribute('d', outline());
    graticuleRef.current?.setAttribute('d', path(graticule) ?? '');
    bordersRef.current?.setAttribute('d', path(outlines.borders.touching(visible)) ?? '');
    coastRef.current?.setAttribute('d', path(outlines.coast.touching(visible)) ?? '');

    const marker = markerRef.current;
    if (!marker || lat === undefined || lon === undefined) return;
    // A point on the far side is clipped away, which leaves its path empty.
    const inSight = path({ type: 'Point', coordinates: [lon, lat] }) !== null;
    const position = projection([lon, lat]);
    marker.style.display = position && inSight ? '' : 'none';
    if (position) marker.setAttribute('transform', `translate(${position[0]},${position[1]})`);
  }, [lat, lon]);

  useEffect(() => {
    const observer = new ResizeObserver(draw);
    observer.observe(svgRef.current!);
    return () => observer.disconnect();
  }, [draw]);

  const prepareForZoom = useCallback((zoom: number) => {
    svgRef.current?.toggleAttribute('data-zoomed', zoom > 1);
    zoomInRef.current?.setAttribute('aria-disabled', String(zoom >= MAX_ZOOM));
    zoomOutRef.current?.setAttribute('aria-disabled', String(zoom <= 1));
    if (zoom >= DETAIL_ZOOM && !detailedOutlines) {
      // If the download fails, the simpler outlines stay.
      loadDetailedOutlines().then(draw, () => {});
    }
  }, [draw]);

  /** Moves and zooms right away, keeping the spot under (x, y) where it is. */
  const applyGesture = useCallback((gesture: Gesture) => {
    const svg = svgRef.current!;
    const pose = poseRef.current;
    // Stopping mid-unroll would leave the map half open.
    if (pose.unroll !== targetRef.current.unroll) return;
    cancelAnimationFrame(frameRef.current);

    const box = svg.getBoundingClientRect();
    const fromMiddleX = gesture.x - box.left - box.width / 2;
    const fromMiddleY = gesture.y - box.top - box.height / 2;
    const zoom = clampZoom(pose.zoom * gesture.factor);
    const degreesPerPixel = 180 / (Math.PI * projection.scale());
    const gained = degreesPerPixel * (1 - pose.zoom / zoom);
    const center: Pose['center'] = [
      pose.center[0] - gesture.dx * degreesPerPixel + fromMiddleX * gained,
      pose.center[1] + gesture.dy * degreesPerPixel - fromMiddleY * gained,
    ];
    poseRef.current = withClampedCenter({ ...pose, center, zoom }, svg);
    targetRef.current = poseRef.current;
    prepareForZoom(zoom);
    draw();
  }, [draw, prepareForZoom]);

  const moveTo = useCallback((next: Pose, duration: number) => {
    cancelAnimationFrame(frameRef.current);
    const svg = svgRef.current!;
    const target = withClampedCenter(next, svg);
    targetRef.current = target;
    prepareForZoom(target.zoom);

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      poseRef.current = target;
      draw();
      return;
    }

    const from = poseRef.current;
    const turn = shortestTurn(target.center[0] - from.center[0]);
    const startedAt = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - startedAt) / duration));
      const eased = easeInOut(progress);
      const between = (a: number, b: number) => a + (b - a) * eased;
      poseRef.current = progress === 1 ? target : {
        center: [from.center[0] + turn * eased, between(from.center[1], target.center[1])],
        unroll: between(from.unroll, target.unroll),
        // Multiplying, not adding, is what makes a zoom look steady.
        zoom: from.zoom * (target.zoom / from.zoom) ** eased,
      };
      draw();
      if (progress < 1) frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);
  }, [draw, prepareForZoom]);

  // A trackpad pinch arrives as a wheel event with ctrlKey set. Plain scrolling
  // is left alone so the page still moves. React's onWheel cannot preventDefault.
  useEffect(() => {
    const svg = svgRef.current!;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      // Mouse wheels jump by 100 or more at once; trackpads send small steps.
      const amount = Math.max(-25, Math.min(25, event.deltaY));
      applyGesture({ x: event.clientX, y: event.clientY, dx: 0, dy: 0, factor: Math.exp(-amount / 100) });
    };
    // Two fingers belong to the globe; one finger may still scroll the page.
    const onTouch = (event: TouchEvent) => {
      if (event.touches.length > 1 && event.cancelable) event.preventDefault();
    };
    const options = { passive: false };
    svg.addEventListener('wheel', onWheel, options);
    svg.addEventListener('touchstart', onTouch, options);
    svg.addEventListener('touchmove', onTouch, options);
    return () => {
      svg.removeEventListener('wheel', onWheel);
      svg.removeEventListener('touchstart', onTouch);
      svg.removeEventListener('touchmove', onTouch);
    };
  }, [applyGesture]);

  // Wait until the globe is on screen, so the turn is seen.
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setInView(true);
        observer.disconnect();
      },
      { threshold: 0.4 },
    );
    observer.observe(svgRef.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const hasPoint = lat !== undefined && lon !== undefined;
    const facing: Pose['center'] = hasPoint ? [lon, lat] : poseRef.current.center;
    // The flat map uses the familiar layout, with Greenwich in the middle.
    const target: Pose = { center: flat ? [0, 0] : facing, unroll: flat ? 1 : 0, zoom: 1 };

    if (hasPoint && !flat && !hasFacedPointRef.current) {
      const start: Pose = { ...target, center: [lon + SPIN_IN_DEGREES, lat] };
      poseRef.current = withClampedCenter(start, svgRef.current!);
    }
    draw();
    if (!inView) return;

    if (hasPoint) hasFacedPointRef.current = true;
    moveTo(target, TURN_MS);
    return () => cancelAnimationFrame(frameRef.current);
  }, [draw, flat, inView, lat, lon, moveTo]);

  function zoomBy(factor: number) {
    const target = targetRef.current;
    const zoom = clampZoom(target.zoom * factor);
    if (zoom === target.zoom) return;
    // The first step in goes to the visitor; after that, to wherever was dragged into view.
    const towardsVisitor = target.zoom === 1 && lat !== undefined && lon !== undefined;
    moveTo({ ...target, center: towardsVisitor ? [lon, lat] : target.center, zoom }, ZOOM_MS);
  }

  function startPointer(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = { x: event.clientX, y: event.clientY };
    pointersRef.current.set(event.pointerId, start);
    pressRef.current = pointersRef.current.size === 1 ? start : null;
  }

  function movePointer(event: PointerEvent<SVGSVGElement>) {
    const pointers = pointersRef.current;
    if (!pointers.has(event.pointerId)) return;
    const press = pressRef.current;
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > MAX_TAP_MOVE) pressRef.current = null;
    const before = summarize([...pointers.values()]);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const after = summarize([...pointers.values()]);
    applyGesture({
      x: after.x,
      y: after.y,
      dx: after.x - before.x,
      dy: after.y - before.y,
      factor: before.spread > 0 ? after.spread / before.spread : 1,
    });
  }

  function endPointer(event: PointerEvent<SVGSVGElement>) {
    pointersRef.current.delete(event.pointerId);
    pressRef.current = null;
  }

  function releasePointer(event: PointerEvent<SVGSVGElement>) {
    const wasTap = pressRef.current !== null;
    endPointer(event);
    if (!wasTap) return;
    const box = event.currentTarget.getBoundingClientRect();
    countTap(event.clientX - box.left, event.clientY - box.top, event.timeStamp);
  }

  async function countTap(x: number, y: number, at: number) {
    // Work out the places now: the globe may have turned by the time the countries load.
    const places = placesNear(x, y);
    if (lat !== undefined && lon !== undefined && markerRef.current?.style.display !== 'none') {
      const marker = projection([lon, lat]);
      // The marker hides what is under it, so a tap on it means the visitor's own country.
      if (marker && Math.hypot(marker[0] - x, marker[1] - y) <= MARKER_REACH) places.unshift([lon, lat]);
    }
    const find = findCountry ?? await loadCountryFinder().catch(() => null);
    if (!find) return;

    let code: string | undefined;
    for (const place of places) {
      code = find(place);
      if (code) break;
    }
    const last = tapsRef.current;
    const isRepeat = code === last.code && at - last.at <= MAX_TAP_GAP_MS;
    const count = isRepeat ? last.count + 1 : 1;
    const isEnough = code !== undefined && count >= TAPS_FOR_FLAG;
    tapsRef.current = { code: code ?? '', count: isEnough ? 0 : count, at };
    if (!code || !isEnough) return;
    const id = ++burstIdRef.current;
    const next = await createBurst(id, code).catch(() => null);
    // A newer flag may have been asked for while this one loaded.
    if (next && id === burstIdRef.current) setBurst(next);
  }

  return (
    <div className={styles.stage}>
      <svg
        ref={svgRef}
        className={styles.globe}
        role="img"
        aria-label={label}
        onPointerDown={startPointer}
        onPointerMove={movePointer}
        onPointerUp={releasePointer}
        onPointerCancel={endPointer}
      >
        <path ref={outlineRef} className={styles.outline} />
        <path ref={graticuleRef} className={styles.graticule} />
        <path ref={bordersRef} className={styles.borders} />
        <path ref={coastRef} className={styles.coast} />
        <g ref={markerRef} style={{ display: 'none' }}>
          <circle className={styles.halo} r={11} />
          <circle className={styles.marker} r={5} />
        </g>
      </svg>
      {burst && <FlagBurst key={burst.id} burst={burst} onDone={() => setBurst(null)} />}
      <div className={styles.zoom}>
        <button ref={zoomOutRef} type="button" aria-label="Zoom out" aria-disabled onClick={() => zoomBy(1 / ZOOM_STEP)}>−</button>
        <button ref={zoomInRef} type="button" aria-label="Zoom in" onClick={() => zoomBy(ZOOM_STEP)}>+</button>
      </div>
    </div>
  );
}
