// Narrow, bounded, validating JSON scanner (RFC 8259 + I-JSON subset).
//
// It runs over the complete text BEFORE native JSON.parse and rejects:
// malformed syntax, trailing data, invalid or incomplete escapes, unescaped
// control characters, lone or mismatched UTF-16 surrogates (raw or escaped),
// duplicate object keys at any depth (compared after escape decoding, so
// "a" and "\u0061" collide), excessive size, depth, key count or key length,
// non-finite numbers, unsafe integers and (optionally) non-integer numbers.
//
// Only text that passes is handed to JSON.parse, which then cannot disagree:
// the accepted language is a strict subset of what JSON.parse accepts, and
// JSON.parse defines "__proto__" as an ordinary own property.
//
// No eval, no Function, no JavaScript-source parsing, no logging, no I/O.

import {
  isUnicodeScalarString,
  scalarCount,
  utf8ByteLength,
} from "./primitives.mjs";

export const STRICT_JSON_ERRORS = Object.freeze({
  MALFORMED: "MALFORMED_JSON",
  DUPLICATE_KEY: "DUPLICATE_KEY",
  INVALID_UNICODE: "INVALID_UNICODE",
  TOO_LARGE: "TOO_LARGE",
  LIMIT_EXCEEDED: "LIMIT_EXCEEDED",
  NUMBER_NOT_ALLOWED: "NUMBER_NOT_ALLOWED",
});

class ScanError {
  /** @param {string} category */
  constructor(category) {
    this.category = category;
  }
}

/**
 * @typedef {object} StrictJsonLimits
 * @property {number} maxBytes      maximum raw UTF-8 bytes
 * @property {number} maxDepth      maximum container nesting (top level = 1)
 * @property {number} maxKeys       maximum object keys in the whole document
 * @property {number} maxKeyScalars maximum Unicode scalars in one key
 * @property {boolean} integersOnly reject numbers with a fraction or exponent
 */

/**
 * @param {unknown} input string or Uint8Array of UTF-8 bytes
 * @param {StrictJsonLimits} limits
 * @returns {{ ok: true, value: unknown } | { ok: false, error: string }}
 */
export function parseStrictJson(input, limits) {
  let text;
  if (typeof input === "string") {
    // A UTF-16 code unit is never less than one UTF-8 byte: cheap bound first.
    if (input.length > limits.maxBytes) {
      return fail(STRICT_JSON_ERRORS.TOO_LARGE);
    }
    if (!isUnicodeScalarString(input)) {
      return fail(STRICT_JSON_ERRORS.INVALID_UNICODE);
    }
    if (utf8ByteLength(input) > limits.maxBytes) {
      return fail(STRICT_JSON_ERRORS.TOO_LARGE);
    }
    text = input;
  } else if (input instanceof Uint8Array) {
    if (input.byteLength > limits.maxBytes) {
      return fail(STRICT_JSON_ERRORS.TOO_LARGE);
    }
    try {
      // ignoreBOM keeps a leading U+FEFF, which the scanner then rejects.
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        input,
      );
    } catch {
      return fail(STRICT_JSON_ERRORS.INVALID_UNICODE);
    }
  } else {
    return fail(STRICT_JSON_ERRORS.MALFORMED);
  }

  try {
    scan(text, limits);
  } catch (error) {
    if (error instanceof ScanError) {
      return fail(error.category);
    }
    return fail(STRICT_JSON_ERRORS.MALFORMED);
  }

  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    // Unreachable for scanner-accepted text; fail closed regardless.
    return fail(STRICT_JSON_ERRORS.MALFORMED);
  }
}

/**
 * Scanner only, without the size/encoding front end or JSON.parse. Returns
 * null when a string passes, else the category. Exposed so the scanner's own
 * rules are tested independently of native JSON.parse.
 *
 * @param {string} text
 * @param {StrictJsonLimits} limits
 * @returns {string | null}
 */
export function scanStrictJsonText(text, limits) {
  try {
    scan(text, limits);
    return null;
  } catch (error) {
    return error instanceof ScanError
      ? error.category
      : STRICT_JSON_ERRORS.MALFORMED;
  }
}

