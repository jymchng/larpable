import { describe, expect, it } from "vitest";
import { FakeEnvironment } from "@/env/fake-environment";
import { executeComposerCommand } from "@/ui/composer-command";

describe("composer ! command", () => {
  it("executes only the explicit prefix and packages command plus output for the agent", async () => {
    const environment = new FakeEnvironment({ handlers: { "printf hi": { stdout: "hi", stderr: "warning", exitCode: 3 } } });
    await environment.initialize();
    const prompt = await executeComposerCommand("! printf hi", environment, new AbortController().signal);
    expect(environment.calls).toContainEqual({ method: "execute", command: "printf hi", cwd: "/workspace" });
    expect(prompt).toContain("`printf hi`");
    expect(prompt).toContain("Exit code: 3");
    expect(prompt).toContain("Captured stdout:\n\nhi");
    expect(prompt).toContain("Captured stderr:\n\nwarning");
    expect(await executeComposerCommand("use ! as punctuation", environment, new AbortController().signal)).toBeNull();
  });

  it("rejects an empty shortcut and propagates command cancellation/errors", async () => {
    const environment = new FakeEnvironment();
    await environment.initialize();
    await expect(executeComposerCommand("! ", environment, new AbortController().signal)).rejects.toThrow("Usage:");
    const abort = new AbortController();
    abort.abort();
    environment.script("echo hi", (_command, options) => {
      expect(options.signal).toBe(abort.signal);
      throw new Error("cancelled");
    });
    await expect(executeComposerCommand("! echo hi", environment, abort.signal)).rejects.toThrow("cancelled");
    environment.script("late", async () => {
      abort.abort();
      return { stdout: "late output" };
    });
    await expect(executeComposerCommand("! late", environment, abort.signal)).rejects.toThrow("cancelled");
  });
});
