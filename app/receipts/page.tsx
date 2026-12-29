import Link from "next/link";

export default function ReceiptsPlaceholder() {
  return (
    <main className="shell">
      <p className="eyebrow">Placeholder</p>
      <h1>My receipts</h1>
      <p className="lede">
        Receipt storage and export are intentionally absent from this scaffold.
      </p>
      <Link href="/">Return home</Link>
    </main>
  );
}
