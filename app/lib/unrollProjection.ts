import { geoClipAntimeridian, geoClipRectangle, geoDistance, geoInterpolate, geoProjection } from 'd3-geo';
import type { MultiLineString, Position } from 'geojson';

// A projection that flattens from a globe (unroll 0) to a world map (unroll 1).
// Think of peeling a label off a ball: the surface is drawn on a larger and
// larger sphere, so it curves less and more of the far side comes into view,
// until the sphere is so large that the sheet is flat.

const HALF_PI = Math.PI / 2;
const EDGE_STEPS = 48;
// Exactly flat would divide by zero; this is flat to well under a pixel.
const MIN_CURVATURE = 1e-3;
const MAX_SEGMENT_DEGREES = 2.5;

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
  /** Degrees, as in d3's projection.rotate. */
  rotation: [lambda: number, phi: number];
  /** 0 is a globe, 1 is a flat map. */
  unroll: number;
};

export function createUnrollProjection() {
  let curvature = 1;
  let view: View = { width: 1, height: 1, padding: 0, rotation: [0, 0], unroll: 0 };

  const raw = (lambda: number, phi: number): [number, number] => [
    (Math.cos(phi * curvature) * Math.sin(lambda * curvature)) / curvature,
    Math.sin(phi * curvature) / curvature,
  ];
  const projection = geoProjection(raw);

  /** Longitude, either side of the centre, where the surface turns out of sight. */
  const edgeLongitude = () => Math.min(Math.PI, HALF_PI / curvature);

  return {
    projection,

    /** Sizes the drawing to fill the box at every stage of the unroll. */
    setView(next: View) {
      view = next;
      curvature = Math.max(MIN_CURVATURE, 1 - view.unroll);
      const edge = edgeLongitude();
      const [halfWidth] = raw(edge, 0);
      const [, halfHeight] = raw(0, HALF_PI);
      const clipToVisible = geoClipRectangle(-edge, -HALF_PI, edge, HALF_PI);
      projection
        .rotate(view.rotation)
        .translate([view.width / 2, view.height / 2])
        .preclip(stream => geoClipAntimeridian(clipToVisible(stream)))
        .scale(Math.min(
          (view.width / 2 - view.padding) / halfWidth,
          (view.height / 2 - view.padding) / halfHeight,
        ));
    },

    /** SVG path of the edge: a circle for the globe, a rectangle for the map. */
    outline() {
      const edge = edgeLongitude();
      const scale = projection.scale();
      const side = (direction: 1 | -1) =>
        Array.from({ length: EDGE_STEPS + 1 }, (_, step) => {
          const phi = direction * (HALF_PI - (Math.PI * step) / EDGE_STEPS);
          const [x, y] = raw(direction * edge, phi);
          return `${(view.width / 2 + scale * x).toFixed(1)},${(view.height / 2 - scale * y).toFixed(1)}`;
        });
      return `M${[...side(1), ...side(-1)].join('L')}Z`;
    },
  };
}
