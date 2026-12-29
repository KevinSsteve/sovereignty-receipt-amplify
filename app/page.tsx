import Link from "next/link";

const links = [
  { href: "/signin", label: "Sign in" },
  { href: "/receipts", label: "My receipts" },
  { href: "/verify", label: "Verify a receipt" },
];

export default function Home() {
  return (
    <main className="shell">
      <p className="eyebrow">Sovereign AI Cloud · Hackathon MVP</p>
      <h1>Sovereignty Receipt</h1>
      <p className="lede">
        A minimal public scaffold for AI responses with signed, independently
        verifiable application declarations.
      </p>

      <nav aria-label="MVP placeholders" className="card-grid">
        {links.map((link) => (
          <Link className="card" href={link.href} key={link.href}>
            <strong>{link.label}</strong>
            <span>Placeholder for a later approved task.</span>
          </Link>
        ))}
      </nav>

      <section className="notice" aria-labelledby="scope-heading">
        <h2 id="scope-heading">Current phase</h2>
        <p>
          Local scaffold only. Authentication, inference, signing, persistence,
          and verification logic are not implemented yet.
        </p>
      </section>
    </main>
  );
}
