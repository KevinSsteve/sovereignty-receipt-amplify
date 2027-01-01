import Link from "next/link";

import VerifyForm from "./verify-form";
import styles from "./verify.module.css";

// The anonymous verifier (Task 9.1). No account, no server call: the form
// verifies everything in the browser against the bundled public key
// manifest.
export default function VerifyPage() {
  return (
    <main className="shell">
      <p className="eyebrow">Public verifier</p>
      <h1>Verify a receipt</h1>
      <p className="lede">
        Check a Sovereignty Receipt in this browser. Nothing you paste or choose
        here leaves your device.
      </p>

      <VerifyForm />

      <section className={styles.panel} aria-labelledby="limits-heading">
        <h2 id="limits-heading">
          What this verifier checks, and what it does not
        </h2>
        <p>
          It verifies a signed application declaration and its content binding:
          that the payload is unchanged since the holder of the matching key
          signed it, that the hashes match, and, when you supply them, that a
          predecessor links to it and that your text matches the signed salted
          hashes.
        </p>
        <p>
          It does not verify hardware execution, GPU arithmetic, a complete
          chain history, or independent AWS control.
        </p>
        <ul className={styles.limits}>
          <li>
            The salt and the hashes are public. Anyone who holds the receipt can
            confirm a short or guessable prompt or response by trying likely
            texts.
          </li>
          <li>
            The receipt does not prove the actual destination Region without
            separate AWS evidence.
          </li>
          <li>
            Content delivery uses a global CDN, and TLS may terminate outside
            the EU.
          </li>
          <li>
            It does not prove that the operator&apos;s source, build,
            deployment, IAM or CloudTrail configuration was honest.
          </li>
          <li>
            Provider non-retention is bounded by AWS documentation and terms.
          </li>
          <li>
            The key is trustworthy only as far as you trust its link to this
            operator, through the public repository, the live domain or an
            independently obtained fingerprint.
          </li>
        </ul>
      </section>

      <p className={styles.back}>
        <Link href="/" prefetch={false}>
          Return home
        </Link>
      </p>
    </main>
  );
}
