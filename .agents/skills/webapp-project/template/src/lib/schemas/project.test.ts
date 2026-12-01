import { describe, expect, it } from "vitest";

import {
  createProjectSchema,
  orgSlugSchema,
  projectDescriptionSchema,
  projectListQuerySchema,
  projectNameSchema,
  projectPageSchema,
  projectStatusSchema,
  updateProjectStatusSchema,
} from "./project";

const uuid = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

describe("projectStatusSchema", () => {
  it.each(["active", "archived", "completed"])("accepts %s", (status) => {
    expect(projectStatusSchema.parse(status)).toBe(status);
  });

  it("rejects an unknown status", () => {
    expect(projectStatusSchema.safeParse("deleted").success).toBe(false);
    expect(projectStatusSchema.safeParse(undefined).success).toBe(false);
  });
});

describe("orgSlugSchema", () => {
  it("accepts lowercase, mixed-case and hyphenated slugs", () => {
    for (const slug of ["acme", "acme-labs", "A1", "a"]) {
      expect(orgSlugSchema.parse(slug)).toBe(slug);
    }
  });

  it("accepts a slug at the maximum length", () => {
    expect(orgSlugSchema.parse("a".repeat(120))).toHaveLength(120);
  });

  it("rejects an empty slug", () => {
    const result = orgSlugSchema.safeParse("");
    expect(result.success).toBe(false);
  });

  it("rejects a slug longer than the maximum", () => {
    expect(orgSlugSchema.safeParse("a".repeat(121)).success).toBe(false);
  });

  it.each(["acme_labs", "acme labs", "-acme", "acme!", "acme.labs"])(
    "rejects the malformed slug %s",
    (slug) => {
      expect(orgSlugSchema.safeParse(slug).success).toBe(false);
    },
  );

  it("rejects non-string input", () => {
    expect(orgSlugSchema.safeParse(42).success).toBe(false);
  });
});

describe("projectNameSchema", () => {
  it("trims surrounding whitespace", () => {
    expect(projectNameSchema.parse("  My Project  ")).toBe("My Project");
  });

  it("keeps an already-clean name", () => {
    expect(projectNameSchema.parse("Atlas")).toBe("Atlas");
  });

  it("accepts a name at the maximum length", () => {
    expect(projectNameSchema.parse("n".repeat(120))).toHaveLength(120);
  });

  it("rejects blank and whitespace-only names", () => {
    expect(projectNameSchema.safeParse("").success).toBe(false);
    expect(projectNameSchema.safeParse("   ").success).toBe(false);
  });

  it("rejects a name longer than the maximum", () => {
    expect(projectNameSchema.safeParse("n".repeat(121)).success).toBe(false);
  });
});

describe("projectDescriptionSchema", () => {
  it("is optional", () => {
    expect(projectDescriptionSchema.parse(undefined)).toBeUndefined();
  });

  it("maps an empty string to undefined", () => {
    expect(projectDescriptionSchema.parse("")).toBeUndefined();
  });

  it("trims a real description", () => {
    expect(projectDescriptionSchema.parse("  A short brief.  ")).toBe(
      "A short brief.",
    );
  });

  it("accepts a description at the maximum length", () => {
    expect(projectDescriptionSchema.parse("d".repeat(1000))).toHaveLength(1000);
  });

  it("rejects a description longer than the maximum", () => {
    expect(projectDescriptionSchema.safeParse("d".repeat(1001)).success).toBe(
      false,
    );
  });
});

describe("createProjectSchema", () => {
  it("applies defaults for omitted optional fields", () => {
    expect(createProjectSchema.parse({ orgSlug: "acme", name: "Atlas" })).toEqual(
      {
        orgSlug: "acme",
        name: "Atlas",
        status: "active",
        description: undefined,
      },
    );
  });

  it("accepts a fully specified project and normalises values", () => {
    const parsed = createProjectSchema.parse({
      orgSlug: "acme-labs",
      name: "  Atlas  ",
      description: "  The map.  ",
      status: "archived",
    });

    expect(parsed).toEqual({
      orgSlug: "acme-labs",
      name: "Atlas",
      description: "The map.",
      status: "archived",
    });
  });

  it("rejects an invalid organisation slug", () => {
    expect(
      createProjectSchema.safeParse({ orgSlug: "not valid", name: "Atlas" })
        .success,
    ).toBe(false);
  });

  it("rejects a missing name", () => {
    expect(createProjectSchema.safeParse({ orgSlug: "acme" }).success).toBe(
      false,
    );
  });

  it("rejects an unknown status", () => {
    expect(
      createProjectSchema.safeParse({
        orgSlug: "acme",
        name: "Atlas",
        status: "deleted",
      }).success,
    ).toBe(false);
  });
});

describe("projectPageSchema", () => {
  it("coerces numeric strings", () => {
    expect(projectPageSchema.parse("3")).toBe(3);
  });

  it("accepts numbers unchanged", () => {
    expect(projectPageSchema.parse(2)).toBe(2);
  });

  it("defaults to page 1", () => {
    expect(projectPageSchema.parse(undefined)).toBe(1);
  });

  it("rejects zero, negatives, fractions and text", () => {
    for (const value of [0, -1, 1.5, "abc"]) {
      expect(projectPageSchema.safeParse(value).success).toBe(false);
    }
  });

  it("rejects pages above the maximum", () => {
    expect(projectPageSchema.safeParse(10_000).success).toBe(true);
    expect(projectPageSchema.safeParse(10_001).success).toBe(false);
  });
});

describe("projectListQuerySchema", () => {
  it("defaults an empty query to the first page", () => {
    expect(projectListQuerySchema.parse({})).toEqual({
      page: 1,
      status: undefined,
    });
  });

  it("parses a complete query string", () => {
    expect(
      projectListQuerySchema.parse({
        page: "2",
        status: "completed",
      }),
    ).toEqual({ page: 2, status: "completed" });
  });

  it("rejects a malformed page", () => {
    expect(projectListQuerySchema.safeParse({ page: "nope" }).success).toBe(
      false,
    );
  });

  it("rejects an unknown status", () => {
    expect(
      projectListQuerySchema.safeParse({ status: "deleted" }).success,
    ).toBe(false);
  });

  it("rejects an out-of-range page", () => {
    expect(projectListQuerySchema.safeParse({ page: "0" }).success).toBe(false);
  });
});

describe("updateProjectStatusSchema", () => {
  it("accepts each known status", () => {
    for (const status of ["active", "archived", "completed"]) {
      expect(updateProjectStatusSchema.parse({ projectId: uuid, status })).toEqual(
        { projectId: uuid, status },
      );
    }
  });

  it("requires a project id", () => {
    expect(updateProjectStatusSchema.safeParse({ status: "active" }).success).toBe(
      false,
    );
  });

  it("requires a valid uuid and status", () => {
    expect(
      updateProjectStatusSchema.safeParse({ projectId: uuid }).success,
    ).toBe(false);
    expect(
      updateProjectStatusSchema.safeParse({
        projectId: uuid,
        status: "deleted",
      }).success,
    ).toBe(false);
    expect(
      updateProjectStatusSchema.safeParse({
        projectId: "not-a-uuid",
        status: "active",
      }).success,
    ).toBe(false);
  });
});
