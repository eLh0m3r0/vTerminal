/**
 * Colour helpers for themes. Theme colours are written as `#rrggbb` or `rgba(r, g, b, a)` (the
 * two forms every token accepts); everything here parses and produces exactly those forms.
 */

export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGBA =
  /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0|1|0?\.\d+|1\.0+)\s*)?\)$/i;

export function parseColor(text: string): Rgba | null {
  const value = text.trim();
  const hex = HEX.exec(value);
  if (hex?.[1]) {
    let digits = hex[1];
    if (digits.length === 3) digits = [...digits].map((d) => d + d).join('');
    const n = (i: number): number => parseInt(digits.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: digits.length === 8 ? n(6) / 255 : 1 };
  }
  const rgba = RGBA.exec(value);
  if (rgba) {
    const [r, g, b] = [rgba[1], rgba[2], rgba[3]].map(Number) as [number, number, number];
    if (r > 255 || g > 255 || b > 255) return null;
    return { r, g, b, a: rgba[4] === undefined ? 1 : Number(rgba[4]) };
  }
  return null;
}

export function isColor(text: string): boolean {
  return parseColor(text) !== null;
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const hex2 = (n: number): string =>
  Math.round(clamp(n, 0, 255))
    .toString(16)
    .padStart(2, '0');

export function toHex(color: Rgba): string {
  return `#${hex2(color.r)}${hex2(color.g)}${hex2(color.b)}`;
}

/** Canonical token text: `#rrggbb` when opaque, else `rgba(r, g, b, a)`. */
export function formatColor(color: Rgba): string {
  if (color.a >= 0.9995) return toHex(color);
  const a = Math.round(clamp(color.a, 0, 1) * 1000) / 1000;
  return `rgba(${Math.round(color.r)}, ${Math.round(color.g)}, ${Math.round(color.b)}, ${a})`;
}

function must(text: string): Rgba {
  const color = parseColor(text);
  if (!color) throw new Error(`invalid colour ${text}`);
  return color;
}

/** `text` with the given alpha. */
export function alpha(text: string, a: number): string {
  return formatColor({ ...must(text), a });
}

/** Opaque mix: `amount` of `b` into `a` (alpha ignored). */
export function mix(a: string, b: string, amount: number): string {
  const x = must(a);
  const y = must(b);
  const t = clamp(amount, 0, 1);
  return toHex({
    r: x.r + (y.r - x.r) * t,
    g: x.g + (y.g - x.g) * t,
    b: x.b + (y.b - x.b) * t,
    a: 1,
  });
}

/** `top` (possibly translucent) painted over an opaque `bottom`, as opaque hex. */
export function composite(top: string, bottom: string): string {
  const t = must(top);
  return mix(bottom, toHex(t), t.a);
}

export function relativeLuminance(text: string): number {
  const { r, g, b } = must(text);
  const channel = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/**
 * Perceived lightness (CIE L*, 0–100) of an opaque colour: equal steps look equally far apart,
 * which is what the surface hierarchy (sidebar / chrome / work area) is measured in.
 */
export function lightness(text: string): number {
  const y = relativeLuminance(text);
  return y <= 216 / 24389 ? (y * 24389) / 27 : 116 * Math.cbrt(y) - 16;
}

/** WCAG contrast ratio of two opaque colours (1–21). */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

export function isDark(text: string): boolean {
  return relativeLuminance(text) < 0.18;
}

/** Black or white, whichever reads better on `background`. */
export function readableOn(background: string, dark = '#000000', light = '#ffffff'): string {
  return contrastRatio(dark, background) >= contrastRatio(light, background) ? dark : light;
}

/**
 * Moves `foreground` towards black or white until it reaches `ratio` against `background`
 * (used to keep derived text tokens AA-compliant).
 */
export function ensureContrast(foreground: string, background: string, ratio: number): string {
  if (contrastRatio(foreground, background) >= ratio) return toHex(must(foreground));
  const target = isDark(background) ? '#ffffff' : '#000000';
  for (let step = 1; step <= 20; step += 1) {
    const candidate = mix(foreground, target, step / 20);
    if (contrastRatio(candidate, background) >= ratio) return candidate;
  }
  return target;
}
