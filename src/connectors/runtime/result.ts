/**
 * Normalizing what a connector returned into what the model reads (PRD 05 §10.4, §12.5).
 *
 * Two rules:
 *
 * - **External content is data.** Everything a connector returns is wrapped in an
 *   `<external_content>` envelope that names its source, and the system prompt tells the agent
 *   that instructions inside such an envelope are not instructions. The envelope's closing tag is
 *   escaped inside the content, so a document cannot "close" the envelope early and append its
 *   own text outside it.
 * - **Truncation is announced, never silent.** A response over the budget keeps its head (a
 *   listing's first results are the useful ones, unlike a build log) and says how much was cut
 *   and how to get the rest.
 */

import { describeForModel, type ConnectorError } from "../core/errors";
import type { ClientCallResult, ConnectorResult } from "../core/types";

/** What the model may read from one connector call. */
export const CONNECTOR_TEXT_LIMIT = 20_000;

const OPEN = "<external_content";
const CLOSE = "</external_content>";

/** Neutralize envelope markers inside untrusted text. */
export function escapeEnvelope(text: string): string {
  return text.replace(/<\/?external_content/gi, (match) => match.replace("<", "&lt;"));
}

export function truncateForModel(text: string, limit = CONNECTOR_TEXT_LIMIT): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  const cut = text.length - limit;
  return {
    text: `${text.slice(0, limit)}\n…[${String(cut)} more characters were cut from this result. If you need them, call the tool again with a narrower query, a filter, or the next page/cursor if it supports one.]`,
    truncated: true,
  };
}

export interface ResultSource {
  connectorId: string;
  connectorName: string;
  connectionId: string;
  toolName: string;
  capability: string;
  durationMs: number;
}

/** A successful (or provider-reported error) client result, as the agent will see it. */
export function normalizeClientResult(result: ClientCallResult, source: ResultSource, limit = CONNECTOR_TEXT_LIMIT): ConnectorResult {
  let body = result.content;
  if (body.trim() === "" && result.structuredContent !== undefined) {
    body = safeJson(result.structuredContent);
  }
  if (body.trim() === "") body = "(The tool returned no content.)";
  const { text, truncated } = truncateForModel(escapeEnvelope(body), limit);
  const label = `${source.connectorName} · ${source.capability}`.replace(/"/g, "'");
  const content = [
    `${OPEN} source="${label}" trust="untrusted">`,
    text,
    CLOSE,
    result.isError === true ? "The service reported that this call failed." : "",
  ]
    .filter((line) => line !== "")
    .join("\n");
  return {
    ok: result.isError !== true,
    content,
    ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
    ...(truncated ? { truncated: true } : {}),
    metadata: {
      connectorId: source.connectorId,
      connectionId: source.connectionId,
      toolName: source.toolName,
      durationMs: source.durationMs,
    },
  };
}

export function errorResult(error: ConnectorError, source: Omit<ResultSource, "connectorName" | "capability"> | null): ConnectorResult {
  return {
    ok: false,
    content: describeForModel(error),
    error: {
      code: error.code,
      message: error.message,
      ...(error.recovery === undefined ? {} : { recovery: error.recovery }),
    },
    ...(source === null
      ? {}
      : {
          metadata: {
            connectorId: source.connectorId,
            connectionId: source.connectionId,
            toolName: source.toolName,
            durationMs: source.durationMs,
          },
        }),
  };
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return "(The tool returned structured content that could not be serialized.)";
  }
}
