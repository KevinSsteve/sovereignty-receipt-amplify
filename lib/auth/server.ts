import { defaultStorageKey } from "@aws-amplifygen3/auth-js";
import { createServerAuth } from "@aws-amplifygen3/auth-js/server";
import { cookies } from "next/headers";

import { backendConfigFromEnv } from "./backend.mjs";
import { isSessionCookieName, resolveAuthenticatedUser } from "./core.mjs";

export function getBackendConfig() {
  return backendConfigFromEnv(process.env, defaultStorageKey);
}

/** Documented session cookies in the request, including every chunk. */
export async function getSessionCookies() {
  const policy = getBackendConfig()?.cookiePolicy;
  const jar = await cookies();
  return jar
    .getAll()
    .filter((entry) => isSessionCookieName(entry.name, policy))
    .map((entry) => ({ name: entry.name, value: entry.value }));
}

/**
 * Auth adapter for the pre-invocation pipeline (lib/inference/pipeline.mjs).
 * `hasSessionCookie` only checks for a documented session cookie name; it
 * performs no lookup. `lookupVerifiedUser` is the authoritative lookup below
 * and exposes only the internal user ID, which stays in server memory.
 */
export function createSessionAuthAdapter() {
  return Object.freeze({
    async hasSessionCookie() {
      return (await getSessionCookies()).length > 0;
    },
    async lookupVerifiedUser() {
      const identity = await getAuthenticatedIdentity();
      return identity ? { userId: identity.userId } : null;
    },
  });
}

/**
 * The single server-side identity boundary. The identity comes only from the
 * backend's authoritative session lookup (`getUser`, which calls
 * `GET /auth/get-session`) for the request's session cookie. Decoded token
 * claims, request bodies, headers and query strings are never consulted.
 * Any failure means "not authenticated".
 */
export async function getAuthenticatedIdentity() {
  const config = getBackendConfig();
  if (!config) {
    return null;
  }

  try {
    const auth = createServerAuth({
      baseUrl: `${config.url}/auth`,
      publishableKey: config.publishableKey,
      cookies: await cookies(),
    });
    return resolveAuthenticatedUser(await auth.getUser());
  } catch {
    return null;
  }
}
