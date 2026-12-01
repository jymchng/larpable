import { getTableColumns, getTableName, isTable } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import * as organisations from "./organisations";

const tables = Object.entries(organisations).filter(([, value]) => isTable(value));

describe("organisations schema", () => {
  it("exports concrete tables", () => {
    expect(tables.length).toBeGreaterThan(0);
  });

  it.each(tables)("%s has a name and columns", (_name, table) => {
    expect(getTableName(table as never)).toMatch(/\w+/);
    expect(Object.keys(getTableColumns(table as never)).length).toBeGreaterThan(
      0,
    );
  });

  it("exposes the organisation role enum values", () => {
    expect(organisations.organisationRole.enumValues).toEqual(
      expect.arrayContaining(["owner", "admin", "member"]),
    );
  });

  it("links memberships to both an organisation and a user", () => {
    const columns = getTableColumns(organisations.memberships);

    expect(Object.keys(columns)).toEqual(
      expect.arrayContaining(["organisationId", "userId"]),
    );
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
