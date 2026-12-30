// TEMPORARY preview-only Task 6.3 runtime-policy diagnostic route.
// Branch test/preview-runtime-policy: MUST NOT be merged into main.
//
// Inert unless every preview-only variable is set and unexpired; otherwise
// every request (any method) gets the same generic no-store 404. The body is
// read only after the pre-body gate passes, and at most 256 bytes of it.

import {
  handleDiagnosticRequest,
  notFoundResponse,
} from "../../../../lib/diagnostics/runtime-policy/handler.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleDiagnosticRequest(request, {
    env: process.env,
    now: Date.now(),
    // Server-only AWS clients are loaded only after both gate phases pass.
    loadClients: async () =>
      (
        await import("../../../../lib/diagnostics/runtime-policy/aws-clients.mjs")
      ).awsClients,
    log: (line: string) => console.info(line),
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
