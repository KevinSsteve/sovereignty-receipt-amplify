// TEMPORARY preview-only Task 6.3 runtime-policy diagnostic: real clients.
// SERVER ONLY. This branch (test/preview-runtime-policy) must never be merged.
//
// Loaded by the route only after the gate passes. Credentials come from the
// runtime's default provider chain (the environment role); nothing here
// reads, returns or logs credentials, ARNs, request IDs, model output,
// signatures or raw errors. Every call has one attempt and a deadline.
//
// `createAwsClients` takes the SDK pieces as arguments so local tests can
// inject mocks; `awsClients` wires the real ones.

import { Sha256 } from "@aws-crypto/sha256-js";
import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
} from "@aws-sdk/client-bedrock-runtime";
import { KMSClient, SignCommand } from "@aws-sdk/client-kms";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { SignatureV4 } from "@smithy/signature-v4";
import pg from "pg";

export const CALL_TIMEOUT_MS = 8000;
/** The one fixed read-only database statement. */
export const DB_QUERY = "select 1 as ok";

/** @param {number} ms */
function deadline(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return {
    signal: controller.signal,
    controller,
    done: () => clearTimeout(timer),
  };
}

/**
 * @param {{ prompt: string, maxTokens: number, modelId: string }} input
 */
export function converseRequest(input) {
  return {
    modelId: input.modelId,
    messages: [
      {
        role: /** @type {const} */ ("user"),
        content: [{ text: input.prompt }],
      },
    ],
    inferenceConfig: { maxTokens: input.maxTokens, temperature: 0 },
  };
}

/**
 * @typedef {object} SdkPieces
 * @property {() => { pgConfig(): Promise<any> }} createConnector
 * @property {new (config: any) => { connect(): Promise<void>, query(text: string): Promise<{ rows: any[] }>, end(): Promise<void> }} PgClient
 * @property {(input: any, options: { abortSignal: AbortSignal }) => Promise<any>} kmsSign   SignCommand input -> output
 * @property {(region: string, input: any, options: { abortSignal: AbortSignal }) => Promise<any>} converse
 * @property {(region: string, input: any, options: { abortSignal: AbortSignal }) => Promise<any>} converseStream
 * @property {(input: { service: string, region: string, request: any }) => Promise<any>} sign  SigV4-sign a request
 * @property {typeof fetch} fetch
 */

/**
 * @param {SdkPieces} sdk
 * @returns {import("./matrix.mjs").DiagnosticClients}
 */
export function createAwsClients(sdk) {
  return Object.freeze({
    async dbSelectOne() {
      /** @type {InstanceType<SdkPieces["PgClient"]> | undefined} */
      let client;
      try {
        const config = await sdk.createConnector().pgConfig();
        client = new sdk.PgClient({
          host: config.host,
          port: config.port,
          user: config.user,
          database: config.database,
          password: config.password,
          ssl: config.ssl,
          connectionTimeoutMillis: CALL_TIMEOUT_MS,
          query_timeout: 5000,
          statement_timeout: 5000,
          application_name: "sovereignty-preview-diagnostic",
        });
        await client.connect();
        const result = await client.query(DB_QUERY);
        return { value: Number(result.rows?.[0]?.ok) };
      } finally {
        if (client) await client.end().catch(() => {});
      }
    },

    async kmsSign(input) {
      const d = deadline(CALL_TIMEOUT_MS);
      try {
        const out = await sdk.kmsSign(
          {
            KeyId: input.keyId,
            Message: input.message,
            MessageType: input.messageType,
            SigningAlgorithm: input.signingAlgorithm,
          },
          { abortSignal: d.signal },
        );
        return {
          keyId: out?.KeyId ?? "",
          signingAlgorithm: out?.SigningAlgorithm ?? "",
          signature:
            out?.Signature instanceof Uint8Array
              ? out.Signature
              : new Uint8Array(),
        };
      } finally {
        d.done();
      }
    },

    async converse(input) {
      const d = deadline(CALL_TIMEOUT_MS);
      try {
        const out = await sdk.converse(input.region, converseRequest(input), {
          abortSignal: d.signal,
        });
        // Only completion and token counts are kept; output text is never copied.
        return {
          completed: typeof out?.stopReason === "string",
          inputTokens: Number(out?.usage?.inputTokens ?? -1),
          outputTokens: Number(out?.usage?.outputTokens ?? -1),
        };
      } finally {
        d.done();
      }
    },

    async converseStream(input) {
      const d = deadline(CALL_TIMEOUT_MS);
      try {
        await sdk.converseStream(input.region, converseRequest(input), {
          abortSignal: d.signal,
        });
        // Expected to be denied. If it opens, abort at once without reading it.
        d.controller.abort();
        return { opened: true };
      } finally {
        d.done();
      }
    },

    async signedQuery(input) {
      const d = deadline(CALL_TIMEOUT_MS);
      try {
        const query = { ...input.query };
        const signed = await sdk.sign({
          service: input.service,
          region: input.region,
          request: {
            method: "GET",
            protocol: "https:",
            hostname: input.host,
            path: "/",
            query,
            headers: { host: input.host },
          },
        });
        const search = new URLSearchParams(
          Object.entries(query).sort(([a], [b]) => (a < b ? -1 : 1)),
        );
        const response = await sdk.fetch(`https://${input.host}/?${search}`, {
          method: "GET",
          headers: signed.headers,
          signal: d.signal,
        });
        // Only the XML error code is read; the body is otherwise discarded.
        const text = await response.text();
        const code = /<Code>([A-Za-z.]{1,64})<\/Code>/.exec(text)?.[1] ?? "";
        return { status: response.status, errorCode: code };
      } finally {
        d.done();
      }
    },
  });
}

/** @type {Map<string, BedrockRuntimeClient>} */
const bedrockClients = new Map();
/** @param {string} region */
function bedrock(region) {
  let client = bedrockClients.get(region);
  if (!client) {
    client = new BedrockRuntimeClient({ region, maxAttempts: 1 });
    bedrockClients.set(region, client);
  }
  return client;
}
/** @type {KMSClient | undefined} */
let kms;

export const awsClients = createAwsClients({
  createConnector: () => createDatabaseConnector(),
  PgClient: /** @type {any} */ (pg.Client),
  kmsSign: (input, options) => {
    kms ??= new KMSClient({ region: "eu-west-1", maxAttempts: 1 });
    return kms.send(new SignCommand(input), options);
  },
  converse: (region, input, options) =>
    bedrock(region).send(new ConverseCommand(input), options),
  converseStream: (region, input, options) =>
    bedrock(region).send(new ConverseStreamCommand(input), options),
  sign: ({ service, region, request }) =>
    new SignatureV4({
      service,
      region,
      credentials: fromNodeProviderChain(),
      sha256: Sha256,
    }).sign(request),
  fetch: (...args) => fetch(...args),
});
