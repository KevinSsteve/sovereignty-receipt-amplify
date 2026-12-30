// Application request ID (Task 7.3). Server-only.
//
// One cryptographically random lowercase UUID v4 per future request,
// generated server-side with no input. It is not an AWS request ID and not
// a user identifier, so it is safe to return in error responses and to log.
// A generator failure or a malformed value returns null: the caller fails
// closed.

import { randomUUID } from "node:crypto";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** @param {unknown} value */
export function isApplicationRequestId(value) {
  return typeof value === "string" && UUID_V4.test(value);
}

/**
 * @param {() => unknown} [generate] test seam; defaults to crypto.randomUUID
 * @returns {string | null}
 */
export function createApplicationRequestId(generate = randomUUID) {
  try {
    const value = generate();
    return isApplicationRequestId(value) ? /** @type {string} */ (value) : null;
  } catch {
    return null;
  }
}
