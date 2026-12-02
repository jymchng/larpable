/**
 * MCP tool input schemas → the agent's schema subset (PRD 05 §8.3, §12.5).
 *
 * An MCP server describes a tool's arguments with arbitrary JSON Schema. The agent only speaks
 * {@link ToolParameterSchema}: string/integer/number/boolean/array/object, every property
 * described, unknown properties rejected. This module converts one into the other.
 *
 * The rule is "represent faithfully or refuse", never "loosen":
 *
 * - Harmless annotations (`title`, `default`, `format`, `examples`, `pattern`, …) are ignored.
 * - `["string","null"]` and `anyOf: [{…}, {type:"null"}]` become the non-null type: the model
 *   may simply omit an optional value instead of sending `null`.
 * - Constructs the subset cannot express (`$ref`, `oneOf`, `allOf`, unions of real types, untyped
 *   values, tuples, free-form maps, deep nesting, too many properties, unsafe names) make the
 *   *property* unsupported. An unsupported optional property is dropped (and reported in
 *   `dropped`), because the tool still works without it. An unsupported required property
 *   rejects the whole tool, because no call the model could make would be valid.
 *
 * Everything in a schema came from an untrusted server: descriptions are stripped of control
 * and invisible characters, credential-shaped strings are redacted, and lengths are bounded.
 */

import { sanitizeText } from "@/connectors/core/errors";
import type { ToolParameterSchema } from "@/llm/types";

export type ObjectSchema = Extract<ToolParameterSchema, { type: "object" }>;

export type SchemaConversion =
  | { ok: true; schema: ObjectSchema; dropped: string[] }
  | { ok: false; reason: string };

/** Longest description kept on one property. */
export const MAX_PROPERTY_DESCRIPTION = 500;
/** Deepest nesting of property schemas (top-level properties are depth 1). */
export const MAX_SCHEMA_DEPTH = 6;
/** Most properties across the whole schema, at every level. */
export const MAX_TOTAL_PROPERTIES = 100;
/** Most values in a string `enum`; a longer one is dropped (the server still validates). */
export const MAX_ENUM_VALUES = 200;

const PROPERTY_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const FORBIDDEN_NAMES = new Set(["__proto__", "constructor", "prototype"]);

/** Keywords that make a schema impossible to represent. */
const UNSUPPORTED_KEYWORDS = ["$ref", "$dynamicRef", "oneOf", "allOf", "not", "if", "then", "else", "prefixItems"];

// ---------------------------------------------------------------------------------------------
// Untrusted text
// ---------------------------------------------------------------------------------------------

// C0/C1 controls except \t and \n, plus zero-width and bidi-override characters that can hide
// or reorder text in the UI and in the model's view of it.
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿]/g;

/**
 * Clean a string that came from an MCP server before it is shown to a person or a model:
 * remove control/invisible characters, redact credential-shaped substrings, bound the length.
 *
 * `sanitizeText` caps its own output at 500 characters, so longer limits are met by sanitizing
 * line-sized chunks and re-joining them.
 */
