// The single provider request ID contract (Tasks 7.3 and 8.2). Pure.
//
// 8–128 ASCII characters. The first is alphanumeric; the rest are ASCII
// alphanumerics or one of `.`, `_`, `:`, `-`. No space, quote, backslash,
// slash, control character or non-ASCII. Total: never throws.
//
// The Bedrock adapter accepts a response only with such an ID, and the
// receipt layer accepts exactly the same set; it never widens it.

const PROVIDER_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

/** @param {unknown} value */
export function isProviderRequestId(value) {
  return typeof value === "string" && PROVIDER_REQUEST_ID.test(value);
}
