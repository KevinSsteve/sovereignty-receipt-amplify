"use client";

// The anonymous receipt verifier (Task 9.1, design section 7.3). Everything
// runs in this browser tab: the receipt, the predecessor and any supplied
// text stay in component state and are never sent anywhere. The public key
// manifest is bundled from public/keys/v1.json, so the page makes no
// request at all while verifying.
//
// Every input change and file load clears the result, and a verification
// whose input changed while it ran is discarded (nextVerifyState), so a
// verdict is never shown next to different input.

import { useReducer, useRef, useState, type ChangeEvent } from "react";
import type { FormEvent } from "react";

import KEY_MANIFEST_V1 from "../../public/keys/v1.json";
import {
  INITIAL_VERIFY_STATE,
  LOCAL_ERRORS,
  MAX_RECEIPT_BYTES,
  VERDICT_TEXT,
  bindingView,
  decodeReceiptFile,
  nextVerifyState,
  predecessorNote,
  verifyReceiptInput,
} from "../../lib/ui/verify-client.mjs";
import styles from "./verify.module.css";

type Verdicts = {
  ok: true;
  verified: boolean;
  schema: string;
  payload_hash: string;
  key: string;
  signature: string;
  chain: string;
  prompt: string;
  response: string;
  predecessorError: string | null;
  predecessorSupplied: boolean;
  summary: {
    schemaVersion: string;
    chainScope: string;
    sequence: number | null;
    policyId: string;
    keyId: string;
    issuedAt: string;
  };
};
type LocalError = { ok: false; error: keyof typeof LOCAL_ERRORS };
type Result = Verdicts | LocalError;
type VerifyState = { revision: number; busy: boolean; result: Result | null };
type VerifyEvent =
  | { type: "input" }
  | { type: "start" }
  | { type: "finish"; revision: number; result: Result }
  | { type: "error"; result: Result };

const reduce = nextVerifyState as unknown as (
  state: VerifyState,
  event: VerifyEvent,
) => VerifyState;

const POSITIVE = new Set(["valid", "match", "found", "first"]);
const NEUTRAL = new Set(["not_supplied", "not_checked", "not_applicable"]);

function label(group: keyof typeof VERDICT_TEXT, value: string) {
  const texts = VERDICT_TEXT[group] as Record<string, string>;
  return Object.hasOwn(texts, value) ? texts[value] : "Unknown result";
}

function toneClass(tone: string) {
  if (tone === "good") return styles.good;
  if (tone === "neutral") return styles.neutral;
  return styles.bad;
}

function tone(value: string) {
  if (POSITIVE.has(value)) return "good";
  if (NEUTRAL.has(value)) return "neutral";
  return "bad";
}

