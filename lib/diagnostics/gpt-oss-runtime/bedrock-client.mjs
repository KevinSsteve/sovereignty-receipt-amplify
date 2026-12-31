// TEMPORARY preview-only Task 7.M M5-E runtime-acceptance diagnostic: the
// observed Bedrock client. DO NOT MERGE. Branch
// test/gpt-oss-m5e-runtime-acceptance must never be merged.
//
// Plugged into the permanent adapter through its existing `createClient`
// seam. It wraps one real BedrockRuntimeClient (the policy's source Region,
// maxAttempts 1) and:
//   - receives the ConverseCommand the real adapter built, and forwards that
//     exact object and the exact abort options unchanged;
//   - performs at most one underlying send, ever; a second send throws
//     before reaching the real client;
//   - returns the exact raw response object unchanged to the adapter;
//   - before the handback, derives only frozen top-level block metadata.
// It never validates the response in place of the adapter, and never copies,
// stringifies, returns, hashes or logs any response content.
//
// Loaded only by dynamic import after the complete request gate passed.

import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";

import { INFERENCE_POLICY } from "../../inference/policy.mjs";
import { deriveBlockMetadata } from "./block-metadata.mjs";

/**
 * @param {{
 *   createRealClient?: () => { send(command: unknown, options: unknown): Promise<unknown> },
 * }} [options] test seam only
 */
export function createObservedBedrockClient({
  createRealClient = () =>
    new BedrockRuntimeClient({
      region: INFERENCE_POLICY.sourceRegion,
      maxAttempts: 1,
    }),
} = {}) {
  /** @type {ReturnType<typeof createRealClient> | null} */
  let real = null;
  const state = {
    sends: 0,
    /** @type {ReturnType<typeof deriveBlockMetadata>} */
    metadata: null,
  };
  const client = Object.freeze({
    /**
     * @param {unknown} command
     * @param {unknown} options
     */
    async send(command, options) {
      if (state.sends !== 0) {
        throw new Error("one send only");
      }
      state.sends += 1;
      real ??= createRealClient();
      const response = await real.send(command, options);
      state.metadata = deriveBlockMetadata(response);
      return response;
    },
  });
  return Object.freeze({
    client,
    observation: () =>
      Object.freeze({ sends: state.sends, metadata: state.metadata }),
  });
}
