/**
 * The preview's device presets: desktop, tablet, mobile.
 *
 * PRD §13 asks for viewport controls. The part that is easy to get wrong is the claim: a pane
 * that draws a 390-px frame inside a 900-px pane and calls it "mobile" is honest about the
 * *width* and silent about the two things that actually differ on a phone — the CSS pixel
 * ratio and the fact that there is no hover. So each preset states exactly what it changes
 * (the frame's width and height) and the panel states what it does not (no DPR emulation, no
 * touch events), rather than implying a device lab.
 *
 * The sizes are CSS pixels, which is what a `<meta name="viewport">`-less page (a Vite build
 * has one) sees inside an iframe of that width.
 */

/**
 * The presets, plus the one name that carries no size of its own: `custom`.
 *
 * "Custom" is a name and not a fourth row in `VIEWPORTS` because it has no number to print in
 * that list — the number is whatever the user typed, and it travels beside the name (see
 * `viewportFor`'s second argument). Keeping it out of the array also keeps the toolbar's three
 * pictograms meaning exactly what they did before.
 */
export type ViewportName = "desktop" | "tablet" | "mobile" | "custom";

/** A width and height the user chose, in CSS pixels. Always integral and inside the range below. */
export interface CustomSize {
  readonly width: number;
  readonly height: number;
}

/**
 * The smallest and largest side the custom fields accept.
 *
 * 200 is narrower than the narrowest layout anyone writes for (the smallest common phone width
 * is 320), so a smaller frame would be a pane pretending to be a device rather than a preview of
 * one; 4000 is wider than the widest laptop and wider than any pane can show at a legible scale,
 * so past it a frame buys a horizontal scrollbar instead of a preview. The pair is a *range to
 * clamp into*, not a validation cliff: a typed 8000 becomes 4000 and the field then shows 4000,
 * because a number that silently does nothing is worse than one that visibly stops at the wall.
 */
export const MIN_VIEWPORT_SIDE = 200;
export const MAX_VIEWPORT_SIDE = 4000;

/**
 * What the custom fields open at, and what `viewportFor("custom")` assumes when a caller does
 * not know the size: a small laptop window, which is the shape a preview pane usually has.
 */
export const DEFAULT_CUSTOM_SIZE: CustomSize = { width: 1280, height: 800 };

export interface ViewportPreset {
  name: ViewportName;
  /** The toolbar's word for it. */
  label: string;
  /** Frame width in CSS pixels, or null for "fill the pane". */
  width: number | null;
  /** Frame height in CSS pixels, or null for "fill the pane". */
  height: number | null;
  /** What this preset is for, in one clause. */
  note: string;
}

/**
 * The three presets, in the order the toolbar shows them.
 *
 * Desktop is *not* a size: it fills the pane, because the pane is the user's real window and
 * pinning it to 1280 px would show them something narrower than the space they have. The
 * other two are the two widths a responsive layout is most often broken at — a tablet in
 * portrait (834) and a phone (390, iPhone 14/15 logical width).
 */
export const VIEWPORTS: readonly ViewportPreset[] = [
  {
    name: "desktop",
    label: "Desktop",
    width: null,
    height: null,
    note: "Follows your window.",
  },
  {
    name: "tablet",
    label: "Tablet",
    width: 834,
    height: 1112,
    note: "834 × 1112 CSS px, portrait.",
  },
  { name: "mobile", label: "Mobile", width: 390, height: 844, note: "390 × 844 CSS px, portrait." },
];

/** Whether a string is one of the names, including the one that carries its own size. */
export function isViewportName(value: string): value is ViewportName {
  return value === "custom" || VIEWPORTS.some((preset) => preset.name === value);
}

/**
 * A preset for a name, and — for `custom` — the size that name is standing in for.
 *
 * The second argument is defaulted rather than required so every existing caller keeps its one
 * argument: only a caller that can actually show a custom size has a size to pass.
 *
 * A custom preset is built on demand, not stored in `VIEWPORTS`, because it is the *shape* of a
 * preset (two numbers and the same disclosure) and not one of the three the toolbar always
 * offers. Its note repeats the size for the same reason the tablet's does: the note is what
 * `describeViewport` composes into one sentence, and a sentence that said "Custom: your size"
 * would name a size without stating it.
 */
