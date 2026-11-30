import { describe, expect, it } from "vitest";

import { presetByKind, presetLabel, WORKSPACE_PRESETS } from "../src/ui/workspace-presets";
import { deriveProjectName, uniqueName } from "../src/ui/project-naming";
import { buildFileTree, flattenTree, looksLikeText, type FlatEntry } from "../src/ui/files-tree";

describe("workspace presets", () => {
  it("has the PRD's three layouts, each naming its four layout facts", () => {
    expect(WORKSPACE_PRESETS.map((preset) => preset.kind)).toEqual([
      "preview",
      "balanced",
      "developer",
    ]);
    for (const preset of WORKSPACE_PRESETS) {
      expect(preset.chatBasis).toBeGreaterThan(20);
      expect(preset.chatBasis).toBeLessThan(80);
      expect(preset.name.length).toBeGreaterThan(0);
      expect(typeof preset.inspectorOpen).toBe("boolean");
      expect(typeof preset.bottomPanelOpen).toBe("boolean");
    }
  });

  it("developer opens the inspector and the bottom panel; preview focus opens neither", () => {
    expect(presetByKind("developer")?.inspectorOpen).toBe(true);
    expect(presetByKind("developer")?.bottomPanelOpen).toBe(true);
    expect(presetByKind("preview")?.inspectorOpen).toBe(false);
    expect(presetByKind("preview")?.bottomPanelOpen).toBe(false);
  });

  it("labels unknown kinds by their kind, never by a crash", () => {
    expect(presetByKind("nonsense" as "balanced")).toBeNull();
    expect(presetLabel("balanced")).toBe("Balanced");
  });
});

describe("project naming", () => {
  it("derives a readable name from a prompt, dropping the filler words", () => {
    expect(deriveProjectName("Build me a modern SaaS landing page")).toBe("modern-saas-landing");
    expect(deriveProjectName("Create an analytics dashboard")).toBe("analytics-dashboard");
  });

  it("falls back to a real name when a prompt has nothing nameable", () => {
    expect(deriveProjectName("…")).toBe("new-project");
    expect(deriveProjectName("")).toBe("new-project");
  });

  it("caps the length and never ends with a hyphen", () => {
    const name = deriveProjectName(
      "a very long prompt about many things and more words still beyond that point",
    );
    expect(name.length).toBeLessThanOrEqual(40);
    expect(name.endsWith("-")).toBe(false);
  });

  it("never collides: the second project with a base name is counted", () => {
    expect(uniqueName("portfolio", ["portfolio"])).toBe("portfolio-2");
    expect(uniqueName("portfolio", ["portfolio", "portfolio-2"])).toBe("portfolio-3");
    expect(uniqueName("portfolio", ["other"])).toBe("portfolio");
    // Case-insensitive, because two names differing only in case are indistinguishable rows.
    expect(uniqueName("Portfolio", ["PORTFOLIO"])).toBe("Portfolio-2");
  });
});

describe("file tree", () => {
  const entries: FlatEntry[] = [
    { path: "package.json", kind: "file", size: 300 },
    { path: "src/App.tsx", kind: "file", size: 100 },
    { path: "src", kind: "directory", size: 0 },
    { path: "src/components", kind: "directory", size: 0 },
    { path: "src/components/Hero.tsx", kind: "file", size: 50 },
    { path: "node_modules/vite/index.js", kind: "file", size: 9999 },
    { path: "dist/index.html", kind: "file", size: 9999 },
  ];

  it("builds a tree, directories first, and ignores the install and build output", () => {
    const tree = buildFileTree(entries);
    expect(tree.map((node) => node.name)).toEqual(["src", "package.json"]);
    const src = tree[0]!;
    expect(src.children.map((node) => node.name)).toEqual(["components", "App.tsx"]);
    const components = src.children[0]!;
    expect(components.children[0]!.path).toBe("src/components/Hero.tsx");
    // The ignored directories' files never appear.
    const paths = flattenTree(tree);
    expect(paths).not.toContain("node_modules");
    expect(paths.join("\n")).not.toContain("vite/index.js");
    expect(paths.join("\n")).not.toContain("dist/index.html");
  });

  it("caps how many nodes it will render", () => {
    const many: FlatEntry[] = [];
    for (let index = 0; index < 5000; index += 1) {
      many.push({ path: `dir-${String(index % 50)}/file-${String(index)}.txt`, kind: "file", size: 1 });
    }
    const tree = buildFileTree(many);
    expect(flattenTree(tree).length).toBeLessThanOrEqual(2000);
  });

  it("knows which files a human can read", () => {
    expect(looksLikeText("src/App.tsx")).toBe(true);
    expect(looksLikeText("README")).toBe(true);
    expect(looksLikeText("assets/logo.png")).toBe(false);
  });
});
