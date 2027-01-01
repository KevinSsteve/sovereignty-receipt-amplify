import Link from "next/link";

import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  noticeFor,
  toPublicSessionView,
} from "../../lib/auth/core.mjs";
import {
  getAuthenticatedIdentity,
  getBackendConfig,
  getSessionCookies,
} from "../../lib/auth/server";
import { signIn, signOut, signUp } from "./actions";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function SignInPage({
  searchParams,
}: Readonly<{ searchParams: SearchParams }>) {
  const query = await searchParams;
  const requested = Array.isArray(query.notice)
    ? query.notice[0]
    : query.notice;

  const configured = getBackendConfig() !== null;
  const identity = configured ? await getAuthenticatedIdentity() : null;
  const session = toPublicSessionView(identity);

  // A session cookie that no longer validates means the session ended.
  const expired =
    configured && !session.authenticated
      ? (await getSessionCookies()).length > 0
      : false;
  const notice =
    noticeFor(requested) ?? (expired ? noticeFor("session-expired") : null);

  return (
    <main className="shell">
      <p className="eyebrow">Account</p>
      <h1>Sign in</h1>

      {notice ? (
        <p className="lede" role="status">
          {notice.message}
        </p>
      ) : null}

      {!configured ? (
        <p className="lede">
          Authentication is not configured in this environment. No sign-in
          backend is connected.
        </p>
      ) : session.authenticated ? (
        <>
          <p className="lede">
            Signed in{session.email ? ` as ${session.email}` : ""}.
          </p>
          <form action={signOut}>
            <button type="submit">Sign out</button>
          </form>
        </>
      ) : (
        <>
          {expired ? (
            <section aria-labelledby="ended-heading">
              <h2 id="ended-heading">Your session has ended</h2>
              <p>
                Sign in again below, or sign out to clear the ended session and
                continue as a guest.
              </p>
              <form action={signOut}>
                <button type="submit">Sign out</button>
              </form>
            </section>
          ) : null}
          <section aria-labelledby="signin-heading">
            <h2 id="signin-heading">Sign in</h2>
            <form action={signIn}>
              <p>
                <label>
                  Email
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    maxLength={254}
                  />
                </label>
              </p>
              <p>
                <label>
                  Password
                  <input
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    maxLength={MAX_PASSWORD_LENGTH}
                  />
                </label>
              </p>
              <button type="submit">Sign in</button>
            </form>
          </section>

          <section aria-labelledby="signup-heading">
            <h2 id="signup-heading">Create an account</h2>
            <p>
              Your email address must be verified before you can sign in. Open
              the link in the verification email. Opening it verifies the
              address but does not sign you in, so return here afterwards and
              sign in with your email and password.
            </p>
            <form action={signUp}>
              <p>
                <label>
                  Email
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    maxLength={254}
                  />
                </label>
              </p>
              <p>
                <label>
                  Password ({MIN_PASSWORD_LENGTH} to {MAX_PASSWORD_LENGTH}{" "}
                  characters)
                  <input
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={MIN_PASSWORD_LENGTH}
                    maxLength={MAX_PASSWORD_LENGTH}
                  />
                </label>
              </p>
              <button type="submit">Create account</button>
            </form>
          </section>
        </>
      )}

      <p>
        <Link href="/">Return home</Link>
      </p>
    </main>
  );
}
