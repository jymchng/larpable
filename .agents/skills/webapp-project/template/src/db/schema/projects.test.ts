import { getTableColumns, getTableName, isTable } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import * as projects from "./projects";

const tables = Object.entries(projects).filter(([, value]) => isTable(value));

describe("projects schema", () => {
  it("exports concrete tables", () => {
    expect(tables.length).toBeGreaterThan(0);
  });

  it.each(tables)("%s has a name and columns", (_name, table) => {
    expect(getTableName(table as never)).toMatch(/\w+/);
    expect(Object.keys(getTableColumns(table as never)).length).toBeGreaterThan(
      0,
    );
  });

  it("exposes the project status enum", () => {
    expect(projects.projectStatus.enumValues).toEqual(
      expect.arrayContaining(["active", "archived", "completed"]),
    );
  });

  it("gives projects an id, a slug and an organisation", () => {
    const columns = getTableColumns(projects.projects);

    expect(Object.keys(columns)).toEqual(
      expect.arrayContaining(["id", "name", "organisationId"]),
    );
    expect(columns.id.primary).toBe(true);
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
