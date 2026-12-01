# Testing

Two runners, one gate: **Vitest** for everything that can run in a process, **Playwright** for journeys that must be real. Coverage below 81% fails the build.

## Tooling

| Tool | Version | Role |
| --- | --- | --- |
| `vitest` | 3.2 | Unit, component and integration tests. |
| `@vitest/coverage-v8` | 3.2 | Coverage provider, gate at 81% per metric. |
| `jsdom` | 31 | DOM environment for component tests. |
| `@testing-library/react` + `user-event` | 16 / 14 | Behavioural component tests. |
| `@testing-library/jest-dom` | 8 | DOM matchers (`toBeInTheDocument`, etc.). |
| `msw` | 3 | HTTP mocking at the network boundary. |
| `@playwright/test` | 1.65 | End-to-end journeys, real browser, real server. |

`vitest.config.ts` enables `tsconfigPaths` so `@/` imports resolve exactly as in the app, and `clearMocks` + `mockReset` so no test inherits another's state.

## Where tests live

| Location | Kind | Typical test |
| --- | --- | --- |
| `src/lib/*.test.ts` | Unit | `formatCurrency` rounding, `queryKeys` shape. |
| `src/server/**/*.test.ts` | Unit / integration | Permission checks, transaction rollback, validation errors. |
| `src/components/**/*.test.tsx` | Component | Form validation messages, disabled states, keyboard flow. |
| `e2e/*.spec.ts` | End-to-end | Sign-up → create org → create project → sign out. |
| `tests/setup.ts` | Infrastructure | jsdom, MSW server lifecycle, env stubs, cleanup. |

One test file beside the unit it covers; one e2e spec per user journey, not per page.

## Coverage gate

```
lines 81 · functions 81 · branches 81 · statements 81
```

Provider `v8` with `text`, `html`, `lcov` and `json-summary` reports in `coverage/`. CI reuses this file rather than recomputing thresholds.

Excluded from coverage (deliberately):

| Excluded | Reason |
| --- | --- |
| `src/app/**/{layout,page,loading,error,not-found}.tsx` | Framework entry points; covered by e2e. |
| `src/db/migrations/**` | Generated SQL. |
| `**/*.stories.{ts,tsx}` | Visual fixtures. |
| `**/*.test.{ts,tsx}`, `**/*.spec.{ts,tsx}`, `e2e/**` | Tests themselves. |
| `src/lib/env.ts` | Validation exercised at boot. |
| `src/types/*`, `*.config.*` | Declarations and config. |

Raising the floor is welcome; lowering it is a decision to record in the PR. Do not add files to the exclusion list to make a number green — move logic out of framework files instead.

## What to test at which level

| Behaviour | Level | Note |
| --- | --- | --- |
| Pure functions, formatting, key factories | Unit | Fast, no mocks needed. |
| Server Action: validation, permission, side effect | Integration | Real `zod`, mocked DB or test transaction. |
| Query scoping by tenant | Integration | The highest-value test in a multi-tenant app. |
| Component state, labels, error text, a11y roles | Component | Query by role/label, never by class. |
| Auth redirect, session expiry, OAuth round-trip | e2e | Only a real cookie jar proves it. |
| Payment/checkout flow | e2e + webhook unit test | Signature verification gets its own unit test. |

If a behaviour can be asserted without a browser, it belongs in Vitest.

## Patterns

### Component test

```tsx
it("shows a validation error when the name is empty", async () => {
  const user = userEvent.setup();
  render(<ProjectForm onSubmit={vi.fn()} />);

  await user.click(screen.getByRole("button", { name: /create/i }));

  expect(await screen.findByText(/name is required/i)).toBeInTheDocument();
});
```

- Query by role, label or text — mirroring what a user (or screen reader) sees.
- `await user.click`, never `fireEvent`, so focus and event ordering match the browser.
- Wrap components that read the query cache in a test-only `QueryClientProvider` with `retry: false`.

### Network mocking

MSW handlers live next to the test or in `tests/msw/handlers.ts`. `tests/setup.ts` starts the server with `onUnhandledRequest: "error"`, so an unexpected fetch fails the test instead of hitting the network.

### Server Action / service test

```ts
vi.mock("@/db", () => ({ db: mockDb }));
```

Mock at the repository boundary, not at Drizzle's internals. Assert both the returned envelope and the write (`expect(mockInsert).toHaveBeenCalledOnce()`), plus the negative case where the caller lacks the role.

### Auth in tests

| Situation | Approach |
| --- | --- |
| Component reads a session | Pass a session object through the mocking helper; never hit Better Auth. |
| Server Action needs a user | Mock the session resolver module. |
| Route guard behaviour | Playwright with storage state (see below). |

## End-to-end

`playwright.config.ts`:

| Setting | Value |
| --- | --- |
| `webServer` | `pnpm dev` (or the built app in CI) on `BASE_URL`, 120s start timeout, reused locally. |
| `use.baseURL` | `http://localhost:3000` unless `BASE_URL` is set. |
| `fullyParallel` | `true` |
| `retries` | `2` in CI, `0` locally |
| `workers` | `2` in CI |
| `forbidOnly` | `true` in CI (a stray `.only` fails the run) |
| timeouts | 60s test, 10s expect |
| reporters | `html` + `github` in CI, `list` locally |

Guidelines:

- Seed state through the API or a fixture helper, not by clicking through the UI in `beforeEach`.
- Authenticate once per project using `storageState`, then reuse it.
- Prefer `getByRole`/`getByLabel`; `data-testid` is a last resort for layout-only elements.
- Assert the outcome a user cares about ("project appears in the list"), not implementation detail.
- Flaky tests are fixed or deleted — never retried into silence.

## CI

| Stage | Command | Gate |
| --- | --- | --- |
| Install | `pnpm install --frozen-lockfile` | Lockfile drift fails. |
| Static | `pnpm format:check && pnpm lint && pnpm typecheck` | Any error fails. |
| Unit | `pnpm test:coverage` | 81% thresholds. |
| e2e | `pnpm test:e2e` with Postgres service + `pnpm db:migrate` + `pnpm db:seed` | Journeys pass. |
| Build | `pnpm build` | Production build must exist before deploy. |

The pre-push hook runs `typecheck` + `test`; CI adds coverage, e2e and build.

## Debugging

| Symptom | Cause | Fix |
| --- | --- | --- |
| `matchMedia is not a function` | jsdom gap | Stub in `tests/setup.ts`. |
| `Cannot find module '@/...'` | Path alias | Ensure `vite-tsconfig-paths` plugin is active. |
| MSW "unhandled request" | Missing handler | Add a handler rather than silencing the error. |
| Component test cannot find text | Still loading | Use `findBy*` (async) and `retry: false` on the test client. |
| Coverage drops on a refactor | Logic moved into an excluded file | Move it back into `src/lib` or `src/server` and test it. |
| e2e passes locally, fails in CI | Shared server state | Reset fixtures per spec; unique names with `Date.now()`. |
