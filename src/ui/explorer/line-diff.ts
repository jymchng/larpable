/**
 * A small, bounded line diff (LCS) for the conflict "Compare" view and the change view's
 * "previous observed version vs current" (PRD 06 §6.7, §6.12). Pure and synchronous, so it is
 * bounded instead: the common prefix and suffix are trimmed first (the usual edit touches a few
 * lines of a long file), and the quadratic table is only built for what remains when that is
 * under `maxCells`. Past the bound the caller gets `null` and says so — it never hangs the tab.
 */

export type DiffLine =
  | { type: "same"; text: string; oldLine: number; newLine: number }
  | { type: "removed"; text: string; oldLine: number }
  | { type: "added"; text: string; newLine: number };

export interface DiffOptions {
  /** Upper bound on the LCS table (rows × columns) after trimming. Default 4,000,000. */
  maxCells?: number;
  /** Upper bound on either side's line count. Default 20,000. */
  maxLines?: number;
}

export function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split(/\r?\n/);
  // A trailing newline ends the last line; it does not start an empty one.
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function diffLines(oldText: string, newText: string, options: DiffOptions = {}): DiffLine[] | null {
  const maxCells = options.maxCells ?? 4_000_000;
  const maxLines = options.maxLines ?? 20_000;
  const a = splitLines(oldText);
  const b = splitLines(newText);
  if (a.length > maxLines || b.length > maxLines) return null;

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  if ((midA.length + 1) * (midB.length + 1) > maxCells) return null;

  const result: DiffLine[] = [];
  for (let index = 0; index < prefix; index += 1) result.push({ type: "same", text: a[index] as string, oldLine: index + 1, newLine: index + 1 });

  // LCS lengths from the end, so the walk below goes forwards.
  const n = midA.length;
  const m = midB.length;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] = midA[i] === midB[j]
        ? (table[(i + 1) * width + j + 1] as number) + 1
        : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && midA[i] === midB[j]) {
      result.push({ type: "same", text: midA[i] as string, oldLine: prefix + i + 1, newLine: prefix + j + 1 });
      i += 1;
      j += 1;
    } else if (j < m && (i === n || (table[i * width + j + 1] as number) >= (table[(i + 1) * width + j] as number))) {
      result.push({ type: "added", text: midB[j] as string, newLine: prefix + j + 1 });
      j += 1;
    } else {
      result.push({ type: "removed", text: midA[i] as string, oldLine: prefix + i + 1 });
      i += 1;
    }
  }

  for (let index = 0; index < suffix; index += 1) {
    const oldIndex = a.length - suffix + index;
    const newIndex = b.length - suffix + index;
    result.push({ type: "same", text: a[oldIndex] as string, oldLine: oldIndex + 1, newLine: newIndex + 1 });
  }
  return result;
}

export function diffStats(lines: readonly DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.type === "added") added += 1;
    else if (line.type === "removed") removed += 1;
  }
  return { added, removed };
}

/**
 * Collapse long runs of unchanged lines to `context` lines around each change, so a one-line
 * edit in a 2,000-line file reads as one hunk. `gap` entries mark the elided runs.
 */
export function withContext(lines: readonly DiffLine[], context = 3): (DiffLine | { type: "gap"; count: number })[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, index) => {
    if (line.type === "same") return;
    for (let k = Math.max(0, index - context); k <= Math.min(lines.length - 1, index + context); k += 1) keep[k] = true;
  });
  const out: (DiffLine | { type: "gap"; count: number })[] = [];
  let gap = 0;
  lines.forEach((line, index) => {
    if (keep[index] === true) {
      if (gap > 0) out.push({ type: "gap", count: gap });
      gap = 0;
      out.push(line);
    } else gap += 1;
  });
  if (gap > 0) out.push({ type: "gap", count: gap });
  return out;
}
