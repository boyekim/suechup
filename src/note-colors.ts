import type { PaneId } from './types';

export const defaultPaper: Record<PaneId, string> = {
  inbox: '#E3F2C1', notes: '#FFF4D2', todo: '#F8E8EE',
};

export const palette = [
  { name: '버터', paper: defaultPaper.notes, ink: '#66552F' },
  { name: '살구', paper: '#FFDFCB', ink: '#684632' },
  { name: '벚꽃', paper: defaultPaper.todo, ink: '#62464C' },
  { name: '라벤더', paper: '#E6DFFA', ink: '#504367' },
  { name: '하늘', paper: '#D7EBFC', ink: '#334E68' },
  { name: '민트', paper: '#D3F3E8', ink: '#30594F' },
  { name: '연두', paper: defaultPaper.inbox, ink: '#435237' },
  { name: '구름', paper: '#EEF0F2', ink: '#444951' },
];

export type RGB = [number, number, number];
export interface HSV { hue: number; saturation: number; value: number }

export function normalizeHex(input: unknown): string | null {
  if (typeof input !== 'string' || !/^#?[a-f\d]{6}$/i.test(input)) return null;
  return '#' + input.slice(-6).toUpperCase();
}

export function hexToRgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

export function rgbToHex(rgb: RGB): string {
  return '#' + rgb.map(n => n.toString(16).padStart(2, '0')).join('').toUpperCase();
}

// Hue is measured clockwise from red at twelve o'clock. S and V range from 0 to 1.
export function rgbToHsv([r, g, b]: RGB, previousHue = 0): HSV {
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (!delta) return { hue: previousHue, saturation: 0, value: max / 255 };
  const sector = max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  return { hue: (sector * 60 + 360) % 360, saturation: delta / max, value: max / 255 };
}

export function hsvToRgb({ hue, saturation, value }: HSV): RGB {
  const channel = (offset: number) => {
    const k = (hue / 60 + offset) % 6;
    return Math.round(255 * value * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [channel(5), channel(3), channel(1)];
}

export function wheelPosition(color: HSV, x: number, y: number): HSV {
  const saturation = Math.min(1, Math.hypot(x, y));
  const hue = saturation ? (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360 : color.hue;
  return { hue, saturation, value: color.value };
}

export function luminance(rgb: RGB): number {
  const [r, g, b] = rgb.map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
  return .2126 * r + .7152 * g + .0722 * b;
}

export function noteInk(paper: string): string {
  const preset = palette.find(color => color.paper === paper);
  if (preset) return preset.ink;
  const rgb = hexToRgb(paper);
  const light = luminance(rgb);
  // Tint dark text on light paper, keeping at least 4.5:1 contrast on midtones.
  if (light < .179) return '#FFFFFF';
  const tint = Math.min(.25, (light - .179) * .75);
  return rgbToHex([Math.round(rgb[0] * tint), Math.round(rgb[1] * tint), Math.round(rgb[2] * tint)]);
}
