// TEMPORARY preview-only Task 7.M M5-E runtime-acceptance diagnostic route.
// DO NOT MERGE. Branch test/gpt-oss-m5e-runtime-acceptance must never be
// merged.
//
// Inert unless every preview-only diagnostic variable is set and unexpired.
// Every refused POST, and every other exported method (GET, PUT, PATCH,
// DELETE, HEAD, OPTIONS), gets the same generic no-store 404. Methods the
// platform rejects before dispatching to the route are platform behavior.
// The runtime module (the real Bedrock adapter and the observed client) is
// loaded only by dynamic import after the complete request gate passed, so
// nothing AWS-related loads at build time, at import, or for a refusal.
// At most one accepted invocation per server instance; separate instances
// are not coordinated (see the branch-local review plan). Nothing is logged.

import {
  createInvocationBudget,
  handleGptOssRuntimeDiagnostic,
  notFoundResponse,
} from "../../../../lib/diagnostics/gpt-oss-runtime/handler.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const budget = createInvocationBudget();

export async function POST(request: Request) {
  return handleGptOssRuntimeDiagnostic(request, {
    env: process.env,
    now: () => Date.now(),
    monotonic: () => performance.now(),
    budget,
    loadRuntime: () =>
      import("../../../../lib/diagnostics/gpt-oss-runtime/runtime.mjs"),
  });
}

function refuse() {
  return notFoundResponse();
}

export const GET = refuse;
export const PUT = refuse;
export const PATCH = refuse;
export const DELETE = refuse;
export const HEAD = refuse;
export const OPTIONS = refuse;
