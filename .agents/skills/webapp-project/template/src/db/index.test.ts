import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { drizzleMock, fakeDb, postgresMock } = vi.hoisted(() => {
  const fakeDb = {
    select: () => "selected",
    query: { users: { findMany: () => [] } },
  };

  return {
    fakeDb,
    drizzleMock: vi.fn(() => fakeDb),
    postgresMock: vi.fn(() => ({ client: true })),
  };
});

vi.mock("postgres", () => ({ default: postgresMock }));
vi.mock("drizzle-orm/postgres-js", () => ({ drizzle: drizzleMock }));

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const DATABASE_URL = "postgres://user:password@127.0.0.1:5432/webapp_test";

const importDb = async () => {
  vi.resetModules();
  return import("./index");
};

const clearCachedDb = () => {
  delete (globalThis as { __webappDb?: unknown }).__webappDb;
};

describe("db client", () => {
  beforeEach(() => {
    clearCachedDb();
    vi.clearAllMocks();
    vi.stubEnv("DATABASE_URL", DATABASE_URL);
  });

  afterEach(() => {
    clearCachedDb();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("creates the client lazily on first use and caches it", async () => {
    const { getDb } = await importDb();

    expect(postgresMock).not.toHaveBeenCalled();

    const first = getDb();

    expect(first).toBe(fakeDb);
    expect(postgresMock).toHaveBeenCalledTimes(1);
    expect(drizzleMock).toHaveBeenCalledTimes(1);

    expect(getDb()).toBe(first);
    expect(postgresMock).toHaveBeenCalledTimes(1);
  });

  it("passes the connection string and pooler-safe options to postgres", async () => {
    const { getDb } = await importDb();

    getDb();

    expect(postgresMock).toHaveBeenCalledWith(
      DATABASE_URL,
      expect.objectContaining({ prepare: false, connect_timeout: 10 }),
    );
  });

  it("binds methods through the proxy", async () => {
    const { db } = await importDb();

    expect(typeof db.select).toBe("function");
    expect(db.select()).toBe("selected");
    expect(db.select).not.toBe(db.select);
  });

  it("passes non-function properties through untouched", async () => {
    const { db } = await importDb();

    expect(db.query).toBe(fakeDb.query);
  });

  it("does not open a connection until a property is read", async () => {
    const { db } = await importDb();

    expect(postgresMock).not.toHaveBeenCalled();

    void db.select;

    expect(postgresMock).toHaveBeenCalledTimes(1);
  });

  it("throws a helpful error when DATABASE_URL is missing", async () => {
    vi.stubEnv("DATABASE_URL", "");

    const { getDb } = await importDb();

    expect(() => getDb()).toThrow(/DATABASE_URL is not set/);
    expect(postgresMock).not.toHaveBeenCalled();
  });

  it("surfaces the same error when the proxy is read without configuration", async () => {
    vi.stubEnv("DATABASE_URL", "");

    const { db } = await importDb();

    expect(() => db.select).toThrow(/DATABASE_URL is not set/);
  });
});
