/**
 * Project naming for the creation flow (UI PRD §12.2).
 *
 * Two rules the PRD states outright, both implemented here rather than in a component:
 *
 * - **An initial project name is generated from the prompt.** The words a person typed are
 *   usually a better name than "project-2", so the first few meaningful words become the
 *   name; the user can rename it afterwards (the landing page's project cards and the
 *   workspace both offer rename).
 * - **A new project never silently overwrites another.** `ProjectManager.create` throws on
 *   a duplicate name; `uniqueName` makes the collision impossible *before* the call, by
 *   counting ("portfolio", "portfolio-2", "portfolio-3"), so the flow never has to show a
 *   name error for a name it chose itself.
 */

/** Words that carry no naming information and are dropped from a derived name. */
const STOP_WORDS = new Set([
  "a", "an", "the", "build", "create", "make", "design", "me", "my", "please",
  "website", "site", "page", "app", "with", "and", "for", "that", "some", "new",
]);

/**
 * Derive a project name from a free-text prompt.
 *
 * Lowercase, hyphenated, at most four words and 40 characters, with the filler words
 * ("build me a website…") dropped. A prompt with nothing nameable in it falls back to
 * "new-project" — a real name beats an error for input that is only "…".
 */
export function deriveProjectName(prompt: string): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s-]+/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0 && !STOP_WORDS.has(word));
  const picked = words.length > 0 ? words.slice(0, 4) : ["new", "project"];
  const joined = picked.join("-").slice(0, 40).replace(/-+/g, "-").replace(/^-|-$/g, "");
  return joined.length > 0 ? joined : "new-project";
}

/**
 * The first name in `base`, `base-2`, `base-3`, … that no existing project uses.
 *
 * Comparison is case-insensitive because two projects whose names differ only in case are
 * two rows a person cannot tell apart — which is the confusion the "never overwrite" rule
 * exists to prevent.
 */
export function uniqueName(base: string, existingNames: readonly string[]): string {
  const taken = new Set(existingNames.map((name) => name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let counter = 2; ; counter += 1) {
    const candidate = `${base}-${String(counter)}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}
