// TEMPORARY preview-only Task 7.M M5-E runtime-acceptance diagnostic: the
// one real-adapter invocation. DO NOT MERGE. Branch
// test/gpt-oss-m5e-runtime-acceptance must never be merged.
//
// Loaded only by dynamic import after the complete request gate passed, so
// neither the AWS SDK nor the adapter loads at build time, at module import
// of the route, or for a refused request.
//
// The permanent adapter (createBedrockInference) builds and sends the
// request and parses the response; this module only supplies the observed
// client through the adapter's existing `createClient` seam and calls
// `invoke` exactly once with the policy's values and the fixed prompt.

import { INFERENCE_POLICY } from "../../inference/policy.mjs";
import { createBedrockInference } from "../../server/bedrock-inference.mjs";
import { createObservedBedrockClient } from "./bedrock-client.mjs";

/** The fixed, server-owned, harmless synthetic prompt. */
export const FIXED_PROMPT = "What is 17 + 25? Reply with only the number.";

/**
 * @param {{
 *   createRealClient?: () => { send(command: unknown, options: unknown): Promise<unknown> },
 *   timers?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout },
 * }} [seams] test seams only
 */
export function createDiagnosticInvocation(seams = {}) {
  const observed = createObservedBedrockClient({
    createRealClient: seams.createRealClient,
  });
  const inference = createBedrockInference({
    createClient: () => observed.client,
    ...(seams.timers ? { timers: seams.timers } : {}),
  });
  let used = false;
  return Object.freeze({
    /** Exactly one adapter invocation per instance; a second call refuses. */
    async invokeOnce() {
      if (used) {
        throw new Error("one invocation only");
      }
      used = true;
      return inference.invoke({
        modelId: INFERENCE_POLICY.modelId,
        sourceRegion: INFERENCE_POLICY.sourceRegion,
        prompt: FIXED_PROMPT,
        maxOutputTokens: INFERENCE_POLICY.maxOutputTokens,
        stream: false,
      });
    },
    observation: observed.observation,
  });
}
