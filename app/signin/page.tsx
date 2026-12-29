import Link from "next/link";

export default function SignInPlaceholder() {
  return (
    <main className="shell">
      <p className="eyebrow">Placeholder</p>
      <h1>Sign in</h1>
      <p className="lede">
        Email authentication will be added only in the approved authentication
        task. This page does not collect credentials.
      </p>
      <Link href="/">Return home</Link>
    </main>
  );
}
