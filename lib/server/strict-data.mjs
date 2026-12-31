// Strict reader for small trusted-boundary objects (Task 8.2). Server-only.
//
// readStrictData(target, keys) returns a fresh frozen record with exactly
// `keys`, or null. The target must be a plain object (prototype
// Object.prototype or null; frozen is fine) that is not a Proxy and whose
// own properties are exactly `keys`: string keys only, each an enumerable
// data property. Symbols, extra or missing keys, accessors (never run),
// arrays, class instances, Proxies and any reflection failure return null.
// Values are copied by reference; callers validate them further.

import { types } from "node:util";

/**
 * @param {unknown} target
 * @param {readonly string[]} keys
 * @returns {Readonly<Record<string, unknown>> | null}
 */
export function readStrictData(target, keys) {
  try {
    if (
      typeof target !== "object" ||
      target === null ||
      types.isProxy(target) ||
      Array.isArray(target)
    ) {
      return null;
    }
    const prototype = Object.getPrototypeOf(target);
    if (prototype !== Object.prototype && prototype !== null) {
      return null;
    }
    const own = Reflect.ownKeys(target);
    const expected = [...keys].sort();
    if (
      own.length !== expected.length ||
      own.some((key) => typeof key !== "string") ||
      ![.../** @type {string[]} */ (own)]
        .sort()
        .every((key, index) => key === expected[index])
    ) {
      return null;
    }
    /** @type {Record<string, unknown>} */
    const record = Object.create(null);
    for (const key of expected) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
        return null;
      }
      record[key] = descriptor.value;
    }
    return Object.freeze(record);
  } catch {
    return null;
  }
}