/** @param {string} category */
function fail(category) {
  return { ok: false, error: category };
}

/**
 * @param {string} text
 * @param {StrictJsonLimits} limits
 */
function scan(text, limits) {
  const length = text.length;
  let index = 0;
  let keyCount = 0;

  const malformed = () => new ScanError(STRICT_JSON_ERRORS.MALFORMED);

  const skipWhitespace = () => {
    while (index < length) {
      const code = text.charCodeAt(index);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
        index += 1;
      } else {
        return;
      }
    }
  };

  const readHex4 = () => {
    if (index + 4 > length) {
      throw malformed();
    }
    let value = 0;
    for (let offset = 0; offset < 4; offset += 1) {
      const code = text.charCodeAt(index + offset);
      let digit;
      if (code >= 0x30 && code <= 0x39) digit = code - 0x30;
      else if (code >= 0x41 && code <= 0x46) digit = code - 0x37;
      else if (code >= 0x61 && code <= 0x66) digit = code - 0x57;
      else throw malformed();
      value = value * 16 + digit;
    }
    index += 4;
    return value;
  };

  // Returns the decoded string. index points at the opening quote.
  const readString = () => {
    index += 1;
    let decoded = "";
    let segmentStart = index;
    while (true) {
      if (index >= length) {
        throw malformed();
      }
      const code = text.charCodeAt(index);
      if (code === 0x22) {
        decoded += text.slice(segmentStart, index);
        index += 1;
        return decoded;
      }
      if (code < 0x20) {
        throw malformed();
      }
      if (code !== 0x5c) {
        // Raw surrogate pairs are already known to be well formed.
        index += 1;
        continue;
      }
      decoded += text.slice(segmentStart, index);
      index += 1;
      if (index >= length) {
        throw malformed();
      }
      const escape = text.charCodeAt(index);
      index += 1;
      switch (escape) {
        case 0x22:
          decoded += '"';
          break;
        case 0x5c:
          decoded += "\\";
          break;
        case 0x2f:
          decoded += "/";
          break;
        case 0x62:
          decoded += "\b";
          break;
        case 0x66:
          decoded += "\f";
          break;
        case 0x6e:
          decoded += "\n";
          break;
        case 0x72:
          decoded += "\r";
          break;
        case 0x74:
          decoded += "\t";
          break;
        case 0x75: {
          const unit = readHex4();
          if (unit >= 0xdc00 && unit <= 0xdfff) {
            throw new ScanError(STRICT_JSON_ERRORS.INVALID_UNICODE);
          }
          if (unit >= 0xd800 && unit <= 0xdbff) {
            if (
              text.charCodeAt(index) !== 0x5c ||
              text.charCodeAt(index + 1) !== 0x75
            ) {
              throw new ScanError(STRICT_JSON_ERRORS.INVALID_UNICODE);
            }
            index += 2;
            const low = readHex4();
            if (!(low >= 0xdc00 && low <= 0xdfff)) {
              throw new ScanError(STRICT_JSON_ERRORS.INVALID_UNICODE);
            }
            decoded += String.fromCharCode(unit, low);
          } else {
            decoded += String.fromCharCode(unit);
          }
          break;
        }
        default:
          throw malformed();
      }
      segmentStart = index;
    }
  };

  const isDigit = (code) => code >= 0x30 && code <= 0x39;

  const readNumber = () => {
    const start = index;
    let integral = true;
    if (text.charCodeAt(index) === 0x2d) {
      index += 1;
    }
    if (text.charCodeAt(index) === 0x30) {
      index += 1;
    } else if (isDigit(text.charCodeAt(index))) {
      while (isDigit(text.charCodeAt(index))) index += 1;
    } else {
      throw malformed();
    }
    if (text.charCodeAt(index) === 0x2e) {
      integral = false;
      index += 1;
      if (!isDigit(text.charCodeAt(index))) throw malformed();
      while (isDigit(text.charCodeAt(index))) index += 1;
    }
    const exponent = text.charCodeAt(index);
    if (exponent === 0x65 || exponent === 0x45) {
      integral = false;
      index += 1;
      const sign = text.charCodeAt(index);
      if (sign === 0x2b || sign === 0x2d) index += 1;
      if (!isDigit(text.charCodeAt(index))) throw malformed();
      while (isDigit(text.charCodeAt(index))) index += 1;
    }
    if (!integral && limits.integersOnly) {
      throw new ScanError(STRICT_JSON_ERRORS.NUMBER_NOT_ALLOWED);
    }
    const lexeme = text.slice(start, index);
    // Short-circuit: a lexeme this long cannot be a JSON-safe number we want.
    if (lexeme.length > 400) {
      throw new ScanError(STRICT_JSON_ERRORS.NUMBER_NOT_ALLOWED);
    }
    const value = Number(lexeme);
    if (!Number.isFinite(value)) {
      throw new ScanError(STRICT_JSON_ERRORS.NUMBER_NOT_ALLOWED);
    }
    if (integral && !Number.isSafeInteger(value)) {
      throw new ScanError(STRICT_JSON_ERRORS.NUMBER_NOT_ALLOWED);
    }
  };

  const readLiteral = (word) => {
    if (text.startsWith(word, index)) {
      index += word.length;
    } else {
      throw malformed();
    }
  };

  const readValue = (depth) => {
    skipWhitespace();
    if (index >= length) {
      throw malformed();
    }
    const code = text.charCodeAt(index);
    if (code === 0x7b) {
      readObject(depth + 1);
    } else if (code === 0x5b) {
      readArray(depth + 1);
    } else if (code === 0x22) {
      readString();
    } else if (code === 0x74) {
      readLiteral("true");
    } else if (code === 0x66) {
      readLiteral("false");
    } else if (code === 0x6e) {
      readLiteral("null");
    } else if (code === 0x2d || isDigit(code)) {
      readNumber();
    } else {
      throw malformed();
    }
  };

  const readObject = (depth) => {
    if (depth > limits.maxDepth) {
      throw new ScanError(STRICT_JSON_ERRORS.LIMIT_EXCEEDED);
    }
    index += 1;
    skipWhitespace();
    if (text.charCodeAt(index) === 0x7d) {
      index += 1;
      return;
    }
    const seen = new Set();
    while (true) {
      skipWhitespace();
      if (text.charCodeAt(index) !== 0x22) {
        throw malformed();
      }
      const key = readString();
      keyCount += 1;
      if (keyCount > limits.maxKeys) {
        throw new ScanError(STRICT_JSON_ERRORS.LIMIT_EXCEEDED);
      }
      if (scalarCount(key) > limits.maxKeyScalars) {
        throw new ScanError(STRICT_JSON_ERRORS.LIMIT_EXCEEDED);
      }
      if (seen.has(key)) {
        throw new ScanError(STRICT_JSON_ERRORS.DUPLICATE_KEY);
      }
      seen.add(key);
      skipWhitespace();
      if (text.charCodeAt(index) !== 0x3a) {
        throw malformed();
      }
      index += 1;
      readValue(depth);
      skipWhitespace();
      const next = text.charCodeAt(index);
      if (next === 0x2c) {
        index += 1;
      } else if (next === 0x7d) {
        index += 1;
        return;
      } else {
        throw malformed();
      }
    }
  };

  const readArray = (depth) => {
    if (depth > limits.maxDepth) {
      throw new ScanError(STRICT_JSON_ERRORS.LIMIT_EXCEEDED);
    }
    index += 1;
    skipWhitespace();
    if (text.charCodeAt(index) === 0x5d) {
      index += 1;
      return;
    }
    while (true) {
      readValue(depth);
      skipWhitespace();
      const next = text.charCodeAt(index);
      if (next === 0x2c) {
        index += 1;
      } else if (next === 0x5d) {
        index += 1;
        return;
      } else {
        throw malformed();
      }
    }
  };

  readValue(0);
  skipWhitespace();
  if (index !== length) {
    throw malformed();
  }
}
