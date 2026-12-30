// Server composition for the Task 7.1 pre-invocation pipeline with the real
// Task 7.2 admission adapter and the Task 7.3 Bedrock adapter.
//
// Nothing runs at import time. `serverPreInvocationDeps` is the one
// module-level lazy value per server instance: the first get() builds the
// dependencies, and every later request reuses them, including the admission
// adapter's db-js connector and the Bedrock client (created on first call).
// No route exists yet: the future /api/infer route (Task 8) calls
// serverPreInvocationDeps.get(), and must never rebuild dependencies per
// request. The inference result is internal and goes to Task 8 signing and
// persistence; no unsigned answer is ever returned.

import { createSessionAuthAdapter } from "../auth/server";
import {
  INFERENCE_POLICY,
  integrationConfigFromEnv,
} from "../inference/policy.mjs";
import { createBedrockInference } from "./bedrock-inference.mjs";
import { createLazyValue } from "./lazy-value.mjs";
import { createUsageAdmissionAdapter } from "./usage-admission.mjs";

type InferenceAdapter = {
  invoke(input: {
    profileId: string;
    sourceRegion: string;
    prompt: string;
    maxOutputTokens: number;
    stream: false;
  }): Promise<unknown>;
};

export function createPreInvocationDeps(inference: InferenceAdapter) {
  return Object.freeze({
    auth: createSessionAuthAdapter(),
    policy: INFERENCE_POLICY,
    readIntegrationConfig: () => integrationConfigFromEnv(process.env),
    admission: createUsageAdmissionAdapter({ env: process.env }),
    inference,
  });
}

export const serverPreInvocationDeps = createLazyValue(() =>
  createPreInvocationDeps(createBedrockInference()),
);
