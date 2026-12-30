"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  signInOnBackend,
  signOutOnBackend,
  signUpOnBackend,
} from "../../lib/auth/backend.mjs";
import {
  DEFAULT_COOKIE_POLICY,
  parseCredentials,
  planSignInCookieWrites,
  planSignOutCookieRemoval,
} from "../../lib/auth/core.mjs";
import { getBackendConfig, getSessionCookies } from "../../lib/auth/server";

function toSignIn(notice: string): never {
  redirect(`/signin?notice=${notice}`);
}

export async function signUp(formData: FormData) {
  const credentials = parseCredentials(formData, "signup");
  if (!credentials.ok) {
    toSignIn(credentials.notice ?? "invalid-input");
  }

  const config = getBackendConfig();
  if (!config) {
    toSignIn("unavailable");
  }

  const result = await signUpOnBackend(config, credentials);
  toSignIn(result.notice);
}

export async function signIn(formData: FormData) {
  const credentials = parseCredentials(formData, "signin");
  if (!credentials.ok) {
    toSignIn(credentials.notice ?? "signin-failed");
  }

  const config = getBackendConfig();
  if (!config) {
    toSignIn("unavailable");
  }

  const result = await signInOnBackend(config, credentials);
  if (result.cookies.length === 0) {
    toSignIn(result.notice ?? "signin-failed");
  }

  const jar = await cookies();
  const writes = planSignInCookieWrites(
    await getSessionCookies(),
    result.cookies,
    config.cookiePolicy,
  );
  for (const name of writes.remove) {
    jar.delete(name);
  }
  for (const { name, value, options } of writes.set) {
    jar.set(name, value, options);
  }
  redirect("/signin");
}

export async function signOut() {
  const config = getBackendConfig();
  const sessionCookies = await getSessionCookies();
  if (config) {
    await signOutOnBackend(config, sessionCookies);
  }

  // Delete only the documented session cookies, never unrelated ones.
  const jar = await cookies();
  const policy = config?.cookiePolicy ?? DEFAULT_COOKIE_POLICY;
  for (const name of planSignOutCookieRemoval(sessionCookies, policy)) {
    jar.delete(name);
  }
  toSignIn("signed-out");
}
