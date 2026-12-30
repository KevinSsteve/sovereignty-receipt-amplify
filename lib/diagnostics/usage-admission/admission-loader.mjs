// TEMPORARY preview-only Task 7.2 usage-admission diagnostic: adapter loader.
// DO NOT MERGE. Branch test/preview-usage-admission must never be merged.
//
// Loaded only by dynamic import after both gate phases pass, and called only
// through the route's module-level lazy singleton. It builds the permanent
// adapter exactly as the future Task 7.3 composition will.

import { createUsageAdmissionAdapter } from "../../server/usage-admission.mjs";

/**
 * @param {Record<string, string | undefined>} env
 * @param {Record<string, any>} [drivers] test seam only (mock connector and pg.Client)
 */
export function createAdmission(env, drivers = {}) {
  return createUsageAdmissionAdapter({ env, ...drivers });
}
