import { describe, expect, it } from "vitest";

import {
  DEFAULT_SURFACE,
  DEFAULT_SETTINGS_SECTION,
  SETTINGS_SECTIONS,
  isSettingsSection,
  isSurface,
  settingsSectionFromSearch,
  SURFACE_HINT,
  SURFACE_LABEL,
  SURFACES,
  surfaceFromSearch,
} from "../src/ui/surface";

describe("surface vocabulary", () => {
  it("has the IA remediation's five surfaces, in navigation order", () => {
    // Home, Projects, Workspace, Connectors, Settings. This used to expect a sixth, "status", on the
    // theory that System Status would be its own surface reached from the status chip. It never
    // became one: SystemStatusPage is a *section of Settings* (`SettingSection` "diagnostics"), and
    // the test was written against an intent that was not built. Asserting the shipped shape is the
    // honest fix — and the assertion is now exact and ordered, so adding a surface still has to be
    // a deliberate act that updates this list.
    expect(SURFACES).toEqual(["landing", "projects", "workspace", "connectors", "settings"]);
    expect(DEFAULT_SURFACE).toBe("landing");
  });

  it("labels every surface and gives every surface a hint", () => {
    for (const surface of SURFACES) {
      expect(SURFACE_LABEL[surface].length).toBeGreaterThan(0);
      expect(SURFACE_HINT[surface].length).toBeGreaterThan(0);
    }
    // System Status is a Settings section, not a surface, so it is named there rather than here.
    expect(SETTINGS_SECTIONS).toContain("diagnostics");
    expect(SETTINGS_SECTIONS).not.toContain("status");
  });

  it("parses ?surface= links and rejects anything else", () => {
    expect(surfaceFromSearch("?surface=workspace")).toBe("workspace");
    expect(surfaceFromSearch("?surface=landing")).toBe("landing");
    expect(surfaceFromSearch("?surface=settings")).toBe("settings");
    expect(surfaceFromSearch("?surface=projects")).toBe("projects");
    // An unbuilt surface's link falls back rather than opening a blank page: a URL is user input.
    expect(surfaceFromSearch("?surface=status")).toBe(DEFAULT_SURFACE);
    // A URL is user input: a mistyped query string opens the app, it does not error.
    expect(surfaceFromSearch("?surface=nonsense")).toBe(DEFAULT_SURFACE);
    expect(surfaceFromSearch("")).toBe(DEFAULT_SURFACE);
    expect(surfaceFromSearch("?pane=preview")).toBe(DEFAULT_SURFACE);
  });

  it("knows its own values and nothing else", () => {
    for (const surface of SURFACES) expect(isSurface(surface)).toBe(true);
    expect(isSurface("dashboard")).toBe(false);
    expect(isSurface(null)).toBe(false);
  });

  it("has a Connectors surface, linkable with ?surface=connectors", () => {
    expect(SURFACES).toContain("connectors");
    expect(SURFACES.indexOf("connectors")).toBeGreaterThan(SURFACES.indexOf("workspace"));
    expect(SURFACE_LABEL.connectors).toBe("Connectors");
    expect(SURFACE_HINT.connectors).toBe("Connect apps and MCP servers to the agent");
    expect(isSurface("connectors")).toBe(true);
    expect(surfaceFromSearch("?surface=connectors")).toBe("connectors");
  });
});

describe("settings sections", () => {
  it("has the canonical sections, in page order", () => {
    expect(SETTINGS_SECTIONS).toEqual(["general", "editor", "ai", "agents", "preview", "diagnostics", "advanced"]);
    expect(DEFAULT_SETTINGS_SECTION).toBe("general");
  });

  it("reads ?section= links, and falls back for anything else", () => {
    expect(settingsSectionFromSearch("?surface=settings&section=ai")).toBe("ai");
    expect(settingsSectionFromSearch("?section=preview")).toBe("preview");
    expect(settingsSectionFromSearch("?section=editor")).toBe("editor");
    expect(settingsSectionFromSearch("?section=nonsense")).toBe(DEFAULT_SETTINGS_SECTION);
    expect(settingsSectionFromSearch("")).toBe(DEFAULT_SETTINGS_SECTION);
  });

  it("knows its own values and nothing else", () => {
    for (const section of SETTINGS_SECTIONS) expect(isSettingsSection(section)).toBe(true);
    expect(isSettingsSection("environment")).toBe(false);
  });
});
