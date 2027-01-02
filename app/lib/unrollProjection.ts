import { geoClipAntimeridian, geoClipRectangle, geoDistance, geoEqualEarth, geoInterpolate, geoProjection } from 'd3-geo';
import type { MultiLineString, Position } from 'geojson';
import type { Cap } from './outlines';

// A projection that flattens from a globe (unroll 0) to a world map (unroll 1).
// Think of peeling a label off a ball: the surface is drawn on a larger and
// larger sphere, so it curves less and more of the far side comes into view,
// until the sphere is so large that the sheet is flat. On the way, its rows are
// resized and respaced to end as an Equal Earth map, which shows every country
// at its true relative size.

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

const equalEarth = geoEqualEarth().scale(1).translate([0, 0]);

/** How far up the Equal Earth map a latitude is, and how wide its row is per radian of longitude. */
function equalEarthRow(phi: number) {
  const [x, y] = equalEarth([toDegrees(1), toDegrees(phi)])!;
  return { width: x, height: -y };
}

/** The latitude drawn at a height, given heights that only ever grow from pole to pole. */
function latitudeAtHeight(height: number, heightOf: (phi: number) => number) {
  let south = -HALF_PI;
  let north = HALF_PI;
  for (let step = 0; step < 50; step++) {
    const middle = (south + north) / 2;
    if (heightOf(middle) < height) south = middle;
    else north = middle;
  }
  return (south + north) / 2;
}

const equalEarthHeight = (phi: number) => equalEarthRow(phi).height;
const EQUAL_EARTH_HALF_WIDTH = Math.PI * equalEarthRow(0).width;
const EQUAL_EARTH_HALF_HEIGHT = equalEarthHeight(HALF_PI);

/**
 * Keeps a centre latitude sensible for a fully rolled or unrolled view: a flat
 * map never shows space past its top or bottom, and a globe may only tilt all
 * the way to the poles once it is zoomed in.
 */
export function clampLatitude(lat: number, { width, height, padding, unroll, zoom }: Omit<View, 'center'>) {
  let limit: number;
  if (unroll === 1) {
    const halfHeight = height / 2 - padding;
    const scale = zoom * Math.min((width / 2 - padding) / EQUAL_EARTH_HALF_WIDTH, halfHeight / EQUAL_EARTH_HALF_HEIGHT);
    const room = EQUAL_EARTH_HALF_HEIGHT - halfHeight / scale;
    limit = room > 0 ? toDegrees(latitudeAtHeight(room, equalEarthHeight)) : 0;
  } else {
    limit = MAX_WHOLE_GLOBE_TILT + (90 - MAX_WHOLE_GLOBE_TILT) * Math.min(1, (zoom - 1) * 2);
  }
  return Math.max(-limit, Math.min(limit, lat));
}

export function createUnrollProjection() {
  let curvature = 1;
  let view: View = { width: 1, height: 1, padding: 0, center: [0, 0], unroll: 0, zoom: 1 };

  /** One line of latitude at the current stage, between its place on the globe and on the map. */
  const rowAt = (phi: number) => {
    const flat = equalEarthRow(phi);
    const between = (curved: number, end: number) => curved + (end - curved) * view.unroll;
    return {
      width: between(Math.cos(phi * curvature), flat.width),
      height: between(Math.sin(phi * curvature) / curvature, flat.height),
    };
  };
  const heightOf = (phi: number) => rowAt(phi).height;

  const raw = (lambda: number, phi: number): [number, number] => {
    const { width, height } = rowAt(phi);
    return [(width * Math.sin(lambda * curvature)) / curvature, height];
  };
  // Gives NaN for anything off the edge of the globe or past the poles.
  raw.invert = (x: number, y: number): [number, number] => {
    if (Math.abs(y) > heightOf(HALF_PI)) return [NaN, NaN];
    const phi = latitudeAtHeight(y, heightOf);
    return [Math.asin((x * curvature) / rowAt(phi).width) / curvature, phi];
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

    /** The centre that keeps the place under a pointer there, after it moved by (dx, dy) to (x, y). */
    centerAfterGesture({ x, y, dx, dy }: { x: number; y: number; dx: number; dy: number }, zoom: number): View['center'] {
      const [lon, lat] = view.center;
      const before = projection.scale();
      const after = (before * zoom) / view.zoom;
      const right = x - view.width / 2;
      const down = y - view.height / 2;
      const east = (right - dx) / before - right / after;
      const south = (down - dy) / before - down / after;
      if (view.unroll < 1) return [lon + toDegrees(east), lat - toDegrees(south)];

      const centerHeight = heightOf(toRadians(lat));
      const held = latitudeAtHeight(centerHeight - (down - dy) / before, heightOf);
      return [
        lon + toDegrees(east / rowAt(held).width),
        toDegrees(latitudeAtHeight(centerHeight - south, heightOf)),
      ];
    },

    /** A patch of the globe that covers everything in the box, and maybe a little more. */
    visibleCap(): Cap {
      const scale = projection.scale();
      const middle = middleY(scale);
      const north = latitudeAtHeight((middle + OVERSCAN) / scale, heightOf);
      const south = latitudeAtHeight((middle - view.height - OVERSCAN) / scale, heightOf);
      // Rows get narrower towards the poles, so the one nearest a pole fits the most longitude.
      const narrowest = rowAt(Math.max(Math.abs(north), Math.abs(south))).width;
      const bend = (((view.width / 2 + OVERSCAN) / scale) * curvature) / narrowest;
      const reach = bend < 1 ? Math.min(edgeLongitude(), Math.asin(bend) / curvature) : edgeLongitude();
      // Up to a quarter turn away, the corners are the furthest places in view.
      if (reach > HALF_PI) return { center: view.center, radius: Math.PI };
      const middleLat = view.center[1] * view.unroll;
      const corners = [north, south].map(phi => geoDistance([0, middleLat], [toDegrees(reach), toDegrees(phi)]));
      return { center: view.center, radius: Math.max(...corners) };
    },

    /** SVG path of the edge: a circle for the globe, flat ends and rounded sides for the map. */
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