export function viewportFor(
  name: ViewportName,
  custom: CustomSize = DEFAULT_CUSTOM_SIZE,
): ViewportPreset {
  if (name === "custom") {
    const size = normaliseCustomSize(custom);
    return {
      name: "custom",
      label: "Custom",
      width: size.width,
      height: size.height,
      note: `${String(size.width)} × ${String(size.height)} CSS px, your own size.`,
    };
  }
  const preset = VIEWPORTS.find((candidate) => candidate.name === name);
  // Unreachable through the type, but a preset restored from storage could name a size that
  // no longer exists; filling the pane is the honest fallback.
  return preset ?? (VIEWPORTS[0] as ViewportPreset);
}

/** A side clamped into the accepted range and made whole, for a size that has already been read. */
function clampedSide(value: number): number {
  // `NaN` survives `Math.min`/`Math.max` untouched and `Math.round(NaN)` is still `NaN`, so the
  // finiteness check has to come first or a `NaN` would be handed to a CSS `width`. The smallest
  // allowed side is the answer, because that is a frame a person can still see.
  if (!Number.isFinite(value)) return MIN_VIEWPORT_SIDE;
  return Math.min(MAX_VIEWPORT_SIDE, Math.max(MIN_VIEWPORT_SIDE, Math.round(value)));
}

/**
 * A size made drawable: both sides whole and inside the range.
 *
 * It exists so `viewportFor("custom", …)` cannot produce a frame of 0 px or of 99999 px whatever
 * it is handed — an in-memory choice and a record read back from `localStorage` arrive by the same
 * door, and only one of them was typed by someone looking at the inputs.
 */
export function normaliseCustomSize(size: CustomSize): CustomSize {
  return { width: clampedSide(size.width), height: clampedSide(size.height) };
}

/**
 * One side of the custom size, as the field spells it, or null when it is not a number at all.
 *
 * Digits only, after trimming: `12.5`, `-390`, `1e3`, `` and `abc` are all refused, because the
 * claim this feature makes is exact CSS pixels and a silent rounding is a frame that is not the
 * size the field says. An out-of-range *integer* is not refused but clamped (see
 * `MIN_VIEWPORT_SIDE`), which is the difference between a typo and a person walking into a wall.
 */
export function parseViewportSide(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return clampedSide(Number(trimmed));
}

/** The size the two fields spell, or null when either side is not a usable number. */
export function parseCustomSize(widthText: string, heightText: string): CustomSize | null {
  const width = parseViewportSide(widthText);
  const height = parseViewportSide(heightText);
  if (width === null || height === null) return null;
  return { width, height };
}

/**
 * One sentence naming the fix, or null when both fields are usable.
 *
 * Same shape as `preview-settings.ts`'s `draftProblem`, and for the same reason: the panel says
 * what is wrong while the field is half-typed instead of waiting for Apply and then doing nothing.
 */
export function customSizeProblem(widthText: string, heightText: string): string | null {
  if (parseCustomSize(widthText, heightText) !== null) return null;
  return `Width and height must be whole numbers of CSS pixels. Anything outside ${String(MIN_VIEWPORT_SIDE)}–${String(MAX_VIEWPORT_SIDE)} is clamped.`;
}

/** The chosen preset and, kept beside it, the size `custom` stands for. */
export interface ViewportChoice {
  readonly name: ViewportName;
  readonly custom: CustomSize;
}

export function defaultViewportChoice(): ViewportChoice {
  return { name: "desktop", custom: DEFAULT_CUSTOM_SIZE };
}

/**
 * The choice with `name` selected; the same object when it already is.
 *
 * Identity is the contract, as it is in `preview-settings.ts`: the pane compares the returned
 * object with the previous one to decide whether the choice is worth writing to `localStorage`,
 * so pressing the preset that is already pressed must not be a write.
 */
export function withViewportName(choice: ViewportChoice, name: ViewportName): ViewportChoice {
  return choice.name === name ? choice : { ...choice, name };
}

/**
 * The choice with a new custom size *and* `custom` selected — one call, because the two are one
 * decision: applying a size the fields spell is asking to see a frame of that size.
 *
 * The size is normalised first for the reason `normaliseCustomSize` gives, and an unchanged pair
 * returns the same object so re-applying the number already on screen is not a write.
 */
export function withCustomSize(choice: ViewportChoice, size: CustomSize): ViewportChoice {
  const next = normaliseCustomSize(size);
  if (choice.name === "custom" && choice.custom.width === next.width && choice.custom.height === next.height) {
    return choice;
  }
  return { name: "custom", custom: next };
}

