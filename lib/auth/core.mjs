// Pure authentication helpers. Email verification is link-based (the official
// Amplify flow): the user opens the emailed link, which verifies the address
// without signing in, and then signs in with email and password.
// No I/O, no logging, no framework imports.
// Request-controlled input is reduced to an email address and a password.
// Nothing here reads, decodes or trusts token claims.

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
const MAX_EMAIL_LENGTH = 254;

/**
 * Fixed notices. A redirect carries only one of these keys in the query
 * string, never an error detail, an address or a token.
 */
export const NOTICES = Object.freeze({
  "check-email":
    "If this address can be used, a verification email has been sent. Open the link in it to verify the address, then sign in here.",
  "invalid-input": `Enter a valid email address and a password of ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters.`,
  "signin-failed":
    "The email or password is incorrect, or the address is not verified yet.",
  "rate-limited": "Too many attempts. Wait a few minutes and try again.",
  unavailable: "Sign-in is unavailable right now. Try again later.",
  "signed-out": "You have been signed out.",
  "session-expired": "Your session has ended. Sign in again.",
});

/** @param {unknown} key */
export function noticeFor(key) {
  if (typeof key !== "string" || !Object.hasOwn(NOTICES, key)) {
    return null;
  }
  return { key, message: NOTICES[/** @type {keyof typeof NOTICES} */ (key)] };
}

/** @param {unknown} value */
function normalizeEmail(value) {
  if (typeof value !== "string") {
    return null;
  }
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > MAX_EMAIL_LENGTH) {
    return null;
  }
  if (/[\u0000-\u001f\u007f\s]/.test(email)) {
    return null;
  }
  const parts = email.split("@");
  if (parts.length !== 2) {
    return null;
  }
  const [local, domain] = parts;
  if (
    local.length < 1 ||
    local.length > 64 ||
    !domain.includes(".") ||
    domain.startsWith(".") ||
    domain.endsWith(".") ||
    domain.includes("..")
  ) {
    return null;
  }
  return email;
}

/**
 * Reads only `email` and `password`. Any other field (`owner_id`, `user_id`,
 * `role`, ...) is never read, so it cannot affect identity.
 *
 * @param {{ get(name: string): unknown }} form
 * @param {"signup" | "signin"} mode
 */
export function parseCredentials(form, mode) {
  const email = normalizeEmail(form.get("email"));
  const password = form.get("password");
  const invalid = {
    ok: false,
    notice: mode === "signin" ? "signin-failed" : "invalid-input",
    email: "",
    password: "",
  };

  if (!email || typeof password !== "string") {
    return invalid;
  }

  const minimum = mode === "signup" ? MIN_PASSWORD_LENGTH : 1;
  if (password.length < minimum || password.length > MAX_PASSWORD_LENGTH) {
    return invalid;
  }

  return { ok: true, notice: null, email, password };
}

/** @param {string} email */
export function displayNameFor(email) {
  const local = email.split("@")[0].replace(/[^\x20-\x7e]/g, "");
  return (local.trim() || "user").slice(0, 64);
}

/**
 * @param {number} status
 * @param {unknown} code
 */
function isUnavailable(status, code) {
  return (
    status === 0 ||
    status >= 500 ||
    code === "DATABASE_UNAVAILABLE" ||
    code === "DATABASE_CONNECTION_LIMIT"
  );
}

/**
 * Maps a backend failure to a fixed, non-enumerating notice key.
 *
 * @param {"signup" | "signin"} mode
 * @param {{ status: number; code?: unknown }} failure
 */
export function noticeForFailure(mode, failure) {
  const { status, code } = failure;
  if (status === 429 || code === "over_request_rate_limit") {
    return "rate-limited";
  }
  if (isUnavailable(status, code)) {
    return "unavailable";
  }
  if (mode === "signin") {
    // Wrong password, unknown address and unverified address look the same.
    return "signin-failed";
  }
  if (status >= 200 && status < 300) {
    return "check-email";
  }
  if (code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") {
    return "check-email";
  }
  if (
    code === "PASSWORD_TOO_SHORT" ||
    code === "PASSWORD_TOO_LONG" ||
    code === "VALIDATION_ERROR" ||
    code === "INVALID_EMAIL"
  ) {
    return "invalid-input";
  }
  // Configuration problems (for example INVALID_ORIGIN) are not user errors.
  return "unavailable";
}

