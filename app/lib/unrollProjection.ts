import { geoClipAntimeridian, geoClipRectangle, geoDistance, geoInterpolate, geoProjection } from 'd3-geo';
import type { MultiLineString, Position } from 'geojson';
import type { Cap } from './outlines';

// A projection that flattens from a globe (unroll 0) to a world map (unroll 1).
// Think of peeling a label off a ball: the surface is drawn on a larger and
// larger sphere, so it curves less and more of the far side comes into view,
// until the sphere is so large that the sheet is flat.

const HALF_PI = Math.PI / 2;
const EDGE_STEPS = 48;
// Exactly flat would divide by zero; this is flat to well under a pixel.
const MIN_CURVATURE = 1e-3;
const MAX_SEGMENT_DEGREES = 2.5;
// Lines and markers are kept this far past the box, so none are cut off in sight.
const OVERSCAN = 20;

/**
 * Splits long segments along the globe's surface. Clipping cuts a segment in a
 * straight line, which is only accurate when it is short, and d3's grid lines
 * have points up to 90 degrees apart.
 */
export function withShortSegments(lines: MultiLineString): MultiLineString {
  return {
    type: 'MultiLineString',
    coordinates: lines.coordinates.map(line =>
      line.flatMap((end, index): Position[] => {
        if (index === 0) return [end];
        const from = line[index - 1] as [number, number];
        const to = end as [number, number];
        const degrees = (geoDistance(from, to) * 180) / Math.PI;
        const pieces = Math.max(1, Math.ceil(degrees / MAX_SEGMENT_DEGREES));
        const along = geoInterpolate(from, to);
        return Array.from({ length: pieces }, (_, piece) =>
          piece === pieces - 1 ? end : along((piece + 1) / pieces));
      }),
    ),
  };
}

export type View = {
  width: number;
  height: number;
  padding: number;
  /** The place in the middle of the box, in degrees. */
  center: [lon: number, lat: number];
  /** 0 is a globe, 1 is a flat map. */
  unroll: number;
  /** 1 shows the whole globe or map. */
  zoom: number;
};

// Tilting a whole globe further than this makes it hard to tell which way is up.
const MAX_WHOLE_GLOBE_TILT = 40;

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
const toDegrees = (radians: number) => (radians * 180) / Math.PI;

/**
 * Keeps a centre latitude sensible for a fully rolled or unrolled view: a flat
 * map never shows space past its top or bottom, and a globe may only tilt all
 * the way to the poles once it is zoomed in.
 */
export function clampLatitude(lat: number, { width, height, padding, unroll, zoom }: Omit<View, 'center'>) {
  let limit: number;
  if (unroll === 1) {
    const scale = zoom * Math.min((width / 2 - padding) / Math.PI, (height / 2 - padding) / HALF_PI);
    limit = Math.max(0, 90 - toDegrees((height / 2 - padding) / scale));
  } else {
    limit = MAX_WHOLE_GLOBE_TILT + (90 - MAX_WHOLE_GLOBE_TILT) * Math.min(1, (zoom - 1) * 2);
  }
  return Math.max(-limit, Math.min(limit, lat));
}

export function createUnrollProjection() {
  let curvature = 1;
  let view: View = { width: 1, height: 1, padding: 0, center: [0, 0], unroll: 0, zoom: 1 };

  const raw = (lambda: number, phi: number): [number, number] => [
    (Math.cos(phi * curvature) * Math.sin(lambda * curvature)) / curvature,
    Math.sin(phi * curvature) / curvature,
  ];
  // Gives NaN for anything off the edge of the globe.
  raw.invert = (x: number, y: number): [number, number] => {
    const phi = Math.asin(y * curvature) / curvature;
    return [Math.asin((x * curvature) / Math.cos(phi * curvature)) / curvature, phi];
  };
  const projection = geoProjection(raw);

  // A globe looks at another latitude by tilting. A flat map would skew if it
  // tilted, so it slides up or down instead. Part way, it does some of each,
  // but never slides so far that its edge leaves a gap in the box.
  const middleY = (scale: number) => {
    const slide = scale * raw(0, toRadians(view.center[1] * view.unroll))[1];
    const room = Math.max(0, scale * raw(0, HALF_PI)[1] - (view.height / 2 - view.padding));
    return view.height / 2 + Math.max(-room, Math.min(room, slide));
  };

  /** Longitude, either side of the centre, where the surface turns out of sight. */
  const edgeLongitude = () => Math.min(Math.PI, HALF_PI / curvature);

  return {
    projection,

    /** The place drawn at a spot in the box, or null when there is none. */
    placeAt(x: number, y: number): [lon: number, lat: number] | null {
      const place = projection.invert?.([x, y]);
      if (!place || place.some(Number.isNaN)) return null;
      // Past the edge of the flat map, longitude wraps round to somewhere else.
      const drawn = projection(place);
      return drawn && Math.hypot(drawn[0] - x, drawn[1] - y) < 1 ? place : null;
    },

    /** At zoom 1 the drawing fills the box at every stage of the unroll. */
    setView(next: View) {
      view = next;
      curvature = Math.max(MIN_CURVATURE, 1 - view.unroll);
      const edge = edgeLongitude();
      const [halfWidth] = raw(edge, 0);
      const [, halfHeight] = raw(0, HALF_PI);
      const clipToVisible = geoClipRectangle(-edge, -HALF_PI, edge, HALF_PI);
      const scale = view.zoom * Math.min(
        (view.width / 2 - view.padding) / halfWidth,
        (view.height / 2 - view.padding) / halfHeight,
      );
      const [lon, lat] = view.center;
      projection
        .rotate([-lon, -lat * (1 - view.unroll)])
        .translate([view.width / 2, middleY(scale)])
        .clipExtent([[-OVERSCAN, -OVERSCAN], [view.width + OVERSCAN, view.height + OVERSCAN]])
        .preclip(stream => geoClipAntimeridian(clipToVisible(stream)))
        .scale(scale);
    },

    /** A patch of the globe that covers everything in the box, and maybe a little more. */
    visibleCap(): Cap {
      const [lon, lat] = view.center;
      const scale = projection.scale();
      const slide = middleY(scale) - view.height / 2;
      const isFlat = view.unroll === 1;
      const reach = Math.hypot(view.width / 2 + OVERSCAN, view.height / 2 + OVERSCAN + (isFlat ? 0 : Math.abs(slide)));
      const bend = (reach / scale) * curvature;
      return {
        center: [lon, isFlat ? toDegrees(slide / scale) : lat * (1 - view.unroll)],
        radius: bend >= 1 ? Math.PI : Math.asin(bend) / curvature,
      };
    },

    /** SVG path of the edge: a circle for the globe, a rectangle for the map. */
    outline() {
      const edge = edgeLongitude();
      const scale = projection.scale();
      const side = (direction: 1 | -1) =>
        Array.from({ length: EDGE_STEPS + 1 }, (_, step) => {
          const phi = direction * (HALF_PI - (Math.PI * step) / EDGE_STEPS);
          const [x, y] = raw(direction * edge, phi);
          return `${(view.width / 2 + scale * x).toFixed(1)},${(middleY(scale) - scale * y).toFixed(1)}`;
        });
      return `M${[...side(1), ...side(-1)].join('L')}Z`;
    },
  };
}
