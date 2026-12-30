// Pure authentication helpers. No I/O, no logging, no framework imports.
// Request-controlled input is reduced to an email address and a password.
// Nothing here reads, decodes or trusts token claims.

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
const MAX_EMAIL_LENGTH = 254;
const SESSION_COOKIE_SUFFIX = "amplifygen3.session_token";

/**
 * Fixed notices. A redirect carries only one of these keys in the query
 * string, never an error detail, an address or a token.
 */
export const NOTICES = Object.freeze({
  "check-email":
    "If this address can be used, a verification email has been sent. Open the link in it, then sign in.",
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

/** @param {unknown} name */
export function isSessionCookieName(name) {
  return typeof name === "string" && name.endsWith(SESSION_COOKIE_SUFFIX);
}

/**
 * Picks the backend's session cookie from `Set-Cookie` lines. A deployed
 * backend first sends empty cookies that clear stale variants; those are
 * skipped. The value is percent-decoded because the framework encodes it again.
 *
 * @param {string[]} setCookieLines
 */
export function selectSessionCookie(setCookieLines) {
  for (const line of setCookieLines) {
    const [pair, ...attributes] = line.split(";");
    const separator = pair.indexOf("=");
    if (separator < 0) {
      continue;
    }
    const name = pair.slice(0, separator).trim();
    const rawValue = pair.slice(separator + 1).trim();
    if (!isSessionCookieName(name) || !rawValue) {
      continue;
    }

    let value;
    try {
      value = decodeURIComponent(rawValue);
    } catch {
      return null;
    }

    const maxAgeAttribute = attributes
      .map((attribute) => attribute.trim())
      .find((attribute) => attribute.toLowerCase().startsWith("max-age="));
    const maxAge = Number(maxAgeAttribute?.split("=")[1]);

    return {
      name,
      value,
      options: {
        httpOnly: true,
        secure: name.startsWith("__"),
        sameSite: /** @type {"lax"} */ ("lax"),
        path: "/",
        maxAge: Number.isFinite(maxAge) && maxAge > 0 ? maxAge : undefined,
      },
    };
  }
  return null;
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