/**
 * Documented session-cookie names (Amplify "Server-side rendering"):
 * - `amplifygen3.session_token` on the local backend (plain HTTP);
 * - `__Host-amplifygen3.session_token` on a deployed backend;
 * - `__Secure-amplifygen3.session_token` on a deployed backend only with
 *   `advanced.crossSubDomainCookies`;
 * - the browser client's jar cookie `__Host-<storageKey>.session`, or the
 *   unprefixed form on plain `http:`, split into `.0`, `.1`, ... when large.
 * Nothing else is a session cookie. A suffix or substring match is never enough.
 */
const TOKEN_COOKIE_FAMILIES = Object.freeze({
  "token-local": "amplifygen3.session_token",
  "token-host": "__Host-amplifygen3.session_token",
  "token-secure": "__Secure-amplifygen3.session_token",
});
const MAX_CHUNKS = 10;
const MAX_COOKIE_VALUE_LENGTH = 4096;

/**
 * @typedef {{ storageKey: string | null; crossSubdomainCookies: boolean }} CookiePolicy
 */

/** @type {CookiePolicy} */
export const DEFAULT_COOKIE_POLICY = Object.freeze({
  storageKey: null,
  crossSubdomainCookies: false,
});

/**
 * The SDK's jar cookie base name: `<storageKey>:session` with ":" as ".",
 * and any character outside the cookie-name alphabet as "_".
 *
 * @param {string} storageKey
 */
