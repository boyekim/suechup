import { describe, expect, it } from 'vitest';
import { defaultPaper, hexToRgb, hsvToRgb, luminance, normalizeHex, noteInk, palette, rgbToHex, rgbToHsv, wheelPosition, type RGB } from '../src/note-colors';

describe('note colors', () => {
  it('includes the three original paper and ink pairs in eight unique presets', () => {
    expect(new Set(palette.map(entry => entry.paper)).size).toBe(8);
    expect(defaultPaper).toEqual({ inbox: '#E3F2C1', notes: '#FFF4D2', todo: '#F8E8EE' });
    expect(Object.values(defaultPaper).map(noteInk)).toEqual(['#435237', '#66552F', '#62464C']);
  });

  it('normalizes six-digit colors and ignores invalid or incomplete settings', () => {
    expect(normalizeHex('6afff6')).toBe('#6AFFF6');
    expect(normalizeHex('#000000')).toBe('#000000');
    for (const value of [null, undefined, '#', '#fff', '0xFFFFFF', 'FFFFFF00', '#12GG34', 123456]) {
      expect(normalizeHex(value)).toBeNull();
    }
  });

  it('maps the wheel clockwise from red and clamps drags outside the rim', () => {
    const start = { hue: 14, saturation: .5, value: 1 };
    expect(wheelPosition(start, 0, 0)).toEqual({ hue: 14, saturation: 0, value: 1 });
    expect(hsvToRgb(wheelPosition(start, 0, -3))).toEqual([255, 0, 0]);
    expect(hsvToRgb(wheelPosition(start, 0, 1))).toEqual([0, 255, 255]);
    expect(hsvToRgb(wheelPosition(start, .5, 0))).toEqual([191, 255, 128]);
    expect(rgbToHsv([32, 32, 32], 240).hue).toBe(240);
  });

  it('round-trips RGB through the wheel and keeps custom text legible', () => {
    for (let r = 0; r <= 255; r += 17) {
      for (let g = 0; g <= 255; g += 17) {
        for (let b = 0; b <= 255; b += 17) {
          const rgb: RGB = [r, g, b];
          const hex = rgbToHex(rgb);
          expect(rgbToHex(hsvToRgb(rgbToHsv(hexToRgb(hex))))).toBe(hex);
          const paper = luminance(rgb), ink = luminance(hexToRgb(noteInk(hex)));
          expect((Math.max(paper, ink) + .05) / (Math.min(paper, ink) + .05)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});
