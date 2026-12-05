// @vitest-environment jsdom
/**
 * `@` mentions of connectors, MCP servers and skills in the Composer (user request:
 * `@<my-plugin>` / `@<my-skill>`, e.g. `@Lauren Framework`).
 *
 * These drive the real component inside a real `ConnectorServiceProvider` with the in-memory
 * service, so what is asserted is what a user gets: the row appears in the `@` menu, picking it
 * inserts the *whole* name (space included), the submission carries the mention, and the context
 * inspector says whether the app can be used.
 */

import { act, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { EMPTY_DRAFT, type ComposerDraft, type ComposerSubmission } from "../../src/composer/types";
import { Composer, type ComposerProps } from "../../src/ui/composer/composer";
import { ConnectorServiceProvider } from "../../src/connectors/ui/context";
import { connection, connectorView, createFakeService } from "../connectors/fake-service";
import { createMemoryWorkspace } from "../workspace/memory-service";
import { byTestId, click, mount, press, q, settle, typeInto, unmount } from "./helpers";

let latest: ComposerDraft = EMPTY_DRAFT;

function Harness(props: Partial<ComposerProps> & { initial?: ComposerDraft }) {
  const [draft, setDraft] = useState(props.initial ?? EMPTY_DRAFT);
  latest = draft;
  return (
    <Composer
      projectKey="p1"
      onSubmit={() => undefined}
      {...props}
      draft={draft}
      onDraftChange={(next) => {
        latest = next;
        setDraft(next);
      }}
    />
  );
}

// Every test mounts its own provider tree; leaving one mounted would make `document.querySelector`
// in the next test read the previous test's rows.
afterEach(() => unmount());

const input = () => byTestId<HTMLTextAreaElement>("composer-input");
const options = () =>
  Array.from(document.querySelectorAll('[data-testid="composer-mentions"] [role="option"]')).map((option) => option.textContent ?? "");

function withConnectors(node: React.ReactNode, patch: Parameters<ReturnType<typeof createFakeService>["set"]>[0] = {}) {
  const service = createFakeService(patch);
  return mount(<ConnectorServiceProvider service={service} sessionId="sess-1">{node}</ConnectorServiceProvider>);
}

const lauren = connectorView("lauren", {
  name: "Lauren Framework",
  description: "Design system docs and components.",
  serverUrl: "https://mcp.lauren.dev/framework",
});

describe("@ mention menu", () => {
  it("offers a connector by name and inserts the whole name, space included", async () => {
    withConnectors(<Harness service={null} />, { connectors: [lauren], connections: [connection("c1", "lauren")] });
    typeInto(input(), "please use @Laur");
    await settle(20);
    expect(options()[0]).toContain("Lauren Framework");
    press(input(), "Enter");
    expect(latest.text).toBe("please use @Lauren Framework ");
  });

  it("stays a connector mention once the name contains a space", async () => {
    withConnectors(<Harness service={null} />, { connectors: [lauren], connections: [connection("c1", "lauren")] });
    typeInto(input(), "please use @Lauren Frame");
    await settle(20);
    // The menu is still open and still the connector's: a name with a space is not a file search.
    expect(byTestId("composer-mentions").textContent).toContain("Connectors, skills and files");
    expect(options()[0]).toContain("Lauren Framework");
    press(input(), "Enter");
    expect(latest.text).toBe("please use @Lauren Framework ");
  });

  it("offers the MCP server's host as a second way to name the same connector", async () => {
    withConnectors(<Harness service={null} />, { connectors: [lauren], connections: [connection("c1", "lauren")] });
    typeInto(input(), "@mcp.lau");
    await settle(20);
    expect(options()[0]).toContain("mcp.lauren.dev");
    expect(options()[0]).toContain("MCP server");
  });

  it("offers the user's enabled skills and not the switched-off ones", async () => {
    withConnectors(<Harness service={null} />, {
      skills: [
        { id: "s1", name: "Conventional commits", description: "Imperative mood.", instructions: "x", enabled: true, createdAt: 1, updatedAt: 1 },
        { id: "s2", name: "Old style", description: "Off.", instructions: "y", enabled: false, createdAt: 1, updatedAt: 1 },
      ],
    });
    typeInto(input(), "@Conv");
    await settle(20);
    expect(options()[0]).toContain("Conventional commits");
    expect(options()[0]).toContain("Skill");
    typeInto(input(), "@Old");
    await settle(20);
    expect(options().some((label) => label.includes("Old style"))).toBe(false);
  });

  it("says why an unusable connector cannot be used, and still inserts it", async () => {
    withConnectors(<Harness service={null} />, { connectors: [lauren] });
    typeInto(input(), "@Lauren");
    await settle(20);
    expect(options()[0]).toContain("Not connected");
    press(input(), "Enter");
    expect(latest.text).toBe("@Lauren Framework ");
  });

  it("leaves the file menu exactly as it was when no connector matches", async () => {
    // With a workspace, `@src/App` is the file search it always was.
    const workspace = createMemoryWorkspace({ "src/App.tsx": "app" });
    withConnectors(<Harness service={workspace} />, { connectors: [lauren], connections: [connection("c1", "lauren")] });
    typeInto(input(), "@src/App");
    await settle(220);
    // No connector name starts with `src/App`, so the file half owns the token.
    expect(byTestId("composer-mentions").textContent).toContain("Files and folders");
    expect(options()[0]).toContain("src/App.tsx");
    press(input(), "Enter");
    expect(latest.text).toBe("@src/App.tsx ");
  });

  it("sends the mention on the submission", async () => {
    const sent: ComposerSubmission[] = [];
    withConnectors(
      <Harness service={null} onSubmit={(submission) => void sent.push(submission)} />,
      { connectors: [lauren], connections: [connection("c1", "lauren")] },
    );
    typeInto(input(), "polish @Lauren Framework please");
    await settle(20);
    press(input(), "Enter", { ctrlKey: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toBe("polish @Lauren Framework please");
    expect(sent[0]!.mentions).toEqual([{ key: "connector:lauren", kind: "connector", name: "Lauren Framework" }]);
  });

  it("sends no mention field when nothing is mentioned", async () => {
    const sent: ComposerSubmission[] = [];
    withConnectors(<Harness service={null} onSubmit={(submission) => void sent.push(submission)} />, {
      connectors: [lauren],
      connections: [connection("c1", "lauren")],
    });
    typeInto(input(), "no connectors here");
    await settle(20);
    press(input(), "Enter", { ctrlKey: true });
    expect(sent[0]!.mentions).toBeUndefined();
  });

  it("shows a mounted mention, and why it is unusable, in the context inspector", async () => {
    withConnectors(<Harness initial={{ text: "polish @Lauren Framework", attachments: [], mode: "agent" }} service={null} />, {
      connectors: [lauren],
    });
    await settle(20);
    expect(byTestId("composer-context-summary").getAttribute("aria-label")).toContain("1 connector or skill");
    click(byTestId("composer-context-summary"));
    await settle(20);
    const row = byTestId("composer-context-mention");
    expect(row.dataset.mention).toBe("connector:lauren");
    expect(row.dataset.usable).toBe("false");
    expect(byTestId("composer-context-mention-detail").textContent).toContain("Not usable right now: Not connected");
  });

  it("counts the connector, not the first word of its name, as a file", async () => {
    withConnectors(<Harness initial={{ text: "polish @Lauren Framework", attachments: [], mode: "agent" }} service={null} />, {
      connectors: [lauren],
      connections: [connection("c1", "lauren")],
    });
    await settle(20);
    // "1 file" would be `@Lauren Framework` read as a mention of a file called "Lauren".
    expect(byTestId("composer-context-summary").getAttribute("aria-label")).toBe(
      "Inspect the attached context (1 connector or skill)",
    );
  });

  it("removes a connector mention from the prompt", async () => {
    withConnectors(<Harness initial={{ text: "polish @Lauren Framework please", attachments: [], mode: "agent" }} service={null} />, {
      connectors: [lauren],
      connections: [connection("c1", "lauren")],
    });
    await settle(20);
    click(byTestId("composer-context-summary"));
    await settle(20);
    click(byTestId("composer-context-mention-remove"));
    // The words go with it: leaving "polish  Framework please" behind would be a half-edited name.
    expect(latest.text).toBe("polish please");
  });

  it("does not add the connector mention as a workspace file", async () => {
    withConnectors(<Harness initial={{ text: "polish @Lauren Framework", attachments: [], mode: "agent" }} service={null} />, {
      connectors: [lauren],
      connections: [connection("c1", "lauren")],
    });
    await settle(20);
    click(byTestId("composer-context-summary"));
    await settle(20);
    // A file mention of "Lauren" would appear here as a missing path. It must not.
    expect(q('[data-testid="composer-context-item"]')).toBeNull();
    expect(byTestId("composer-context-mention").dataset.usable).toBe("true");
  });

  it("renders nothing new outside a connector provider", async () => {
    mount(<Harness service={null} />);
    typeInto(input(), "@Lauren");
    await settle(20);
    expect(options()).toEqual([]);
    expect(latest.text).toBe("@Lauren");
    unmount();
  });
});

describe("insertion", () => {
  it("does not duplicate words when the caret sits inside the name", async () => {
    withConnectors(<Harness service={null} />, { connectors: [lauren], connections: [connection("c1", "lauren")] });
    typeInto(input(), "@Lauren Fram");
    await settle(20);
    act(() => {
      input().setSelectionRange("@Lauren Fram".length, "@Lauren Fram".length);
      input().dispatchEvent(new Event("select", { bubbles: true }));
    });
    press(input(), "Enter");
    expect(latest.text).toBe("@Lauren Framework ");
  });
});
