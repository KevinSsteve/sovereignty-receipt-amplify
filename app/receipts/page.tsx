import Link from "next/link";

export default function ReceiptsPage() {
  return (
    <main className="shell">
      <p className="eyebrow">Coming later</p>
      <h1>My receipts</h1>
      <p className="lede">
        The list and JSON export of your stored receipts come in a later
        release. Signed-in receipts are already stored in your own chain;
        download each one from the home page when you receive it.
      </p>
      <Link href="/">Return home</Link>
    </main>
  );
}
