// Bounded HTTP request-body reading and the JSON content-type check.
// Server-only. No logging, no environment access, no global state.
// The body is never buffered whole by the platform (`request.text()` and
// `request.json()` are not used): bytes are counted as they arrive and the
// stream is cancelled as soon as the limit is exceeded.

export const MAX_REQUEST_BODY_BYTES = 32 * 1024;

export const BODY_ERRORS = Object.freeze({
  TOO_LARGE: "TOO_LARGE",
  READ_FAILED: "READ_FAILED",
});

/**
 * True only for `application/json`, optionally followed by exactly one
 * `charset=utf-8` parameter (case-insensitive, optionally quoted). Any other
 * media type, parameter or charset is refused.
 *
 * @param {unknown} value the raw `Content-Type` header value, or null
 */
export function isJsonContentType(value) {
  if (typeof value !== "string" || value.length > 128) {
    return false;
  }
  const parts = value.split(";");
  if (parts[0].trim().toLowerCase() !== "application/json") {
    return false;
  }
  if (parts.length === 1) {
    return true;
  }
  if (parts.length !== 2) {
    return false;
  }
  const parameter = parts[1].trim().toLowerCase();
  return parameter === "charset=utf-8" || parameter === 'charset="utf-8"';
}

/** @param {{ cancel(): Promise<void> } | null | undefined} target */
async function cancelQuietly(target) {
  try {
    await target?.cancel();
  } catch {
    // Cancellation is best effort; the caller already fails closed.
  }
}

/**
 * Discard an unread body without reading it.
 *
 * @param {ReadableStream<Uint8Array> | null | undefined} body
 */
export async function discardBody(body) {
  if (body && !body.locked) {
    await cancelQuietly(body);
  }
}

/**
 * Read at most `maxBytes` raw bytes from a byte stream.
 *
 * Counts bytes (never JavaScript characters). The read stops, and the stream
 * is cancelled, at the first chunk that would make the total exceed
 * `maxBytes`, so byte `maxBytes + 1` is never retained. A missing body reads
 * as zero bytes. Non-byte chunks and stream errors fail closed.
 *
 * @param {ReadableStream<Uint8Array> | null | undefined} body
 * @param {number} [maxBytes]
 * @returns {Promise<Readonly<{ ok: true, bytes: Uint8Array } | { ok: false, error: string }>>}
 */
export async function readBoundedBody(body, maxBytes = MAX_REQUEST_BODY_BYTES) {
  if (body === null || body === undefined) {
    return Object.freeze({ ok: true, bytes: new Uint8Array(0) });
  }

  let reader;
  try {
    reader = body.getReader();
  } catch {
    return Object.freeze({ ok: false, error: BODY_ERRORS.READ_FAILED });
  }

  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!(value instanceof Uint8Array)) {
        await cancelQuietly(reader);
        return Object.freeze({ ok: false, error: BODY_ERRORS.READ_FAILED });
      }
      if (total + value.byteLength > maxBytes) {
        await cancelQuietly(reader);
        return Object.freeze({ ok: false, error: BODY_ERRORS.TOO_LARGE });
      }
      total += value.byteLength;
      chunks.push(value);
    }
  } catch {
    await cancelQuietly(reader);
    return Object.freeze({ ok: false, error: BODY_ERRORS.READ_FAILED });
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return Object.freeze({ ok: true, bytes });
}
