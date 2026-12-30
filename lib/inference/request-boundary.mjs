// Narrow view of a web `Request` for the pre-invocation pipeline.
// The pipeline never receives the request object itself: only the method,
// the Content-Type value, the body stream, and a reader for exactly one
// header, GUEST_SOURCE_HEADER. No other header is readable through it.
// `Headers.get` joins repeated header lines with ", ", so a repeated
// CloudFront-Viewer-Address arrives with a comma and is refused downstream.

import { GUEST_SOURCE_HEADER } from "./pipeline.mjs";

/**
 * @param {Request} request
 * @returns {import("./pipeline.mjs").PreInvocationRequest}
 */
export function preInvocationRequestFrom(request) {
  const headers = request.headers;
  return Object.freeze({
    method: request.method,
    contentType: headers.get("content-type"),
    body: request.body,
    readGuestSource: () => headers.get(GUEST_SOURCE_HEADER),
  });
}
