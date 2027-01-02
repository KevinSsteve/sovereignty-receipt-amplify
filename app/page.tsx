import Link from "next/link";

import { toPublicSessionView } from "../lib/auth/core.mjs";
import {
  getAuthenticatedIdentity,
  getBackendConfig,
  getSessionCookies,
} from "../lib/auth/server";
import { sessionViewFrom } from "../lib/ui/inference-client.mjs";
import InferForm from "./infer-form";
import styles from "./infer-form.module.css";

// The public inference page (Task 10.2, design section 4.1). The session
// state comes from the authoritative server-side session lookup and, like
// /signin, the presence of a documented session cookie that no longer
// verifies (an ended session). The lookup runs only when a documented
// session cookie is present, so an anonymous view makes no backend call
// (review R2). Only two booleans reach the client component. The page
// itself sends nothing: the client form calls POST /api/infer.
export const dynamic = "force-dynamic";

export default async function Home() {
  const configured = getBackendConfig() !== null;
  const sessionCookieCount = configured
    ? (await getSessionCookies()).length
    : 0;
  const identity =
    configured && sessionCookieCount > 0
      ? await getAuthenticatedIdentity()
      : null;
  const authenticated = toPublicSessionView(identity).authenticated === true;
  const { signedIn, sessionEnded } = sessionViewFrom({
    configured,
    authenticated,
    sessionCookieCount,
  });

  return (
    <main className="shell">
      <p className="eyebrow">Verifiable AI receipts · Hackathon MVP</p>
      <h1>Sovereignty Receipt</h1>
      <p className="lede">
        Ask a question. The application declares one fixed model and one AWS
        Region for every request and returns the answer only with a receipt
        signed by AWS KMS, which anyone can check in the{" "}
        <Link href="/verify" target="_blank" rel="noopener noreferrer">
          verifier (opens in a new tab)
        </Link>
        . No receipt, no answer.
      </p>

      <InferForm signedIn={signedIn} sessionEnded={sessionEnded} />

      <section className={styles.limits} aria-labelledby="limits-heading">
        <h2 id="limits-heading">What a receipt proves, and what it does not</h2>
        <p>
          A valid receipt shows only that its contents are unchanged since the
          holder of the matching KMS key signed them; that the application
          declared the policy, model and Region shown, and the token counts the
          provider reported; that a prompt and answer you supply match the
          signed salted hashes; and, for signed-in users, that a predecessor
          receipt links to it.
        </p>
        <p>
          It is not hardware or confidential-computing attestation. It does not
          prove that the model ran correctly, that the operator&apos;s code,
          build, deployment or AWS configuration was honest, the actual
          destination Region without separate AWS evidence, that a chain is
          complete, that provider retention had no exceptions, or EU-only
          content delivery. A short prompt can be guessed from its public salt
          and hash. The public key is trustworthy only as far as you trust its
          link to this operator.
        </p>
      </section>
    </main>
  );
}
