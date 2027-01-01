import { geoDistance } from 'd3-geo';
import type { MultiLineString, Position } from 'geojson';

/** A round patch of the globe; radius in radians. */
export type Cap = { center: [lon: number, lat: number]; radius: number };

// Short enough that most of the world can be skipped when zoomed in.
const POINTS_PER_PIECE = 40;

/** Cuts lines into pieces that remember where they are, so far-off ones need not be drawn. */
export function splitIntoPieces(lines: MultiLineString) {
  const pieces: { line: Position[]; cap: Cap }[] = [];
  for (const line of lines.coordinates) {
    for (let start = 0; start < line.length - 1; start += POINTS_PER_PIECE) {
      // One extra point, so neighbouring pieces still meet.
      const piece = line.slice(start, start + POINTS_PER_PIECE + 1);
      const center = piece[piece.length >> 1] as [number, number];
      const radius = Math.max(...piece.map(point => geoDistance(center, point as [number, number])));
      pieces.push({ line: piece, cap: { center, radius } });
    }
  }

  return {
    touching(visible: Cap): MultiLineString {
      return {
        type: 'MultiLineString',
        coordinates: pieces
          .filter(({ cap }) => geoDistance(cap.center, visible.center) <= cap.radius + visible.radius)
          .map(({ line }) => line),
      };
    },
  };
}
