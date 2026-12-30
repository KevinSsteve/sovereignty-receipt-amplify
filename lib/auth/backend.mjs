// Calls to the Amplify Gen 3 backend's documented /auth HTTP endpoints
// (POST /auth/sign-up/email, /auth/sign-in/email, /auth/sign-out).
// `fetch` is injectable for tests. Nothing here logs, and no value from a
// request or response is ever written anywhere except the returned result.

import {
  displayNameFor,
  isSessionCookieName,
  noticeForFailure,
  selectSessionCookies,
} from "./core.mjs";

const REQUEST_TIMEOUT_MS = 10_000;

/**
 * @typedef {{ url: string; origin: string; publishableKey: string; cookiePolicy: { storageKey: string | null; crossSubdomainCookies: boolean } }} BackendConfig
 */

/**
 * @param {Record<string, string | undefined>} env
 * @param {(hostname: string) => string} [storageKeyFor] the SDK's
 *   `defaultStorageKey`, so the jar-cookie name matches the SDK's
 * @returns {BackendConfig | null}
 */
export function backendConfigFromEnv(env, storageKeyFor) {
  const rawUrl = env.AMPLIFY_BACKEND_URL;
  const publishableKey = env.AMPLIFY_BACKEND_PUBLISHABLE_KEY;
  if (!rawUrl || !publishableKey) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(
    parsed.hostname,
  );
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && loopback)
  ) {
    return null;
  }

  return {
    url: parsed.origin + parsed.pathname.replace(/\/+$/, ""),
    origin: parsed.origin,
    publishableKey,
    cookiePolicy: {
      storageKey: storageKeyFor ? storageKeyFor(parsed.hostname) : null,
      // amplify.jsonc does not set advanced.crossSubDomainCookies.
      crossSubdomainCookies: false,
    },
  };
}

/**
 * @param {BackendConfig} config
 * @param {string} path
 * @param {unknown} body
 * @param {typeof fetch} fetchImpl
 * @param {Record<string, string>} [extraHeaders]
 */
async function post(config, path, body, fetchImpl, extraHeaders = {}) {
  try {
    const answer = await fetchImpl(`${config.url}/auth${path}`, {
      method: "POST",
      headers: {
        apikey: config.publishableKey,
        "content-type": "application/json",
        origin: config.origin,
        ...extraHeaders,
      },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const parsed = await answer.json().catch(() => ({}));
    const code =
      parsed && typeof parsed === "object" && "code" in parsed
        ? parsed.code
        : undefined;
    return { status: answer.status, code, headers: answer.headers };
  } catch {
    return { status: 0, code: undefined, headers: new Headers() };
  }
}

/**
 * A sign-up for a registered address answers like a new one, and every
 * outcome that is not a service problem returns the same notice.
 *
 * @param {BackendConfig} config
 * @param {{ email: string; password: string }} credentials
 * @param {typeof fetch} [fetchImpl]
 */
export async function signUpOnBackend(config, credentials, fetchImpl = fetch) {
  const answer = await post(
    config,
    "/sign-up/email",
    {
      email: credentials.email,
      password: credentials.password,
      name: displayNameFor(credentials.email),
    },
    fetchImpl,
  );
  return { notice: noticeForFailure("signup", answer) };
}

/**
 * @param {BackendConfig} config
 * @param {{ email: string; password: string }} credentials
 * @param {typeof fetch} [fetchImpl]
 */
export async function signInOnBackend(config, credentials, fetchImpl = fetch) {
  const answer = await post(
    config,
    "/sign-in/email",
    { email: credentials.email, password: credentials.password },
    fetchImpl,
  );

  if (answer.status >= 200 && answer.status < 300) {
    const cookies = selectSessionCookies(
      answer.headers.getSetCookie(),
      config.cookiePolicy,
    );
    if (cookies.length > 0) {
      return { notice: null, cookies };
    }
    // A success with no usable or an ambiguous session cookie set is never
    // an accepted session.
    return { notice: "unavailable", cookies: [] };
  }

  return { notice: noticeForFailure("signin", answer), cookies: [] };
}

/**
 * Best effort: the caller always deletes its own cookie afterwards.
 *
 * @param {BackendConfig} config
 * @param {{ name: string; value: string }[]} sessionCookies decoded cookie values
 * @param {typeof fetch} [fetchImpl]
 */
export async function signOutOnBackend(
  config,
  sessionCookies,
  fetchImpl = fetch,
) {
  const cookie = sessionCookies
    .filter(
      (entry) =>
        isSessionCookieName(entry.name, config.cookiePolicy) && entry.value,
    )
    .map((entry) => `${entry.name}=${encodeURIComponent(entry.value)}`)
    .join("; ");
  if (!cookie) {
    return;
  }
  await post(config, "/sign-out", {}, fetchImpl, { cookie });
}
