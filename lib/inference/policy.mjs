// The single immutable server inference policy for the MVP, and validation of
// the runtime integration configuration against it.
// Pure: no I/O, no logging, no environment access. Callers pass the
// environment in. No ARN or account identifier appears here.
//
// Target (Task 7.M, M4): the direct In-Region model `openai.gpt-oss-20b-1:0`
// in `eu-west-1` through bedrock-runtime Converse. There is no inference
// profile and no destination Region: the only processing Region is the
// source Region. Pinned source data: infra/iam/bedrock-model.json.

export const INFERENCE_POLICY = Object.freeze({
  policyId: "eu-in-region-v1",
  provider: "amazon-bedrock",
  routingMode: "in-region",
  sourceRegion: "eu-west-1",
  modelId: "openai.gpt-oss-20b-1:0",
  profileId: null,
  processingRegions: Object.freeze(["eu-west-1"]),
  requestedGeography: "EU",
  maxOutputTokens: 512,
  streaming: false,
});

const POLICY_KEYS = Object.freeze([
  "policyId",
  "provider",
  "routingMode",
  "sourceRegion",
  "modelId",
  "profileId",
  "processingRegions",
  "requestedGeography",
  "maxOutputTokens",
  "streaming",
]);

// Independent literal copy used by the validator, so that editing
// INFERENCE_POLICY alone cannot widen what is accepted.
const APPROVED_PROCESSING_REGIONS = Object.freeze(["eu-west-1"]);

/**
 * True only for a deeply frozen policy object whose every field equals the
 * approved literal value. Any extra, missing or altered field is refused,
 * and so is any profile.
 *
 * @param {unknown} policy
 */
export function isApprovedPolicy(policy) {
  try {
    if (
      typeof policy !== "object" ||
      policy === null ||
      Array.isArray(policy) ||
      Object.getPrototypeOf(policy) !== Object.prototype ||
      !Object.isFrozen(policy)
    ) {
      return false;
    }
    const record = /** @type {Record<string, unknown>} */ (policy);
    const own = Reflect.ownKeys(record);
    if (
      own.length !== POLICY_KEYS.length ||
      !POLICY_KEYS.every((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(record, key);
        return descriptor !== undefined && "value" in descriptor;
      })
    ) {
      return false;
    }
    const regions = record.processingRegions;
    if (
      !Array.isArray(regions) ||
      !Object.isFrozen(regions) ||
      regions.length !== APPROVED_PROCESSING_REGIONS.length ||
      Reflect.ownKeys(regions).length !==
        APPROVED_PROCESSING_REGIONS.length + 1 ||
      !APPROVED_PROCESSING_REGIONS.every((region, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(
          regions,
          String(index),
        );
        return descriptor !== undefined && descriptor.value === region;
      })
    ) {
      return false;
    }
    return (
      record.policyId === "eu-in-region-v1" &&
      record.provider === "amazon-bedrock" &&
      record.routingMode === "in-region" &&
      record.sourceRegion === "eu-west-1" &&
      record.modelId === "openai.gpt-oss-20b-1:0" &&
      record.profileId === null &&
      record.requestedGeography === "EU" &&
      record.maxOutputTokens === 512 &&
      record.streaming === false
    );
  } catch {
    return false;
  }
}

/**
 * The two variables the Amplify Bedrock integration sets. Only these two
 * names are read.
 *
 * @param {Record<string, string | undefined>} env
 */
export function integrationConfigFromEnv(env) {
  return Object.freeze({
    modelId: env.BEDROCK_MODEL_ID,
    region: env.BEDROCK_REGION,
  });
}

/**
 * True only when the integration configuration names exactly the policy's
 * model and source Region. No trimming, case folding or prefix matching, and
 * no profile fallback: an inference profile ID or ARN never matches.
 *
 * @param {unknown} config
 * @param {typeof INFERENCE_POLICY} policy an approved policy
 */
export function isApprovedIntegrationConfig(config, policy) {
  if (typeof config !== "object" || config === null) {
    return false;
  }
  const { modelId, region } = /** @type {Record<string, unknown>} */ (config);
  return (
    typeof modelId === "string" &&
    typeof region === "string" &&
    modelId === policy.modelId &&
    region === policy.sourceRegion
  );
}
