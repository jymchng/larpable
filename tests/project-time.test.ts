import { describe, expect, it } from "vitest";

import { describeProjectStatus, relativeTime } from "../src/ui/project-time";

const MINUTE = 60_000;

const EMPTY_PROJECT_STATE = {
  active: null,
  projects: [],
  saving: false,
  dirty: false,
  lastSavedAt: null,
  error: null,
};

const OPEN_PROJECT_STATE = {
  active: { id: "p1", name: "site", template: "vite-react", createdAt: 0, updatedAt: 0, fileCount: 1, conversation: [] },
  projects: [],
  saving: false,
  dirty: false,
  lastSavedAt: null,
  error: null,
};

describe("relativeTime", () => {
  it("says just now inside ten seconds, and buckets the rest", () => {
    const now = 1_000_000_000;
    expect(relativeTime(now, now)).toBe("just now");
    expect(relativeTime(now - 9_000, now)).toBe("just now");
    expect(relativeTime(now - 12_000, now)).toBe("12 s ago");
    expect(relativeTime(now - 3 * MINUTE, now)).toBe("3 min ago");
    expect(relativeTime(now - 2 * 60 * MINUTE, now)).toBe("2 h ago");
    expect(relativeTime(now - 24 * 60 * MINUTE, now)).toBe("yesterday");
    expect(relativeTime(now - 3 * 24 * 60 * MINUTE, now)).toBe("3 days ago");
  });
});

describe("describeProjectStatus", () => {
  it("a save that is running beats the dirty flag that caused it", () => {
    expect(describeProjectStatus({ ...OPEN_PROJECT_STATE, saving: true, dirty: true })).toBe("Saving…");
  });

  it("unsaved changes say so instead of pretending the store is quiet", () => {
    expect(describeProjectStatus({ ...OPEN_PROJECT_STATE, dirty: true })).toBe("Unsaved changes");
  });

  it("no project is a sentence, not a blank", () => {
    expect(describeProjectStatus(EMPTY_PROJECT_STATE)).toBe("No project is open");
  });

  it("a project that has never been saved does not claim a time", () => {
    expect(describeProjectStatus({ ...OPEN_PROJECT_STATE, lastSavedAt: null })).toBe("Not saved yet");
  });

  it("a saved project says when, in the shared clock's own words", () => {
    const lastSavedAt = 1_000_000_000 - MINUTE;
    expect(describeProjectStatus({ ...OPEN_PROJECT_STATE, lastSavedAt }, 1_000_000_000)).toBe(
      "Saved 1 min ago",
    );
  });
});
