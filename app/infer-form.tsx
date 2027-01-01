"use client";

// The public inference form (Task 10.2, design section 4.1). The prompt and
// the answer live in this component's state only: never in the URL, the
// query string, cookies, localStorage, sessionStorage or analytics. The only
// request is one same-origin POST /api/infer with a JSON body, sent on an
// explicit submit, with no automatic retry and no streaming. The textarea has
// no name, so a native submission before hydration carries no prompt.
//
// A guest receipt is never stored, so the last success stays on screen
// until a new success replaces it (nextPageState); links to /verify open in
// a new tab.

import Link from "next/link";
import { useReducer, useState, type FormEvent } from "react";

import {
  APPLICATION_ID_HEADER,
  DOWNLOAD_URL_LIFETIME_MS,
  INITIAL_PAGE_STATE,
  MAX_PROMPT_BYTES,
  USAGE_LIMITS,
  buildInferRequest,
  errorView,
  isSubmittablePrompt,
  nextPageState,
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
  prompt: string;
};
type Failure = {
  kind: "error";
  code: string;
  message: string;
  requestId: string | null;
};
type PageState = {
  pending: boolean;
  success: Success | null;
  failure: Failure | null;
};
type PageEvent =
  | { type: "submit" }
  | { type: "success"; view: Omit<Success, "prompt">; prompt: string }
  | { type: "failure"; view: Failure };

const reduce = nextPageState as unknown as (
  state: PageState,
  event: PageEvent,
) => PageState;

export default function InferForm({
  signedIn,
  sessionEnded,
}: {
  signedIn: boolean;
  sessionEnded: boolean;
}) {
  const [prompt, setPrompt] = useState("");
  const [state, dispatch] = useReducer(
    reduce,
    INITIAL_PAGE_STATE as unknown as PageState,
  );
  const { pending, success, failure } = state;

  const bytes = utf8ByteLength(prompt);
  const overLimit = bytes > MAX_PROMPT_BYTES;
  const canSubmit = !pending && isSubmittablePrompt(prompt);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }
    const sent = prompt;
    dispatch({ type: "submit" });
    const { url, init } = buildInferRequest(sent);
    let view: Omit<Success, "prompt"> | Failure;
    try {
      const response = await fetch(url, init as RequestInit);
      let body: unknown = undefined;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
      view = readInferResponse(
        response.status,
        body,
        response.headers.get(APPLICATION_ID_HEADER),
      ) as Omit<Success, "prompt"> | Failure;
    } catch {
      view = errorView("NETWORK_ERROR") as Failure;
    }
    if (view.kind === "success") {
      dispatch({ type: "success", view, prompt: sent });
    } else {
      dispatch({ type: "failure", view });
    }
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
    // Revoked later, not at once: some browsers (Safari on iOS) cancel a
    // download whose object URL is revoked immediately.
    setTimeout(() => URL.revokeObjectURL(href), DOWNLOAD_URL_LIFETIME_MS);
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
        ) : sessionEnded ? (
          <>
            Your session has ended. <Link href="/signin">Sign in again</Link>,
            or sign out there to continue as a guest.
          </>
        ) : (
          <>
            You are using guest mode. Guest receipts are not stored, so download
            yours to keep it. Sending another prompt or leaving this page
            discards the current guest receipt. Guests may send{" "}
            {USAGE_LIMITS.guestPerHour} prompts per hour.{" "}
            <Link href="/signin">Sign in</Link> to keep a receipt chain.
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
          className={styles.prompt}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          readOnly={pending}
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

      {failure ? (
        <div className={styles.error} role="alert">
          <p>{failure.message}</p>
          {failure.requestId ? (
            <p className={styles.meta}>
              Request ID: <code>{failure.requestId}</code>
            </p>
          ) : null}
          {success ? (
            <p className={styles.meta}>
              The previous answer and its receipt are still shown below.
            </p>
          ) : null}
        </div>
      ) : null}

      {success ? (
        <div className={styles.result}>
          <h3>Prompt sent</h3>
          <p className={styles.answer}>{success.prompt}</p>

          <h3>Answer</h3>
          <p className={styles.answer}>{success.answer}</p>

          <h3>Receipt</h3>
          <p className={styles.meta}>
            {success.persisted
              ? "Stored in your receipt chain (persisted: true)."
              : "Not stored: this guest receipt exists only in this page. Download it to keep it."}
          </p>
          <dl className={styles.summary}>
            {receiptSummary(success.receipt).map(([name, value]) => (
              <div key={name} className={styles.summaryRow}>
                <dt>{name}</dt>
                <dd>
                  <code>{value}</code>
                </dd>
              </div>
            ))}
          </dl>
          <div className={styles.actions}>
            <button type="button" onClick={() => download(success.receipt)}>
              Download receipt JSON
            </button>
            <Link href="/verify" target="_blank" rel="noopener noreferrer">
              Verify a receipt (opens in a new tab)
            </Link>
          </div>
        </div>
      ) : null}
    </section>
  );
}
