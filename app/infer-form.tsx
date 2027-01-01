"use client";

// The public inference form (Task 10.2, design section 4.1). The prompt and
// the answer live in this component's state only: never in the URL, the
// query string, cookies, localStorage, sessionStorage or analytics. The only
// request is one same-origin POST /api/infer with a JSON body, sent on an
// explicit submit, with no automatic retry and no streaming.

import Link from "next/link";
import { useState, type FormEvent } from "react";

import {
  APPLICATION_ID_HEADER,
  MAX_PROMPT_BYTES,
  USAGE_LIMITS,
  buildInferRequest,
  errorView,
  isSubmittablePrompt,
  readInferResponse,
  receiptDownload,
  receiptSummary,
  utf8ByteLength,
} from "../lib/ui/inference-client.mjs";
import styles from "./infer-form.module.css";

type Success = {
  kind: "success";
  answer: string;
  receipt: Record<string, unknown>;
  persisted: boolean;
};
type Failure = {
  kind: "error";
  code: string;
  message: string;
  requestId: string | null;
};

export default function InferForm({ signedIn }: { signedIn: boolean }) {
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Success | Failure | null>(null);

  const bytes = utf8ByteLength(prompt);
  const overLimit = bytes > MAX_PROMPT_BYTES;
  const canSubmit = !pending && isSubmittablePrompt(prompt);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }
    setPending(true);
    setOutcome(null);
    const { url, init } = buildInferRequest(prompt);
    let next: Success | Failure;
    try {
      const response = await fetch(url, init as RequestInit);
      let body: unknown = undefined;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
      next = readInferResponse(
        response.status,
        body,
        response.headers.get(APPLICATION_ID_HEADER),
      ) as Success | Failure;
    } catch {
      next = errorView("NETWORK_ERROR") as Failure;
    }
    setOutcome(next);
    setPending(false);
  }

  function download(receipt: unknown) {
    const file = receiptDownload(receipt);
    const blob = new Blob([file.text], { type: file.mimeType });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = file.fileName;
    anchor.rel = "noopener";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(href);
  }

  return (
    <section className={styles.panel} aria-labelledby="ask-heading">
      <h2 id="ask-heading">Ask a question</h2>
      <p className={styles.state} role="note">
        {signedIn ? (
          <>
            You are signed in. Your receipts are stored in your own chain.{" "}
            <Link href="/signin">Account</Link>
          </>
        ) : (
          <>
            You are using guest mode. Guest receipts are not stored, so download
            yours to keep it. Guests may send {USAGE_LIMITS.guestPerHour}{" "}
            prompts per hour. <Link href="/signin">Sign in</Link> to keep a
            receipt chain.
          </>
        )}{" "}
        The whole service accepts {USAGE_LIMITS.deploymentPerDay} prompts per
        UTC day, shared by everyone.
      </p>

      <form onSubmit={submit} className={styles.form}>
        <label htmlFor="prompt" className={styles.label}>
          Prompt
        </label>
        <textarea
          id="prompt"
          name="prompt"
          className={styles.prompt}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          rows={6}
          autoComplete="off"
          spellCheck={false}
          aria-describedby="prompt-count"
          aria-invalid={overLimit}
        />
        <div className={styles.row}>
          <p
            id="prompt-count"
            className={overLimit ? styles.over : styles.count}
            aria-live="polite"
          >
            {bytes.toLocaleString("en-US")} /{" "}
            {MAX_PROMPT_BYTES.toLocaleString("en-US")} bytes (UTF-8)
            {overLimit ? " — too long" : ""}
          </p>
          <button type="submit" disabled={!canSubmit}>
            {pending ? "Waiting for the signed answer…" : "Send"}
          </button>
        </div>
      </form>

      {outcome?.kind === "error" ? (
        <div className={styles.error} role="alert">
          <p>{outcome.message}</p>
          {outcome.requestId ? (
            <p className={styles.meta}>
              Request ID: <code>{outcome.requestId}</code>
            </p>
          ) : null}
        </div>
      ) : null}

      {outcome?.kind === "success" ? (
        <div className={styles.result}>
          <h3>Answer</h3>
          <p className={styles.answer}>{outcome.answer}</p>

          <h3>Receipt</h3>
          <p className={styles.meta}>
            {outcome.persisted
              ? "Stored in your receipt chain (persisted: true)."
              : "Not stored: this guest receipt exists only in this page. Download it to keep it."}
          </p>
          <dl className={styles.summary}>
            {receiptSummary(outcome.receipt).map(([name, value]) => (
              <div key={name} className={styles.summaryRow}>
                <dt>{name}</dt>
                <dd>
                  <code>{value}</code>
                </dd>
              </div>
            ))}
          </dl>
          <div className={styles.actions}>
            <button type="button" onClick={() => download(outcome.receipt)}>
              Download receipt JSON
            </button>
            <Link href="/verify">Verify a receipt</Link>
          </div>
        </div>
      ) : null}
    </section>
  );
}
