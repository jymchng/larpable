import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ server: false }));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-query")>();

  return {
    ...actual,
    get isServer() {
      return flags.server;
    },
  };
});

const importQueryClient = async () => {
  vi.resetModules();
  return import("./query-client");
};

describe("query-client", () => {
  beforeEach(() => {
    flags.server = false;
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("builds a QueryClient with server-friendly defaults", async () => {
    const { makeQueryClient } = await importQueryClient();
    const client = makeQueryClient();

    expect(client.getDefaultOptions().queries?.staleTime).toBeDefined();
  });

  it("dehydrates pending queries as well as successful ones", async () => {
    const { makeQueryClient } = await importQueryClient();
    const client = makeQueryClient();
    const shouldDehydrate =
      client.getDefaultOptions().dehydrate?.shouldDehydrateQuery;

    expect(shouldDehydrate).toBeTypeOf("function");

    const pending = { state: { status: "pending" } } as never;
    const success = { state: { status: "success" } } as never;

    expect(shouldDehydrate?.(pending)).toBe(true);
    expect(shouldDehydrate?.(success)).toBe(true);
  });

  it("creates a brand-new client for every server render", async () => {
    flags.server = true;

    const { getQueryClient } = await importQueryClient();

    const first = getQueryClient();
    const second = getQueryClient();

    expect(second).not.toBe(first);
    expect(first.getDefaultOptions().queries?.staleTime).toBeDefined();
  });

  it("reuses one client in the browser", async () => {
    flags.server = false;

    const { getQueryClient } = await importQueryClient();

    expect(getQueryClient()).toBe(getQueryClient());
  });
});
