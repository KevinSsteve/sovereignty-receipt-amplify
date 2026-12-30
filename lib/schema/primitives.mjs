// Pure validation primitives for the strict v1 schemas.
// No I/O, no logging, no environment access, no framework imports.
// Every function is total: it returns a boolean or null and never throws.

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const BASE64URL_VALUES = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let index = 0; index < BASE64URL_ALPHABET.length; index += 1) {
    table[BASE64URL_ALPHABET.charCodeAt(index)] = index;
  }
  return table;
})();

/**
 * True when the string contains only Unicode scalar values (no lone
 * UTF-16 surrogate code units).
 *
 * @param {unknown} value
 */
export function isUnicodeScalarString(value) {
  if (typeof value !== "string") {
    return false;
  }
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return false;
      }
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * Number of Unicode scalar values. The caller must check scalar validity first.
 *
 * @param {string} value
 */
export function scalarCount(value) {
  let count = 0;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      index += 1;
    }
    count += 1;
  }
  return count;
}

/**
 * Exact UTF-8 byte length of a scalar-valid string, without allocating.
 *
 * @param {string} value
 */
export function utf8ByteLength(value) {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit < 0x80) {
      bytes += 1;
    } else if (unit < 0x800) {
      bytes += 2;
    } else if (unit >= 0xd800 && unit <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * A scalar-valid string whose UTF-8 encoding is between min and max bytes.
 *
 * @param {unknown} value
 * @param {number} minBytes
 * @param {number} maxBytes
 */
export function isBoundedUtf8String(value, minBytes, maxBytes) {
  if (!isUnicodeScalarString(value)) {
    return false;
  }
  const string = /** @type {string} */ (value);
  // Every UTF-16 code unit is at least one UTF-8 byte and at most three.
  if (string.length > maxBytes) {
    return false;
  }
  const bytes = utf8ByteLength(string);
  return bytes >= minBytes && bytes <= maxBytes;
}

/**
 * Printable ASCII (U+0020..U+007E) of bounded length.
 *
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 */
export function isPrintableAscii(value, min, max) {
  return (
    typeof value === "string" &&
    value.length >= min &&
    value.length <= max &&
    /^[\x20-\x7e]*$/.test(value)
  );
}

/**
 * A JavaScript safe integer that is not negative zero.
 *
 * @param {unknown} value
 */
export function isSafeInteger(value) {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    !Object.is(value, -0)
  );
}

/** @param {unknown} value */
export function isNonNegativeSafeInteger(value) {
  return isSafeInteger(value) && /** @type {number} */ (value) >= 0;
}

/** @param {unknown} value */
export function isPositiveSafeInteger(value) {
  return isSafeInteger(value) && /** @type {number} */ (value) >= 1;
}

/**
 * Canonical lowercase RFC 4122 version-4 UUID.
 *
 * @param {unknown} value
 */
export function isUuidV4(value) {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value,
    )
  );
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * RFC 3339 UTC timestamp with exactly millisecond precision and a trailing
 * "Z", for example 2030-01-31T23:59:59.999Z. Calendar-invalid dates and leap
 * seconds (:60) are rejected. Years 0001-9999.
 *
 * @param {unknown} value
 */
export function isRfc3339UtcMillis(value) {
  if (typeof value !== "string") {
    return false;
  }
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3})Z$/.exec(value);
  if (!match) {
    return false;
  }
  const [year, month, day, hour, minute, second] = match
    .slice(1, 7)
    .map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const monthDays = [
    31,
    isLeapYear(year) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return (
    day <= monthDays[month - 1] && hour <= 23 && minute <= 59 && second <= 59
  );
}

/**
 * Encode bytes as unpadded base64url.
 *
 * @param {Uint8Array} bytes
 */
export function encodeBase64Url(bytes) {
  let out = "";
  let index = 0;
  for (; index + 2 < bytes.length; index += 3) {
    const n = (bytes[index] << 16) | (bytes[index + 1] << 8) | bytes[index + 2];
    out +=
      BASE64URL_ALPHABET[(n >> 18) & 63] +
      BASE64URL_ALPHABET[(n >> 12) & 63] +
      BASE64URL_ALPHABET[(n >> 6) & 63] +
      BASE64URL_ALPHABET[n & 63];
  }
  const rest = bytes.length - index;
  if (rest === 1) {
    const n = bytes[index] << 16;
    out +=
      BASE64URL_ALPHABET[(n >> 18) & 63] + BASE64URL_ALPHABET[(n >> 12) & 63];
  } else if (rest === 2) {
    const n = (bytes[index] << 16) | (bytes[index + 1] << 8);
    out +=
      BASE64URL_ALPHABET[(n >> 18) & 63] +
      BASE64URL_ALPHABET[(n >> 12) & 63] +
      BASE64URL_ALPHABET[(n >> 6) & 63];
  }
  return out;
}

/**
 * Strict canonical unpadded base64url decoding.
 *
 * Returns the decoded bytes, or null when the value is not a string, is
 * empty, exceeds maxEncodedLength (checked before decoding), uses any
 * character outside A-Z a-z 0-9 - _ (so no "=", whitespace, "+" or "/"),
 * has an impossible length, is not canonical (re-encoding differs, for
 * example non-zero trailing bits), or decodes outside [minBytes, maxBytes].
 *
 * @param {unknown} value
 * @param {{ maxEncodedLength: number, minBytes: number, maxBytes: number }} bounds
 * @returns {Uint8Array | null}
 */
export function decodeStrictBase64Url(value, bounds) {
  if (typeof value !== "string" || value.length === 0) {
    return null;
  }
  if (value.length > bounds.maxEncodedLength || value.length % 4 === 1) {
    return null;
  }
  const bytes = new Uint8Array(Math.floor((value.length * 3) / 4));
  let accumulator = 0;
  let bits = 0;
  let position = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const digit = code < 128 ? BASE64URL_VALUES[code] : -1;
    if (digit < 0) {
      return null;
    }
    accumulator = ((accumulator << 6) | digit) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[position] = (accumulator >> bits) & 0xff;
      position += 1;
    }
  }
  if (position < bounds.minBytes || position > bounds.maxBytes) {
    return null;
  }
  if (encodeBase64Url(bytes) !== value) {
    return null;
  }
  return bytes;
}

/**
 * Strict base64url of exactly 32 bytes (43 characters): SHA-256 values,
 * salts and key fingerprints.
 *
 * @param {unknown} value
 */
export function isBase64Url32(value) {
  return (
    decodeStrictBase64Url(value, {
      maxEncodedLength: 43,
      minBytes: 32,
      maxBytes: 32,
    }) !== null
  );
}

/**
 * Reads an object whose own keys must be exactly `keys`. Accepts only plain
 * objects (prototype Object.prototype or null) with string keys and data
 * properties; arrays, symbol keys and accessors are refused without being
 * invoked. Returns a fresh null-prototype record of the values, or null.
 *
 * @param {unknown} value
 * @param {readonly string[]} keys
 * @returns {Record<string, unknown> | null}
 */
export function readExactObject(value, keys) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return null;
  }
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== keys.length) {
    return null;
  }
  const record = Object.create(null);
  for (const key of ownKeys) {
    if (typeof key !== "string" || !keys.includes(key)) {
      return null;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) {
      return null;
    }
    record[key] = descriptor.value;
  }
  return record;
}

/**
 * Own string keys of a plain object, or null for anything else. Accessors
 * are not invoked.
 *
 * @param {unknown} value
 * @returns {string[] | null}
 */
export function plainObjectKeys(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return null;
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) {
    return null;
  }
  return /** @type {string[]} */ (keys);
}
