'use client';

import { geoGraticule10, geoPath } from 'd3-geo';
import { type PointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import { mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import world from 'world-atlas/countries-110m.json';
import { createUnrollProjection, withShortSegments } from '@/app/lib/unrollProjection';
import styles from './Globe.module.css';

export type GlobePoint = { lat: number; lon: number };
type Rotation = [lambda: number, phi: number];

const PADDING = 4;
const TURN_MS = 2000;
// How far away the globe starts before it first turns to the visitor.
const SPIN_IN_DEGREES = 110;
// Tilting further than this makes it hard to tell which part of the world is up.
const MAX_TILT = 40;

const topology = world as unknown as Topology<{ countries: GeometryCollection }>;
const COUNTRIES = topology.objects.countries;
// ISO numeric codes. The site names both places Palestine, so the line between them is left out.
const DRAWN_AS_ONE = new Set(['376', '275']);

const graticule = withShortSegments(geoGraticule10());
const coastlines = withShortSegments(mesh(topology, COUNTRIES, (a, b) => a === b));
const borders = withShortSegments(mesh(
  topology,
  COUNTRIES,
  (a, b) => a !== b && !(DRAWN_AS_ONE.has(String(a.id)) && DRAWN_AS_ONE.has(String(b.id))),
));

const { projection, setView, outline } = createUnrollProjection();
const path = geoPath(projection).digits(1);

const clampTilt = (degrees: number) => Math.max(-MAX_TILT, Math.min(MAX_TILT, degrees));
const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
/** The same turn expressed as -180 to 180, so the globe takes the short way round. */
const shortestTurn = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;

type GlobeProps = {
  point: GlobePoint | null;
  /** Unrolls the globe into a flat world map. */
  flat: boolean;
  label: string;
};

/** Wireframe globe that turns to face `point`, can be dragged, and unrolls into a map. */
export default function Globe({ point, flat, label }: GlobeProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const outlineRef = useRef<SVGPathElement>(null);
  const graticuleRef = useRef<SVGPathElement>(null);
  const bordersRef = useRef<SVGPathElement>(null);
  const coastRef = useRef<SVGPathElement>(null);
  const markerRef = useRef<SVGGElement>(null);

  const rotationRef = useRef<Rotation>([0, -15]);
  const unrollRef = useRef(0);
  const frameRef = useRef(0);
  const hasFacedPointRef = useRef(false);
  const dragRef = useRef<{ x: number; y: number; rotation: Rotation } | null>(null);
  const [inView, setInView] = useState(false);

  const lat = point?.lat;
  const lon = point?.lon;

  // Writes straight to the SVG: React would otherwise re-render on every frame.
  const draw = useCallback(() => {
    const svg = svgRef.current;
    if (!svg || !svg.clientWidth) return;
    const { clientWidth: width, clientHeight: height } = svg;
    setView({ width, height, padding: PADDING, rotation: rotationRef.current, unroll: unrollRef.current });
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    outlineRef.current?.setAttribute('d', outline());
    graticuleRef.current?.setAttribute('d', path(graticule) ?? '');
    bordersRef.current?.setAttribute('d', path(borders) ?? '');
    coastRef.current?.setAttribute('d', path(coastlines) ?? '');

    const marker = markerRef.current;
    if (!marker || lat === undefined || lon === undefined) return;
    // A point on the far side is clipped away, which leaves its path empty.
    const visible = path({ type: 'Point', coordinates: [lon, lat] }) !== null;
    const position = projection([lon, lat]);
    marker.style.display = position && visible ? '' : 'none';
    if (position) marker.setAttribute('transform', `translate(${position[0]},${position[1]})`);
  }, [lat, lon]);

  useEffect(() => {
    const observer = new ResizeObserver(draw);
    observer.observe(svgRef.current!);
    return () => observer.disconnect();
  }, [draw]);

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
    const facing: Rotation = hasPoint ? [-lon, clampTilt(-lat)] : rotationRef.current;
    // The flat map uses the familiar layout, with Greenwich in the middle.
    const target: Rotation = flat ? [0, 0] : facing;
    const targetUnroll = flat ? 1 : 0;

    if (hasPoint && !flat && !hasFacedPointRef.current) {
      rotationRef.current = [target[0] - SPIN_IN_DEGREES, target[1]];
    }

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      rotationRef.current = target;
      unrollRef.current = targetUnroll;
      if (hasPoint) hasFacedPointRef.current = true;
      draw();
      return;
    }

    draw();
    if (!inView) return;

    if (hasPoint) hasFacedPointRef.current = true;
    const from = rotationRef.current;
    const fromUnroll = unrollRef.current;
    const turn = shortestTurn(target[0] - from[0]);
    const tilt = target[1] - from[1];
    const startedAt = performance.now();

    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - startedAt) / TURN_MS));
      const eased = easeInOut(progress);
      rotationRef.current = [from[0] + turn * eased, from[1] + tilt * eased];
      unrollRef.current = fromUnroll + (targetUnroll - fromUnroll) * eased;
      draw();
      if (progress < 1) frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frameRef.current);
  }, [draw, flat, inView, lat, lon]);

  function startDrag(event: PointerEvent<SVGSVGElement>) {
    // A drag stops the current turn, which mid-unroll would leave it half open.
    if (event.button !== 0 || unrollRef.current !== (flat ? 1 : 0)) return;
    cancelAnimationFrame(frameRef.current);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { x: event.clientX, y: event.clientY, rotation: rotationRef.current };
  }

  function drag(event: PointerEvent<SVGSVGElement>) {
    const start = dragRef.current;
    if (!start) return;
    const degreesPerPixel = 180 / (Math.PI * projection.scale());
    rotationRef.current = [
      start.rotation[0] + (event.clientX - start.x) * degreesPerPixel,
      // Tilting a flat map only skews it, so that one slides sideways.
      flat ? 0 : clampTilt(start.rotation[1] - (event.clientY - start.y) * degreesPerPixel),
    ];
    draw();
  }

  function endDrag() {
    dragRef.current = null;
  }

  return (
    <svg
      ref={svgRef}
      className={styles.globe}
      role="img"
      aria-label={label}
      onPointerDown={startDrag}
      onPointerMove={drag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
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
  );
}
