"use client";

// The anonymous receipt verifier (Task 9.1, design section 7.3). Everything
// runs in this browser tab: the receipt, the predecessor and any supplied
// text stay in component state and are never sent anywhere. The public key
// manifest is bundled from public/keys/v1.json, so the page makes no
// request at all while verifying.

import { useState, type ChangeEvent, type FormEvent } from "react";

import KEY_MANIFEST_V1 from "../../public/keys/v1.json";
import {
  LOCAL_ERRORS,
  VERDICT_TEXT,
  decodeReceiptFile,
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

const POSITIVE = new Set(["valid", "match", "found", "first"]);
const NEUTRAL = new Set(["not_supplied", "not_checked", "not_applicable"]);

function label(group: keyof typeof VERDICT_TEXT, value: string) {
  const texts = VERDICT_TEXT[group] as Record<string, string>;
  return Object.hasOwn(texts, value) ? texts[value] : "Unknown result";
}

function tone(value: string) {
  if (POSITIVE.has(value)) return styles.good;
  if (NEUTRAL.has(value)) return styles.neutral;
  return styles.bad;
}

export default function VerifyForm() {
  const [receiptText, setReceiptText] = useState("");
  const [predecessorText, setPredecessorText] = useState("");
  const [prompt, setPrompt] = useState("");
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Verdicts | LocalError | null>(null);

  async function readFile(
    event: ChangeEvent<HTMLInputElement>,
    set: (text: string) => void,
  ) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const decoded = decodeReceiptFile(new Uint8Array(await file.arrayBuffer()));
    if (decoded.ok) {
      set(decoded.text as string);
      setResult(null);
    } else {
      setResult({ ok: false, error: decoded.error as LocalError["error"] });
    }
  }

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const next = (await verifyReceiptInput({
        receiptText,
        predecessorText,
        prompt,
        response,
        manifest: KEY_MANIFEST_V1,
      })) as Verdicts | LocalError;
      setResult(next);
    } catch {
      setResult({ ok: false, error: "MALFORMED_RECEIPT" });
    }
    setBusy(false);
  }

  const rows: Array<[string, keyof typeof VERDICT_TEXT, string]> =
    result?.ok === true
      ? [
          ["Schema", "schema", result.schema],
          ["Payload hash", "payload_hash", result.payload_hash],
          ["Key", "key", result.key],
          ["Signature", "signature", result.signature],
          ["Chain link", "chain", result.chain],
          ["Prompt binding", "binding", result.prompt],
          ["Response binding", "binding", result.response],
        ]
      : [];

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
          onChange={(event) => setReceiptText(event.target.value)}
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
          onChange={(event) => setPredecessorText(event.target.value)}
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
          onChange={(event) => setPrompt(event.target.value)}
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
          onChange={(event) => setResponse(event.target.value)}
          rows={3}
          spellCheck={false}
          autoComplete="off"
        />
        <p className={styles.hint}>
          Text must match exactly, byte for byte. An empty field is not checked.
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
            {rows.map(([name, group, value]) => (
              <div key={name} className={styles.verdictRow}>
                <dt>{name}</dt>
                <dd className={tone(value)} data-verdict={value}>
                  {label(group, value)}
                </dd>
              </div>
            ))}
          </dl>
          {result.predecessorError ? (
            <p className={styles.hint}>{LOCAL_ERRORS.MALFORMED_PREDECESSOR}</p>
          ) : null}
          {!result.verified &&
          (result.prompt !== "not_supplied" ||
            result.response !== "not_supplied") ? (
            <p className={styles.hint}>
              A text match means nothing while the signature does not verify.
            </p>
          ) : null}
          <p className={styles.hint}>
            Schema {result.summary.schemaVersion} · policy{" "}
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
