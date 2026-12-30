// The single immutable server inference policy for the MVP, and validation of
// the runtime integration configuration against it.
// Pure: no I/O, no logging, no environment access. Callers pass the
// environment in. No ARN or account identifier appears here.
//
// The destination Regions are pinned source data copied from the read-only
// profile observation in infra/iam/bedrock-profile.json. They are never
// derived from the `eu.` prefix; the prefix is only an additional check.

export const INFERENCE_POLICY = Object.freeze({
  policyId: "eu-only-v1",
  provider: "amazon-bedrock",
  sourceRegion: "eu-west-1",
  profileId: "eu.amazon.nova-2-lite-v1:0",
  foundationModelId: "amazon.nova-2-lite-v1:0",
  requestedGeography: "EU",
  destinationRegions: Object.freeze([
    "eu-central-1",
    "eu-north-1",
    "eu-south-1",
    "eu-south-2",
    "eu-west-1",
    "eu-west-3",
  ]),
  maxOutputTokens: 512,
  streaming: false,
});

const POLICY_KEYS = Object.freeze([
  "policyId",
  "provider",
  "sourceRegion",
  "profileId",
  "foundationModelId",
  "requestedGeography",
  "destinationRegions",
  "maxOutputTokens",
  "streaming",
]);

// Independent literal copy used by the validator, so that editing
// INFERENCE_POLICY alone cannot widen what is accepted.
const APPROVED_DESTINATIONS = Object.freeze([
  "eu-central-1",
  "eu-north-1",
  "eu-south-1",
  "eu-south-2",
  "eu-west-1",
  "eu-west-3",
]);

/**
 * True only for a deeply frozen policy object whose every field equals the
 * approved literal value. Any extra, missing or altered field is refused.
 *
 * @param {unknown} policy
 */
export function isApprovedPolicy(policy) {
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
  const keys = Object.keys(record);
  if (
    keys.length !== POLICY_KEYS.length ||
    !POLICY_KEYS.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(record, key);
      return descriptor !== undefined && "value" in descriptor;
    })
  ) {
    return false;
  }

  const destinations = record.destinationRegions;
  if (
    !Array.isArray(destinations) ||
    !Object.isFrozen(destinations) ||
    destinations.length !== APPROVED_DESTINATIONS.length ||
    !APPROVED_DESTINATIONS.every((region, index) => {
      const descriptor = Object.getOwnPropertyDescriptor(
        destinations,
        String(index),
      );
      return descriptor !== undefined && descriptor.value === region;
    }) ||
    Object.keys(destinations).length !== APPROVED_DESTINATIONS.length
  ) {
    return false;
  }

  const profileId = record.profileId;
  return (
    record.policyId === "eu-only-v1" &&
    record.provider === "amazon-bedrock" &&
    record.sourceRegion === "eu-west-1" &&
    profileId === "eu.amazon.nova-2-lite-v1:0" &&
    record.foundationModelId === "amazon.nova-2-lite-v1:0" &&
    typeof profileId === "string" &&
    profileId.startsWith("eu.") &&
    profileId === `eu.${record.foundationModelId}` &&
    record.requestedGeography === "EU" &&
    record.maxOutputTokens === 512 &&
    record.streaming === false
  );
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
 * profile and source Region. No trimming, case folding or prefix matching.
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
    modelId === policy.profileId &&
    region === policy.sourceRegion
  );
}
