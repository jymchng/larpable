/**
 * Every word on the discovery page lives here — the Scrolltide house rule that a
 * rebrand (or a copy edit) is one file, with the components reading it.
 *
 * The copy is held to the same honesty rule the product is: no invented numbers,
 * no invented customers, no claims the build cannot cash. The facts — a real
 * Linux machine in WebAssembly, a PTY terminal, an autonomous agent that edits
 * real files, a preview that serves the production build — are the product's own.
 */

export const HERO = {
  eyebrow: "Larpable · a studio in a browser tab",
  /** Pinned verbatim by tests/landing.test.tsx — render it plain, without inline markup. */
  title: "What would you like to build today?",
  sub: "Describe a website in one line. An autonomous agent plans it, writes the files, runs the real build commands, and serves the result — a Linux machine, a terminal and a live preview, all inside this tab.",
  placeholder: "Describe the website you want to create…",
} as const;

/**
 * The assembly stage — the page's one scroll moment. Four windows of progress,
 * written once here so a beat can be retimed without reading a component
 * (the SELENE "beats as windows" rule).
 */
export const ASSEMBLY = {
  height: 380, // stage length in cqh; the pin child is 100cqh
  title: "A blank prompt becomes a",
  /** The italic serif word — the one word doing the work (`patterns/type.md`). */
  titleSerif: "working",
  titleTail: "studio.",
  sub: "Keep scrolling: the machine boots, the agent speaks, the files land, and the preview lights up.",
  /** Terminal lines revealed in order while the stage pins. Plausible, clearly illustrative. */
  terminal: [
    "larpable ~ linux/wasm64 ready",
    "$ npm run build",
    "vite v5 building for production…",
    "✓ 42 modules transformed",
    "→ dist/ published to the preview",
  ],
  /** The file chips the tree layer raises. */
  files: ["index.html", "src/App.tsx", "src/index.css", "package.json"],
  chat: {
    prompt: "A portfolio for a photographer — dark, quiet, big pictures.",
    reply: "Plan: four files. Building the gallery first…",
  },
  hud: {
    clock: "T+ 00:00",
    stageLabel: "assembly",
  },
} as const;

/** The drawn path — how a prompt becomes a running build, in four legs. */
export const PIPELINE = {
  height: 340,
  title: "Four steps,",
  titleSerif: "one",
  titleTail: "line of description.",
  sub: "The distance from a sentence to a served production build, drawn as it is travelled.",
  legs: [
    {
      title: "Describe it",
      body: "One prompt in the composer — or start from a template and edit it.",
      tag: "you",
    },
    {
      title: "The agent works",
      body: "It plans, writes the files, and every edit shows up in the Changes explorer.",
      tag: "agent",
    },
    {
      title: "The build runs",
      body: "The real toolchain runs on the machine; the output lands in the build panel.",
      tag: "build",
    },
    {
      title: "Open the preview",
      body: "The frame serves the build that just succeeded — or attach your own dev server.",
      tag: "preview",
    },
  ],
} as const;

/** The quiet cards between the two stages — what the visitor actually gets. */
export const FEATURES = {
  title: "Everything a real build needs,",
  titleSerif: "already",
  titleTail: "in the tab.",
  cards: [
    {
      tag: "agent",
      title: "An agent that edits real files",
      body: "A plan-then-edit loop over the workspace: it reads the project, proposes files, and writes them through the same file bridge the Files explorer browses. Nothing is simulated for show.",
    },
    {
      tag: "linux / wasm",
      title: "A real Linux machine",
      body: "A Linux environment compiled to WebAssembly and booted in the browser, with a PTY terminal, real shell tools and real commands — the same machine the agent uses.",
    },
    {
      tag: "preview",
      title: "A preview of the production build",
      body: "The frame serves the bytes the build just produced, published by build id — plus an app-server mode for projects that render per request, and a port to attach any server you run yourself.",
    },
  ],
} as const;

/** The closing band. The CTA walks back to the hero composer — a real action. */
export const CLOSING = {
  wordmark: "LARPABLE",
  line: "One prompt, one machine, one preview. Start with a sentence.",
  cta: "Start with a prompt",
} as const;
