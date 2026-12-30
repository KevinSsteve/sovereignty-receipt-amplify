// CloudFront-Viewer-Address parsing for guest admission (Task 7.2).
// Server-only and pure: no I/O, no logging, no environment access.
//
// Accepted forms only (docs/evidence/preview/client-ip-source-decision.md):
//   IPv4 with source port:          198.51.100.10:46532
//   bracketed IPv6 with source port: [2001:db8::1]:46532
// Live IPv6 format has not been observed. Any other form, including
// unbracketed IPv6, fails closed. Parsing is not broadened by guesswork.
//
// The result is the canonical address bytes (4 for IPv4, 16 for IPv6). The
// source port is validated and discarded. IPv4-mapped IPv6 becomes the 4
// IPv4 bytes. The raw value never appears in a result.

import ipaddr from "ipaddr.js";

const MAX_LENGTH = 64;
const IPV4_FORM = /^([0-9]{1,3}(?:\.[0-9]{1,3}){3}):([0-9]{1,5})$/;
const IPV6_FORM = /^\[([0-9A-Fa-f:.]{2,45})\]:([0-9]{1,5})$/;
const PORT = /^[1-9][0-9]{0,4}$/;

const FAILURE = Object.freeze({ ok: false });

/** @param {string} text */
function isValidPort(text) {
  return PORT.test(text) && Number(text) <= 65535;
}

/** @param {number[]} parts eight 16-bit groups */
function isMappedIpv4(parts) {
  return (
    parts[0] === 0 &&
    parts[1] === 0 &&
    parts[2] === 0 &&
    parts[3] === 0 &&
    parts[4] === 0 &&
    parts[5] === 0xffff
  );
}

/**
 * Format-only parse: shape, port and address syntax. It does not decide
 * whether the address is an eligible public viewer address.
 *
 * @param {unknown} value
 * @returns {Readonly<{ ok: true, bytes: Uint8Array } | { ok: false }>}
 */
export function parseViewerAddressFormat(value) {
  if (typeof value !== "string" || value.length > MAX_LENGTH) {
    return FAILURE;
  }

  const v4 = IPV4_FORM.exec(value);
  if (v4) {
    if (!isValidPort(v4[2]) || !ipaddr.IPv4.isValidFourPartDecimal(v4[1])) {
      return FAILURE;
    }
    const bytes = ipaddr.IPv4.parse(v4[1]).toByteArray();
    return Object.freeze({ ok: true, bytes: Uint8Array.from(bytes) });
  }

  const v6 = IPV6_FORM.exec(value);
  if (!v6 || !isValidPort(v6[2])) {
    return FAILURE;
  }
  const text = v6[1];
  // ipaddr.js rewrites IPv4-compatible "::a.b.c.d" to the mapped form, so a
  // dotted quad is accepted only after an exact "::ffff:" prefix.
  if (text.includes(".") && !/^::ffff:[0-9.]+$/i.test(text)) {
    return FAILURE;
  }
  if (!ipaddr.IPv6.isValid(text)) {
    return FAILURE;
  }
  const address = ipaddr.IPv6.parse(text);
  if (address.zoneId !== undefined) {
    return FAILURE;
  }
  if (isMappedIpv4(address.parts)) {
    const bytes = address.toIPv4Address().toByteArray();
    return Object.freeze({ ok: true, bytes: Uint8Array.from(bytes) });
  }
  return Object.freeze({
    ok: true,
    bytes: Uint8Array.from(address.toByteArray()),
  });
}

/**
 * Eligibility: only addresses that ipaddr.js classifies as `unicast`.
 * Private, loopback, link-local, unspecified, multicast, broadcast,
 * carrier-grade NAT, unique-local, reserved (including the RFC 5737 and
 * RFC 3849 documentation ranges), 6to4, Teredo, NAT64 and every other
 * special range are refused.
 *
 * @param {Uint8Array} bytes canonical 4- or 16-byte address
 */
export function isEligibleViewerAddress(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    return false;
  }
  if (bytes.length !== 4 && bytes.length !== 16) {
    return false;
  }
  return ipaddr.fromByteArray(Array.from(bytes)).range() === "unicast";
}

/**
 * Parse a CloudFront-Viewer-Address value into canonical, eligible address
 * bytes. Fixed, content-free failure.
 *
 * @param {unknown} value
 * @returns {Readonly<{ ok: true, bytes: Uint8Array } | { ok: false }>}
 */
export function parseGuestViewerAddress(value) {
  const parsed = parseViewerAddressFormat(value);
  if (!parsed.ok || !isEligibleViewerAddress(parsed.bytes)) {
    return FAILURE;
  }
  return parsed;
}