export default function VerifyForm() {
  const [receiptText, setReceiptText] = useState("");
  const [predecessorText, setPredecessorText] = useState("");
  const [prompt, setPrompt] = useState("");
  const [response, setResponse] = useState("");
  const [state, dispatch] = useReducer(
    reduce,
    INITIAL_VERIFY_STATE as unknown as VerifyState,
  );
  // The latest revision, readable after an await.
  const revision = useRef(0);
  const { busy, result } = state;

  function changed(set: (text: string) => void, text: string) {
    set(text);
    revision.current += 1;
    dispatch({ type: "input" });
  }

  async function readFile(
    event: ChangeEvent<HTMLInputElement>,
    set: (text: string) => void,
  ) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    revision.current += 1;
    dispatch({ type: "input" });
    if (file.size > MAX_RECEIPT_BYTES) {
      dispatch({
        type: "error",
        result: { ok: false, error: "FILE_TOO_LARGE" },
      });
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      dispatch({
        type: "error",
        result: { ok: false, error: "FILE_UNREADABLE" },
      });
      return;
    }
    const decoded = decodeReceiptFile(bytes);
    if (decoded.ok) {
      changed(set, decoded.text as string);
    } else {
      dispatch({
        type: "error",
        result: { ok: false, error: decoded.error as LocalError["error"] },
      });
    }
  }

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const started = revision.current;
    dispatch({ type: "start" });
    let next: Result;
    try {
      next = (await verifyReceiptInput({
        receiptText,
        predecessorText,
        prompt,
        response,
        manifest: KEY_MANIFEST_V1,
      })) as Result;
    } catch {
      next = { ok: false, error: "MALFORMED_RECEIPT" };
    }
    dispatch({ type: "finish", revision: started, result: next });
  }

  const verified = result?.ok === true && result.verified;
  const rows: Array<[string, string, string]> =
    result?.ok === true
      ? [
          ["Schema", label("schema", result.schema), tone(result.schema)],
          [
            "Payload hash",
            label("payload_hash", result.payload_hash),
            tone(result.payload_hash),
          ],
          ["Key", label("key", result.key), tone(result.key)],
          [
            "Signature",
            label("signature", result.signature),
            tone(result.signature),
          ],
          ["Chain link", label("chain", result.chain), tone(result.chain)],
          [
            "Prompt binding",
            bindingView(result.prompt, verified).text,
            bindingView(result.prompt, verified).tone,
          ],
          [
            "Response binding",
            bindingView(result.response, verified).text,
            bindingView(result.response, verified).tone,
          ],
        ]
      : [];
  const note = result?.ok === true ? predecessorNote(result) : null;

  return (
    <form onSubmit={verify} className={styles.form}>
      <section className={styles.panel} aria-labelledby="receipt-heading">
        <h2 id="receipt-heading">Receipt</h2>
        <label htmlFor="receipt" className={styles.label}>
          Paste the receipt JSON
        </label>
        <textarea
          id="receipt"
          className={styles.text}
          value={receiptText}
          onChange={(event) => changed(setReceiptText, event.target.value)}
          rows={8}
          spellCheck={false}
          autoComplete="off"
        />
        <label className={styles.file}>
          Or choose a receipt file
          <input
            type="file"
            accept="application/json,.json"
            onChange={(event) => readFile(event, setReceiptText)}
          />
        </label>
      </section>

      <section className={styles.panel} aria-labelledby="optional-heading">
        <h2 id="optional-heading">Optional checks</h2>
        <label htmlFor="predecessor" className={styles.label}>
          Predecessor receipt JSON (signed-in chains only)
        </label>
        <textarea
          id="predecessor"
          className={styles.text}
          value={predecessorText}
          onChange={(event) => changed(setPredecessorText, event.target.value)}
          rows={4}
          spellCheck={false}
          autoComplete="off"
        />
        <label className={styles.file}>
          Or choose a predecessor file
          <input
            type="file"
            accept="application/json,.json"
            onChange={(event) => readFile(event, setPredecessorText)}
          />
        </label>
        <label htmlFor="prompt" className={styles.label}>
          Exact prompt text
        </label>
        <textarea
          id="prompt"
          className={styles.text}
          value={prompt}
          onChange={(event) => changed(setPrompt, event.target.value)}
          rows={3}
          spellCheck={false}
          autoComplete="off"
        />
        <label htmlFor="response" className={styles.label}>
          Exact response text
        </label>
        <textarea
          id="response"
          className={styles.text}
          value={response}
          onChange={(event) => changed(setResponse, event.target.value)}
          rows={3}
          spellCheck={false}
          autoComplete="off"
        />
        <p className={styles.hint}>
          Text must match exactly, byte for byte. An empty field is not checked.
          Line breaks pasted into a text box become LF, so text whose original
          line breaks were CRLF will not match.
        </p>
      </section>

      <button type="submit" disabled={busy} className={styles.button}>
        {busy ? "Verifying…" : "Verify in this browser"}
      </button>

      {result?.ok === false ? (
        <p className={styles.error} role="alert">
          {LOCAL_ERRORS[result.error]}
        </p>
      ) : null}

      {result?.ok === true ? (
        <section className={styles.panel} aria-labelledby="result-heading">
          <h2 id="result-heading">
            {result.verified
              ? "Signature verified"
              : "This receipt does not verify"}
          </h2>
          <dl className={styles.verdicts}>
            {rows.map(([name, text, rowTone]) => (
              <div key={name} className={styles.verdictRow}>
                <dt>{name}</dt>
                <dd className={toneClass(rowTone)} data-tone={rowTone}>
                  {text}
                </dd>
              </div>
            ))}
          </dl>
          {note ? (
            <p
              className={note.tone === "bad" ? styles.bad : styles.hint}
              data-note={note.tone}
            >
              {note.text}
            </p>
          ) : null}
          <p className={styles.hint} data-summary>
            {result.verified
              ? "Declared by this verified receipt:"
              : "Declared by the receipt, not verified:"}{" "}
            schema {result.summary.schemaVersion} · policy{" "}
            {result.summary.policyId} ·{" "}
            {result.summary.chainScope === "none"
              ? "guest receipt, not stored"
              : `sequence ${result.summary.sequence}`}{" "}
            · key <code>{result.summary.keyId}</code> · issued{" "}
            {result.summary.issuedAt}
          </p>
        </section>
      ) : null}
    </form>
  );
}