function jarBaseName(storageKey) {
  return `${storageKey}:session`
    .replace(/:/g, ".")
    .replace(/[^A-Za-z0-9!#$%&'*+\-.^_`|~]/g, "_");
}

/**
 * @param {unknown} name
 * @param {CookiePolicy} policy
 * @param {boolean} forRemoval removal and forwarding recognize every documented
 *   name; accepting a new cookie honours the policy.
 * @returns {{ family: string; index: number | null } | null}
 */
function classifyCookieName(name, policy, forRemoval) {
  if (typeof name !== "string") {
    return null;
  }

  for (const [family, exact] of Object.entries(TOKEN_COOKIE_FAMILIES)) {
    if (name !== exact) {
      continue;
    }
    if (
      family === "token-secure" &&
      !forRemoval &&
      !policy.crossSubdomainCookies
    ) {
      return null;
    }
    return { family, index: null };
  }

  if (policy.storageKey) {
    const base = jarBaseName(policy.storageKey);
    for (const [family, prefix] of [
      ["jar-host", "__Host-"],
      ["jar-plain", ""],
    ]) {
      const full = `${prefix}${base}`;
      if (name === full) {
        return { family, index: null };
      }
      if (name.startsWith(`${full}.`)) {
        const suffix = name.slice(full.length + 1);
        if (/^(0|[1-9][0-9]?)$/.test(suffix) && Number(suffix) < MAX_CHUNKS) {
          return { family, index: Number(suffix) };
        }
      }
    }
  }
  return null;
}

/**
 * @param {unknown} name
 * @param {CookiePolicy} [policy]
 */
export function isSessionCookieName(name, policy = DEFAULT_COOKIE_POLICY) {
  return classifyCookieName(name, policy, true) !== null;
}

/**
 * Picks the active session cookies from `Set-Cookie` lines.
 *
 * Returns every accepted cookie with its exact name, or an empty array when
 * nothing usable is present or the response is ambiguous. It fails closed on:
 * malformed percent-encoding, a malformed or negative `Max-Age`, duplicate
 * names, more than one cookie family, a chunk set without chunk 0 or with a
 * gap, and an unchunked cookie mixed with chunks. Empty cookies (which clear
 * stale variants) and `Max-Age=0` cookies are skipped. Unrecognized names are
 * ignored, never copied.
 *
 * @param {string[]} setCookieLines
 * @param {CookiePolicy} [policy]
 */
export function selectSessionCookies(
  setCookieLines,
  policy = DEFAULT_COOKIE_POLICY,
) {
  /** @type {{ name: string; family: string; index: number | null; value: string; maxAge: number | undefined }[]} */
  const active = [];

  for (const line of setCookieLines) {
    const [pair, ...attributes] = line.split(";");
    const separator = pair.indexOf("=");
    if (separator < 0) {
      continue;
    }
    const name = pair.slice(0, separator).trim();
    const rawValue = pair.slice(separator + 1).trim();
    const kind = classifyCookieName(name, policy, false);
    if (!kind || !rawValue) {
      continue;
    }
    if (rawValue.length > MAX_COOKIE_VALUE_LENGTH) {
      return [];
    }

    let value;
    try {
      value = decodeURIComponent(rawValue);
    } catch {
      return [];
    }

    let maxAge;
    const maxAgeAttribute = attributes
      .map((attribute) => attribute.trim())
      .find((attribute) => attribute.toLowerCase().startsWith("max-age="));
    if (maxAgeAttribute !== undefined) {
      const text = maxAgeAttribute.slice("max-age=".length).trim();
      if (!/^-?[0-9]+$/.test(text)) {
        return [];
      }
      const parsed = Number(text);
      if (parsed < 0) {
        return [];
      }
      if (parsed === 0) {
        continue;
      }
      maxAge = parsed;
    }

    if (active.some((entry) => entry.name === name)) {
      return [];
    }
    active.push({
      name,
      family: kind.family,
      index: kind.index,
      value,
      maxAge,
    });
  }

  if (active.length === 0) {
    return [];
  }
  if (new Set(active.map((entry) => entry.family)).size !== 1) {
    return [];
  }

  if (active[0].family.startsWith("token-")) {
    if (active.length !== 1) {
      return [];
    }
  } else {
    const unchunked = active.filter((entry) => entry.index === null);
    if (unchunked.length > 0) {
      if (active.length !== 1) {
        return [];
      }
    } else {
      active.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      if (active.some((entry, position) => entry.index !== position)) {
        return [];
      }
    }
  }

  return active.map((entry) => ({
    name: entry.name,
    value: entry.value,
    options: {
      httpOnly: true,
      secure: entry.name.startsWith("__"),
      sameSite: /** @type {"lax"} */ ("lax"),
      path: "/",
      maxAge: entry.maxAge,
    },
  }));
}

/**
 * The cookie writes a sign-in performs: every accepted cookie is set, and any
 * other documented session cookie already present (an old family or stale
 * chunks) is removed. Unrelated cookies are never touched.
 *
 * @template {{ name: string }} T
 * @param {{ name: string }[]} existing cookies in the request
 * @param {T[]} accepted result of {@link selectSessionCookies}
 * @param {CookiePolicy} policy
 */
export function planSignInCookieWrites(existing, accepted, policy) {
  const keep = new Set(accepted.map((cookie) => cookie.name));
  return {
    remove: existing
      .map((cookie) => cookie.name)
      .filter((name) => isSessionCookieName(name, policy) && !keep.has(name)),
    set: accepted,
  };
}

/**
 * The cookies a sign-out removes: every documented session cookie, including
 * every chunk, and nothing else.
 *
 * @param {{ name: string }[]} existing
 * @param {CookiePolicy} policy
 */
export function planSignOutCookieRemoval(existing, policy) {
  return existing
    .map((cookie) => cookie.name)
    .filter((name) => isSessionCookieName(name, policy));
}

/**
 * How to delete one documented session cookie so that a browser accepts the
 * deletion. A deletion is a Set-Cookie, and a user agent rejects a `__Host-`
 * or `__Secure-` Set-Cookie that lacks `Secure` (RFC 6265bis 4.1.3), so the
 * cookie would stay. The descriptor therefore carries `Path=/` and sets
 * `secure` exactly for a prefixed name. It never carries a domain, a value or
 * an expiry. Any name the removal rules do not accept yields null.
 *
 * @param {unknown} name
 * @param {CookiePolicy} [policy]
 * @returns {Readonly<{ name: string, path: "/", secure: boolean }> | null}
 */
export function sessionCookieDeletion(name, policy = DEFAULT_COOKIE_POLICY) {
  if (!isSessionCookieName(name, policy)) {
    return null;
  }
  const text = /** @type {string} */ (name);
  return Object.freeze({
    name: text,
    path: /** @type {"/"} */ ("/"),
    secure: text.startsWith("__Host-") || text.startsWith("__Secure-"),
  });
}

/**
 * The only place an authenticated identity is derived. It accepts the result
 * of the backend's server-authoritative lookup (`getUser`) and nothing else.
 * It fails closed: an error, a missing user, a missing id or an address that
 * is not explicitly verified yields `null`.
 *
 * @param {{ data?: { user?: { id?: unknown; email?: unknown; emailVerified?: unknown } | null } | null; error?: unknown } | null | undefined} lookup
 */
export function resolveAuthenticatedUser(lookup) {
  if (!lookup || lookup.error) {
    return null;
  }
  const user = lookup.data?.user;
  if (!user || typeof user.id !== "string" || user.id.length === 0) {
    return null;
  }
  if (user.emailVerified !== true) {
    return null;
  }
  return {
    userId: user.id,
    email: typeof user.email === "string" ? user.email : null,
  };
}

/**
 * What a page may show. The internal user id and any token are never included.
 *
 * @param {{ userId: string; email: string | null } | null} identity
 */
export function toPublicSessionView(identity) {
  return identity
    ? { authenticated: true, email: identity.email }
    : { authenticated: false, email: null };
}
