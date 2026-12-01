import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { server } from "../src/test/msw/server";

/**
 * Shared test environment. MSW is the default network boundary: tests never
 * reach the internet, and an unhandled request fails loudly instead of quietly
 * hitting a real service.
 */
vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
vi.stubEnv("SKIP_ENV_VALIDATION", "true");

beforeAll(() => {
  server.listen({ onUnhandledRequest: "error" });
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});
