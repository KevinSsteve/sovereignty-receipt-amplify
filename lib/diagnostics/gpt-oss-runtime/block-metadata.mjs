// TEMPORARY preview-only Task 7.M M5-E runtime-acceptance diagnostic:
// top-level content-block metadata. DO NOT MERGE. Branch
// test/gpt-oss-m5e-runtime-acceptance must never be merged.
//
// Reads only the *key names* of the top-level content blocks of a raw
// Converse response. No block value is read, copied, stringified, hashed or
// returned: not reasoning text, signatures, redacted bytes, text values or
// the answer. It never validates or rejects the response for the adapter;
// the permanent parseConverseOutput stays authoritative. It only reports
// what it saw, or `null` when the shape is outside the two approved kinds.

/** The only block kinds the diagnostic accepts. */
export const BLOCK_KINDS = Object.freeze(["reasoningContent", "text"]);
/** Same bound as the permanent adapter's MAX_CONTENT_BLOCKS. */
export const MAX_OBSERVED_BLOCKS = 64;

/** @param {unknown} value */
function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Own, enumerable data property, read without invoking any getter.
 *
 * @param {object} target
 * @param {string} name
 */
function ownDataValue(target, name) {
  const descriptor = Object.getOwnPropertyDescriptor(target, name);
  return descriptor && "value" in descriptor && descriptor.enumerable
    ? descriptor.value
    : undefined;
}

/**
 * @param {unknown} response the raw SDK response, left untouched
 * @returns {Readonly<{ total: number, kinds: readonly string[], reasoningContent: number, text: number }> | null}
 */
export function deriveBlockMetadata(response) {
  try {
    if (typeof response !== "object" || response === null) return null;
    const output = ownDataValue(response, "output");
    if (!isPlainObject(output)) return null;
    const message = ownDataValue(/** @type {object} */ (output), "message");
    if (!isPlainObject(message)) return null;
    const content = ownDataValue(/** @type {object} */ (message), "content");
    if (
      !Array.isArray(content) ||
      content.length === 0 ||
      content.length > MAX_OBSERVED_BLOCKS
    ) {
      return null;
    }
    /** @type {string[]} */
    const kinds = [];
    for (let i = 0; i < content.length; i += 1) {
      const block = ownDataValue(content, String(i));
      if (!isPlainObject(block)) return null;
      const keys = Reflect.ownKeys(/** @type {object} */ (block));
      if (keys.length !== 1 || typeof keys[0] !== "string") return null;
      const kind = keys[0];
      if (!BLOCK_KINDS.includes(kind)) return null;
      kinds.push(kind);
    }
    return Object.freeze({
      total: kinds.length,
      kinds: Object.freeze(kinds),
      reasoningContent: kinds.filter((k) => k === "reasoningContent").length,
      text: kinds.filter((k) => k === "text").length,
    });
  } catch {
    // A hostile or revoked object: report nothing.
    return null;
  }
}
