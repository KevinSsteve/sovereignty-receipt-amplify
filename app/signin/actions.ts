"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  signInOnBackend,
  signOutOnBackend,
  signUpOnBackend,
} from "../../lib/auth/backend.mjs";
import { isSessionCookieName, parseCredentials } from "../../lib/auth/core.mjs";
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
  if (!result.cookie) {
    toSignIn(result.notice ?? "signin-failed");
  }

  const { name, value, options } = result.cookie;
  (await cookies()).set(name, value, options);
  redirect("/signin");
}

export async function signOut() {
  const config = getBackendConfig();
  const sessionCookies = await getSessionCookies();
  if (config) {
    await signOutOnBackend(config, sessionCookies);
  }

  const jar = await cookies();
  for (const entry of jar.getAll()) {
    if (isSessionCookieName(entry.name)) {
      jar.delete(entry.name);
    }
  }
  toSignIn("signed-out");
}
