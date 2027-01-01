'use client';

import { type CSSProperties, useEffect, useRef } from 'react';
import { countryName } from '@/app/lib/countries';
import { FLAG_HEIGHT, FLAG_SCALE, FLAG_WIDTH, type FlagImage, loadFlagImage } from '@/app/lib/flagImage';
import styles from './FlagBurst.module.css';

const PIECES = 44;
// How far the loose end of the flag swings, and how many waves fit along it.
const SWING = 9;
const WAVES = 1.3;
const WAVE_MS = 900;

export type Burst = { id: number; code: string; flag: FlagImage; confetti: CSSProperties[] };

export async function createBurst(id: number, code: string): Promise<Burst> {
  const flag = await loadFlagImage(code);
  const between = (low: number, high: number) => low + Math.random() * (high - low);
  const confetti = Array.from({ length: PIECES }, (_, index) => ({
    '--x': `${between(-150, 150)}px`,
    '--rise': `${between(-150, -40)}px`,
    '--fall': `${between(60, 170)}px`,
    '--spin': `${between(-900, 900)}deg`,
    background: flag.colors[index % flag.colors.length],
    animationDelay: `${between(0, 120)}ms`,
  }) as CSSProperties);
  return { id, code, flag, confetti };
}

/** Draws the flag one column at a time, each pushed up or down by the wave. */
function drawWaving(context: CanvasRenderingContext2D, flag: HTMLCanvasElement, time: number) {
  const { width, height } = context.canvas;
  context.clearRect(0, 0, width, height);
  for (let x = 0; x < width; x += 1) {
    const along = x / width;
    const phase = 2 * Math.PI * (along * WAVES - time / WAVE_MS);
    // Held still on the left, where a pole would be.
    const y = SWING * FLAG_SCALE * (1 + Math.sin(phase) * Math.min(1, along * 1.6));
    context.drawImage(flag, x, 0, 1, flag.height, x, y, 1, flag.height);
    const light = Math.cos(phase) * Math.min(1, along * 1.6);
    context.globalCompositeOperation = 'source-atop';
    context.fillStyle = light > 0 ? `rgb(0 0 0 / ${light * 0.28})` : `rgb(255 255 255 / ${-light * 0.16})`;
    context.fillRect(x, 0, 1, height);
    context.globalCompositeOperation = 'source-over';
  }
}

/** A waving flag that pops up with confetti, then calls `onDone`. */
export default function FlagBurst({ burst, onDone }: { burst: Burst; onDone: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const context = canvasRef.current!.getContext('2d')!;
    const isStill = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    const step = (time: number) => {
      drawWaving(context, burst.flag.canvas, time);
      if (!isStill) frame = requestAnimationFrame(step);
    };
    step(performance.now());
    return () => cancelAnimationFrame(frame);
  }, [burst]);

  return (
    <div className={styles.burst}>
      {burst.confetti.map((style, index) => <i key={index} className={styles.piece} style={style} aria-hidden />)}
      <canvas
        ref={canvasRef}
        className={styles.flag}
        width={FLAG_WIDTH * FLAG_SCALE}
        height={(FLAG_HEIGHT + 2 * SWING) * FLAG_SCALE}
        role="img"
        aria-label={`Flag of ${countryName(burst.code)}`}
        onAnimationEnd={onDone}
      />
    </div>
  );
}
