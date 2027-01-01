export const FLAG_WIDTH = 160;
export const FLAG_HEIGHT = 120;
// Drawn larger than shown, so it stays sharp on dense screens.
export const FLAG_SCALE = 2;
// The flag is cut into thin strips, to go with the line drawing of the globe.
const STRIP = 4;
const GAP = 1;
const CONFETTI_COLORS = 60;

export type FlagImage = { canvas: HTMLCanvasElement; colors: string[] };

async function loadArtwork(code: string) {
  const { default: address } = await import(`flag-icons/flags/4x3/${code.toLowerCase()}.svg`);
  const response = await fetch(address);
  if (!response.ok) throw new Error(`No flag for ${code}`);
  // Some browsers will not draw an SVG on a canvas unless it states its size.
  const svg = (await response.text()).replace('<svg ', '<svg width="640" height="480" ');
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The flag laid flat in strips, and colors picked off it for confetti to match. */
export async function loadFlagImage(code: string): Promise<FlagImage> {
  const artwork = await loadArtwork(code);
  const canvas = document.createElement('canvas');
  canvas.width = FLAG_WIDTH * FLAG_SCALE;
  canvas.height = FLAG_HEIGHT * FLAG_SCALE;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(artwork, 0, 0, canvas.width, canvas.height);

  const colors = Array.from({ length: CONFETTI_COLORS }, () => {
    const x = Math.floor(Math.random() * canvas.width);
    const y = Math.floor(Math.random() * canvas.height);
    const [red, green, blue, alpha] = context.getImageData(x, y, 1, 1).data;
    // Nepal's flag is not a rectangle, so some spots are empty.
    return alpha === 255 ? `rgb(${red} ${green} ${blue})` : null;
  }).filter(color => color !== null);

  for (let y = STRIP - GAP; y < FLAG_HEIGHT; y += STRIP) {
    context.clearRect(0, y * FLAG_SCALE, canvas.width, GAP * FLAG_SCALE);
  }
  return { canvas, colors };
}
