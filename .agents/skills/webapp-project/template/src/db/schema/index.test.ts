import { describe, expect, it } from "vitest";

import * as schema from "./index";

const expected = [
  "users",
  "sessions",
  "accounts",
  "verifications",
  "organisations",
  "memberships",
  "projects",
  "subscriptions",
];

describe("schema barrel", () => {
  it("re-exports every table module", () => {
    for (const name of expected) {
      expect(schema, name).toHaveProperty(name);
    }
  });

  it("re-exports the enums", () => {
    expect(schema.projectStatus).toBeDefined();
    expect(schema.organisationRole).toBeDefined();
    expect(schema.subscriptionStatus).toBeDefined();
  });
});
