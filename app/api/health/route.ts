// GET /api/health (Task 11.1): liveness plus a constant database readiness
// probe. 200 {"status":"ok"} or 503 {"status":"unavailable"}, nothing else.
// The bounded, single-flight probe lives in lib/server/health-probe.mjs.

import { serverHealthCheck } from "../../../lib/server/health-probe.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET() {
  return serverHealthCheck().respond();
}
