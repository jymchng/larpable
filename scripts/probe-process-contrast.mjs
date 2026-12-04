/**
 * The panel's real contrast pairs, measured with the repo's own engine.
 *
 * A review claimed three failures (indicator hues as text, `d-readout`'s 0.75 opacity, and a
 * separator at 0.375 effective). Those are checkable claims about specific colour pairs, so they
 * get checked rather than believed: this reuses `scripts/contrast-matrix.ts`'s oklch→sRGB path and
 * composites each foreground over the row's actual ground (`bg-card/40` over `--background`).
 *
 * Run: ../../.tooling/node/bin/node scripts/probe-process-contrast.mjs
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dirname, "../src/ui/globals.css"), "utf8");

/** `oklch(L C H / A)` → gamma sRGB, the CSS Color 4 path (same code as contrast-matrix.ts). */
function oklchToSrgb(L, C, H) {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return lin.map((v) => {
    const c = Math.min(1, Math.max(0, v));
    return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  });
}

function parseOklch(token) {
  const m = /oklch\(\s*([\d.]+)\s+([\d.]+)\s+(-?[\d.]+)\s*(?:\/\s*([\d.]+)(%?)\s*)?\)/.exec(token);
  if (m === null) return null;
  const alpha = m[4] === undefined ? 1 : m[5] === "%" ? Number(m[4]) / 100 : Number(m[4]);
  return { L: Number(m[1]), C: Number(m[2]), H: Number(m[3]), alpha };
}

/** Read one custom property from a named theme block. */
function token(theme, name) {
  const blockStart = theme === "dark" ? css.indexOf(".dark {") : css.indexOf(":root {");
  const block = css.slice(blockStart, css.indexOf("}", blockStart));
  const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(block);
  if (m === null) throw new Error(`no --${name} in ${theme}`);
  const parsed = parseOklch(m[1]);
  if (parsed === null) throw new Error(`--${name} in ${theme} is not oklch: ${m[1]}`);
  return oklchToSrgb(parsed.L, parsed.C, parsed.H);
}

const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
};
/** Composite `fg` at `alpha` over `bg` (gamma space, as the repo's script does). */
const over = (fg, bg, alpha) => fg.map((c, i) => c * alpha + bg[i] * (1 - alpha));

for (const theme of ["light", "dark"]) {
  const background = token(theme, "background");
  const card = token(theme, "card");
  // bg-card/40 over the page ground: the row's actual fill.
  const rowGround = over(card, background, 0.4);

  const pairs = {
    // D2: the indicator hues used as TEXT at 11px.
    "success as text": token(theme, "success"),
    "success-text twin": token(theme, "success-text"),
    "warning as text": token(theme, "warning"),
    "warning-text twin": token(theme, "warning-text"),
    "destructive as text": token(theme, "destructive"),
    "destructive-text": token(theme, "destructive-text"),
    // D3: d-readout is 10px at opacity 0.75 (globals.css), over its muted-foreground colour.
    "muted-foreground @1.0": token(theme, "muted-foreground"),
    "muted-foreground @0.75 (d-readout)": over(token(theme, "muted-foreground"), rowGround, 0.75),
    // D4: the separator, 0.75 x 0.5 = 0.375 effective.
    "separator @0.375": over(token(theme, "muted-foreground"), rowGround, 0.375),
    "foreground (command)": token(theme, "foreground"),
  };

  const rows = Object.entries(pairs).map(([label, colour]) => {
    const ground = label.startsWith("muted-foreground @") || label.startsWith("separator")
      ? rowGround
      : rowGround;
    return { pair: label, ratio: ratio(colour, ground) };
  });
  console.log(`THEME ${theme} (ground = bg-card/40 over background, oklch→sRGB, WCAG 2.2)`);
  for (const row of rows) {
    const verdict = row.ratio >= 4.5 ? "pass 4.5" : row.ratio >= 3 ? "FAIL 4.5 (ok for large/UI)" : "FAIL";
    console.log(`  ${row.pair.padEnd(36)} ${String(row.ratio).padStart(6)}  ${verdict}`);
  }
}
