import { getTableColumns, getTableName, isTable } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import * as auth from "./auth";

const tables = Object.entries(auth).filter(([, value]) => isTable(value));

describe("auth schema", () => {
  it("exports concrete tables", () => {
    expect(tables.length).toBeGreaterThan(0);
  });

  it.each(tables)("%s has a name and columns", (_name, table) => {
    expect(getTableName(table as never)).toMatch(/\w+/);
    expect(Object.keys(getTableColumns(table as never)).length).toBeGreaterThan(
      0,
    );
  });

  it("gives every table an id column", () => {
    for (const [name, table] of tables) {
      expect(
        Object.keys(getTableColumns(table as never)),
        `${name} is missing an id`,
      ).toContain("id");
    }
  });

  it("keeps the better-auth relation tables addressable", () => {
    expect(auth.users).toBeDefined();
    expect(auth.sessions).toBeDefined();
    expect(auth.accounts).toBeDefined();
    expect(auth.verifications).toBeDefined();
  });

  it("exposes the table config used by the query builder", () => {
    for (const [name, table] of tables) {
      const config = getTableConfig(table as never);
      expect(config.name, name).toMatch(/\w+/);
      expect(config.columns.length).toBeGreaterThan(0);

      for (const foreignKey of config.foreignKeys) {
        expect(foreignKey.reference()).toBeDefined();
      }
    }
  });

  it("materialises every foreign-key reference", () => {
    for (const [, table] of tables) {
      for (const column of Object.values(getTableColumns(table as never))) {
        const configs =
          (column as { foreignKeyConfigs?: { ref: () => unknown }[] })
            .foreignKeyConfigs ?? [];

        for (const { ref } of configs) {
          expect(ref()).toBeDefined();
        }
      }
    }
  });
});
