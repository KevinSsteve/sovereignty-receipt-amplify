import Link from "next/link";

export default function VerifyPlaceholder() {
  return (
    <main className="shell">
      <p className="eyebrow">Public placeholder</p>
      <h1>Verify a receipt</h1>
      <p className="lede">
        Browser-side receipt verification will be implemented in a later
        approved task. No receipt or text is accepted by this page yet.
      </p>
      <Link href="/">Return home</Link>
    </main>
  );
}
