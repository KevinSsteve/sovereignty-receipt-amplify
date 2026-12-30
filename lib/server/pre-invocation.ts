// Server composition for the Task 7.1 pre-invocation pipeline with the real
// Task 7.2 admission adapter. Nothing runs at import time: a future route
// (Task 7.3) calls createPreInvocationDeps. No route exists yet, and the
// inference adapter stays injected; there is no Bedrock adapter here.

import { createSessionAuthAdapter } from "../auth/server";
import {
  INFERENCE_POLICY,
  integrationConfigFromEnv,
} from "../inference/policy.mjs";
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
