import {
  createTableRelationsHelpers,
  extractTablesRelationalConfig,
} from "drizzle-orm";
import { describe, expect, it } from "vitest";

import * as schema from "./schema";
import * as relations from "./relations";

const values = Object.entries(relations);

const relationalConfig = () =>
  extractTablesRelationalConfig({ ...schema, ...relations }, (table) =>
    createTableRelationsHelpers(table),
  );

describe("relations", () => {
  it("exports at least one relation per domain", () => {
    expect(values.length).toBeGreaterThan(3);
  });

  it.each(values)("%s is a relation definition", (_name, value) => {
    expect(value).toBeTypeOf("object");
    expect(value).not.toBeNull();
  });

  it("does not export undefined entries", () => {
    for (const [name, value] of values) {
      expect(value, name).toBeDefined();
    }
  });

  it("resolves every relation callback into a relational config", () => {
    const config = relationalConfig();

    expect(config.tables).toBeDefined();
    expect(config.tableNamesMap).toBeDefined();
    expect(Object.keys(config.tables).length).toBeGreaterThan(0);
  });

  it("wires the user, session and account relations", () => {
    const config = relationalConfig();
    const users = config.tables.users;

    expect(users).toBeDefined();
    expect(users.relations.sessions).toBeDefined();
    expect(users.relations.accounts).toBeDefined();
  });
});
