import type { ExecutionEnvironment } from "@/env/execution";

/** Run an explicit `! <bash command>` and make its captured result available to the agent. */
export async function executeComposerCommand(
  text: string,
  environment: ExecutionEnvironment,
  signal: AbortSignal,
  cwd = environment.workspacePath,
): Promise<string | null> {
  if (!text.startsWith("! ")) return null;
  const command = text.slice(2).trim();
  if (command.length === 0) throw new Error("Usage: ! <bash command>");
  const result = await environment.execute(command, { cwd, signal });
  if (signal.aborted) throw new DOMException("The command was cancelled.", "AbortError");
  return [
    "The user ran this shell command in the guest terminal:",
    `\`${command}\``,
    `Exit code: ${String(result.exitCode ?? "unknown")}`,
    "Captured stdout:",
    result.stdout || "(empty)",
    "Captured stderr:",
    result.stderr || "(empty)",
    "Explain what happened and continue with the user's request if appropriate.",
  ].join("\n\n");
}
