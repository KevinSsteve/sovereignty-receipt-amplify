// TEMPORARY (branch test/at4-gpt-oss-runtime-policy only, DO NOT MERGE):
// the AT-4 harness files are exempt from the permanent application guards,
// which they deliberately break (Bedrock, KMS, database, DIGEST, console and
// non-approved targets). tests/at4-runtime-policy-guards.test.mjs holds them
// to their own, narrower rules instead. The exemption disappears with the
// branch, which is never merged.

export const AT4_HARNESS_FILES = Object.freeze([
  "app/api/diagnostics/at4-runtime-policy/route.ts",
  "lib/diagnostics/at4-runtime-policy/aws-clients.mjs",
  "lib/diagnostics/at4-runtime-policy/gate.mjs",
  "lib/diagnostics/at4-runtime-policy/handler.mjs",
  "lib/diagnostics/at4-runtime-policy/matrix.mjs",
]);

export const AT4_ROUTE = AT4_HARNESS_FILES[0];

/** @param {string} path */
export const notAt4Harness = (path) => !AT4_HARNESS_FILES.includes(path);