export function cleanUntrustedText(value: string, max: number): string {
  const normalized = value.replace(/\r\n?/g, "\n").replace(INVISIBLE, "").replace(/\n{3,}/g, "\n\n");
  // Work on a bounded prefix: nothing past `max` survives anyway.
  const prefix = normalized.slice(0, max + 64);
  const pieces: string[] = [];
  for (const line of prefix.split("\n")) {
    for (const chunk of splitAtWhitespace(line, 450)) pieces.push(sanitizeText(chunk));
    pieces.push("\n");
  }
  const joined = pieces.join("").replace(/\n+$/, "").replace(/[ \t]+\n/g, "\n").trim();
  if (joined.length <= max) return joined;
  return `${joined.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function splitAtWhitespace(line: string, size: number): string[] {
  if (line.length <= size) return [line];
  const out: string[] = [];
  let rest = line;
  while (rest.length > size) {
    let cut = rest.lastIndexOf(" ", size);
    if (cut <= 0) cut = size;
    out.push(`${rest.slice(0, cut)} `);
    rest = rest.slice(cut).replace(/^ +/, "");
  }
  if (rest.length > 0) out.push(rest);
  return out;
}

/** `repo_name` → "Repo name". */
export function humanizeName(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_.\-]+/g, " ")
    .trim()
    .toLowerCase();
  if (words.length === 0) return name;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function describe(raw: unknown, fallback: string): string {
  if (typeof raw === "string") {
    const cleaned = cleanUntrustedText(raw, MAX_PROPERTY_DESCRIPTION);
    if (cleaned.length > 0) return cleaned;
  }
  return fallback;
}

// ---------------------------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------------------------

type Converted = { ok: true; schema: ToolParameterSchema } | { ok: false; reason: string };

interface Context {
  dropped: string[];
  /** Properties seen so far, at every level. */
  total: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Convert an MCP tool's `inputSchema` into the agent subset.
 *
 * ```ts
 * convertToolInputSchema({ type: "object", properties: { q: { type: "string" } }, required: ["q"] });
 * // { ok: true, schema: { type: "object", description: "…", properties: { q: { type: "string",
 * //   description: "Q" } }, required: ["q"] }, dropped: [] }
 * ```
 */
export function convertToolInputSchema(schema: unknown): SchemaConversion {
  if (!isRecord(schema)) return { ok: false, reason: "the input schema is not an object" };
  const type = schema.type;
  if (type !== "object" && !(Array.isArray(type) && type.length === 1 && type[0] === "object")) {
    return { ok: false, reason: "the input schema's top-level type must be \"object\"" };
  }
  for (const keyword of UNSUPPORTED_KEYWORDS) {
    if (keyword in schema) return { ok: false, reason: `the input schema uses unsupported "${keyword}"` };
  }
  if ("anyOf" in schema) return { ok: false, reason: "the input schema uses unsupported \"anyOf\"" };
  const context: Context = { dropped: [], total: 0 };
  const result = convertObject(schema, "", 0, context, describe(schema.description, "The tool's arguments."), true);
  if (!result.ok) return result;
  return { ok: true, schema: result.schema as ObjectSchema, dropped: context.dropped };
}

/** Convert an object schema's `properties`/`required`. `depth` is the object's own depth. */
function convertObject(
  schema: Record<string, unknown>,
  path: string,
  depth: number,
  context: Context,
  description: string,
  topLevel: boolean,
): Converted {
  const rawProperties = schema.properties;
  if (rawProperties !== undefined && !isRecord(rawProperties)) {
    return { ok: false, reason: `${where(path)} has malformed "properties"` };
  }
  if (rawProperties === undefined || Object.keys(rawProperties).length === 0) {
    // A nested object with no declared properties is a free-form map: the strict validator
    // would reject every key, so the model could never fill it. The top level, by contrast,
    // simply means "no arguments".
    if (!topLevel && schema.additionalProperties !== false) {
      return { ok: false, reason: `${where(path)} is a free-form object, which is not supported` };
    }
  }
  const required = new Set<string>();
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || !schema.required.every((entry) => typeof entry === "string")) {
      return { ok: false, reason: `${where(path)} has malformed "required"` };
    }
    for (const name of schema.required as string[]) required.add(name);
  }

  const properties: Record<string, ToolParameterSchema> = {};
  const keptRequired: string[] = [];
  const entries = rawProperties === undefined ? [] : Object.entries(rawProperties);
  for (const [name, child] of entries) {
    const childPath = path === "" ? name : `${path}.${name}`;
    const isRequired = required.has(name);
    const converted = convertProperty(name, child, childPath, depth + 1, context);
    if (!converted.ok) {
      if (isRequired) return { ok: false, reason: `required ${converted.reason}` };
      context.dropped.push(childPath);
      continue;
    }
    properties[name] = converted.schema;
    if (isRequired) keptRequired.push(name);
  }
  for (const name of required) {
    // Required but never declared: the model cannot know its type.
    if (!entries.some(([key]) => key === name)) {
      return { ok: false, reason: `required property "${path === "" ? name : `${path}.${name}`}" is not declared` };
    }
  }
  return {
    ok: true,
    schema: {
      type: "object",
      description,
      properties,
      ...(keptRequired.length > 0 ? { required: keptRequired } : {}),
    },
  };
}

function where(path: string): string {
  return path === "" ? "the input schema" : `property "${path}"`;
}

function convertProperty(name: string, raw: unknown, path: string, depth: number, context: Context): Converted {
  if (FORBIDDEN_NAMES.has(name)) return { ok: false, reason: `property "${path}" has a forbidden name` };
  if (!PROPERTY_NAME.test(name)) return { ok: false, reason: `property "${path}" has an unsupported name` };
  context.total += 1;
  if (context.total > MAX_TOTAL_PROPERTIES) {
    return { ok: false, reason: `property "${path}" exceeds the limit of ${String(MAX_TOTAL_PROPERTIES)} properties` };
  }
  return convertValue(raw, path, depth, context, humanizeName(name));
}

/** Convert one value schema at `depth` (top-level properties are depth 1). */
function convertValue(raw: unknown, path: string, depth: number, context: Context, fallbackDescription: string): Converted {
  if (depth > MAX_SCHEMA_DEPTH) {
    return { ok: false, reason: `property "${path}" is nested deeper than ${String(MAX_SCHEMA_DEPTH)} levels` };
  }
  if (!isRecord(raw)) return { ok: false, reason: `property "${path}" has no usable schema` };
  for (const keyword of UNSUPPORTED_KEYWORDS) {
    if (keyword in raw) return { ok: false, reason: `property "${path}" uses unsupported "${keyword}"` };
  }

  let schema = raw;
  if ("anyOf" in schema) {
    const variants = schema.anyOf;
    if (!Array.isArray(variants)) return { ok: false, reason: `property "${path}" has malformed "anyOf"` };
    const nonNull = variants.filter((variant) => !(isRecord(variant) && variant.type === "null"));
    if (nonNull.length !== 1 || !isRecord(nonNull[0])) {
      return { ok: false, reason: `property "${path}" uses "anyOf" with several types, which is not supported` };
    }
    // The outer schema's annotations (description) win over the variant's.
    const { anyOf: _omit, ...outer } = schema;
    void _omit;
    schema = { ...nonNull[0], ...outer };
    for (const keyword of [...UNSUPPORTED_KEYWORDS, "anyOf"]) {
      if (keyword in nonNull[0]) return { ok: false, reason: `property "${path}" uses unsupported "${keyword}"` };
    }
  }

  const type = resolveType(schema);
  if (type === null) return { ok: false, reason: `property "${path}" has no single type` };
  const description = describe(schema.description, fallbackDescription);

  switch (type) {
    case "string": {
      const out: Extract<ToolParameterSchema, { type: "string" }> = { type: "string", description };
      const values = enumValues(schema);
      if (values !== undefined) (out as { enum?: readonly string[] }).enum = values;
      const minLength = nonNegativeInteger(schema.minLength);
      const maxLength = nonNegativeInteger(schema.maxLength);
      if (minLength !== undefined) (out as { minLength?: number }).minLength = minLength;
      if (maxLength !== undefined && (minLength === undefined || maxLength >= minLength)) {
        (out as { maxLength?: number }).maxLength = maxLength;
      }
      return { ok: true, schema: out };
    }
    case "integer":
    case "number": {
      const out: { type: "integer" | "number"; description: string; minimum?: number; maximum?: number } = {
        type,
        description,
      };
      const minimum = finiteNumber(schema.minimum);
      const maximum = finiteNumber(schema.maximum);
      if (minimum !== undefined) out.minimum = minimum;
      if (maximum !== undefined && (minimum === undefined || maximum >= minimum)) out.maximum = maximum;
      return { ok: true, schema: out as ToolParameterSchema };
    }
    case "boolean":
      return { ok: true, schema: { type: "boolean", description } };
    case "array": {
      const items = schema.items;
      if (Array.isArray(items)) return { ok: false, reason: `property "${path}" uses tuple items, which are not supported` };
      if (items === undefined) return { ok: false, reason: `property "${path}" is an array without an item type` };
      const convertedItems = convertValue(items, `${path}[]`, depth + 1, context, `One ${fallbackDescription.toLowerCase()} item.`);
      if (!convertedItems.ok) return convertedItems;
      const out: Extract<ToolParameterSchema, { type: "array" }> = { type: "array", description, items: convertedItems.schema };
      const minItems = nonNegativeInteger(schema.minItems);
      const maxItems = nonNegativeInteger(schema.maxItems);
      if (minItems !== undefined) (out as { minItems?: number }).minItems = minItems;
      if (maxItems !== undefined && (minItems === undefined || maxItems >= minItems)) {
        (out as { maxItems?: number }).maxItems = maxItems;
      }
      return { ok: true, schema: out };
    }
    case "object":
      return convertObject(schema, path, depth, context, description, false);
  }
}

type SupportedType = "string" | "integer" | "number" | "boolean" | "array" | "object";
const SUPPORTED_TYPES = new Set<string>(["string", "integer", "number", "boolean", "array", "object"]);

function resolveType(schema: Record<string, unknown>): SupportedType | null {
  const raw = schema.type;
  let candidates: unknown[];
  if (raw === undefined) {
    // Untyped, but the shape says what it is.
    if (enumValues(schema) !== undefined) return "string";
    if (isRecord(schema.properties)) return "object";
    return null;
  }
  if (Array.isArray(raw)) candidates = raw.filter((entry) => entry !== "null");
  else candidates = [raw];
  if (candidates.length !== 1) return null;
  const only = candidates[0];
  return typeof only === "string" && SUPPORTED_TYPES.has(only) ? (only as SupportedType) : null;
}

/** A string enum (or string `const`), deduplicated and bounded; undefined when absent or non-string. */
function enumValues(schema: Record<string, unknown>): readonly string[] | undefined {
  let values: unknown[] | undefined;
  if (Array.isArray(schema.enum)) values = schema.enum;
  else if (typeof schema.const === "string") values = [schema.const];
  if (values === undefined) return undefined;
  // `null` in an enum is the nullable marker; drop it.
  const nonNull = values.filter((value) => value !== null);
  if (nonNull.length === 0 || !nonNull.every((value): value is string => typeof value === "string")) return undefined;
  const unique = [...new Set(nonNull)];
  // A huge enum is not worth the model's context; the server still validates the value.
  if (unique.length > MAX_ENUM_VALUES || unique.some((value) => value.length > 200)) return undefined;
  return unique;
}