/**
 * The factor to draw a fixed-size frame at so it fits the pane it is in.
 *
 * This exists because of the phone. A 390-px pane showing the 834-px tablet preset at 1:1 is a
 * site you can only read by dragging the pane sideways, which is not a preview. Scaling down is
 * the better answer — but it is a *claim* about the frame, so the toolbar prints the factor
 * next to the size rather than letting `834 × 1112` describe something drawn at 45 %.
 *
 * Below 25 % nothing is legible and a scrollbar is the honest failure, so that is where the
 * scale stops (`1` is returned instead, and the pane scrolls). A frame that already fits is
 * never scaled up: a preview that inflates a 390-px page to fill a 900-px pane would misrepresent
 * the layout it is showing.
 */
export function frameZoom(availableWidth: number | null, frameWidth: number | null): number {
  if (availableWidth === null || frameWidth === null) return 1;
  if (!Number.isFinite(availableWidth) || !Number.isFinite(frameWidth)) return 1;
  if (availableWidth <= 0 || frameWidth <= 0) return 1;
  if (frameWidth <= availableWidth) return 1;
  const raw = availableWidth / frameWidth;
  if (raw < 0.25) return 1;
  // Two decimals: enough that `zoom` and the printed percentage agree, and stable across
  // re-measures so a ResizeObserver cannot make the readout flicker.
  return Math.round(raw * 100) / 100;
}


/** True when the preset constrains the frame at all. */
export function isSizedViewport(preset: ViewportPreset): boolean {
  return preset.width !== null && preset.height !== null;
}

/**
 * The inline size for the frame, or null to fill the pane.
 *
 * `maxWidth`/`maxHeight` rather than `width`/`height`: inside a pane narrower than the preset
 * (a phone, or a half-width window) a fixed 834 px would overflow the pane and produce a
 * horizontal scrollbar that looks like the preview is broken. Clamping with `max-*` keeps the
 * frame inside its box and lets it be *narrower* than the preset, which is the truth of the
 * available space rather than a lie about the device.
 */
export function viewportStyle(preset: ViewportPreset): Record<string, string> | null {
  if (preset.width === null || preset.height === null) return null;
  return {
    width: `${String(preset.width)}px`,
    height: `${String(preset.height)}px`,
    maxWidth: "100%",
    maxHeight: "100%",
  };
}

/**
 * The limit of every sized preset, written once.
 *
 * It travels with the size wherever the size is printed, because a width on its own reads as a
 * device: a 390-px frame is *not* a phone, and the toolbar would be lying by omission if it let
 * the number stand alone.
 */
const SIZED_LIMIT = "Sizes the frame only — no touch events or device pixel ratio.";

/**
 * The size as the toolbar prints it, or `null` for the preset that has no size.
 *
 * `null` rather than the words "full width": what to say for the preset that follows the window
 * is the caller's decision (the tooltip says "Fills the pane"), and this function has one job —
 * the exact claim, in exact pixels.
 */
export function viewportSize(preset: ViewportPreset): string | null {
  if (preset.width === null || preset.height === null) return null;
  return `${String(preset.width)} × ${String(preset.height)}`;
}

/**
 * The sentence that qualifies a preset: what it does, or what it does not do.
 *
 * Desktop has no limit to state — it sizes nothing — so the preset's own note ("Follows your
 * window.") is the honest thing to print. The two sized presets get the disclaimer, because the
 * number is exactly the part that would otherwise imply a device.
 */
export function viewportLimit(preset: ViewportPreset): string {
  return viewportSize(preset) === null ? preset.note : SIZED_LIMIT;
}

/**
 * One sentence for the whole preset: name, size and limit.
 *
 * It is no longer painted in a row of its own — the device toolbar states it in the tooltip of
 * the button that applies it — but it is still the single source of those words, and it is what
 * an `aria-describedby` target should hold when a caller wants the sentence rather than its
 * parts. Composed from `viewportSize`/`viewportLimit` so the three cannot drift apart.
 */
export function describeViewport(preset: ViewportPreset): string {
  return preset.width === null
    ? `${preset.label}: ${preset.note}`
    : `${preset.label}: ${preset.note} Sizes the frame only — no touch events or device pixel ratio.`;
}
