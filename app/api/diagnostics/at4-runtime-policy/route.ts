// TEMPORARY preview-only AT-4 runtime-policy diagnostic route (gpt-oss).
// Branch test/at4-gpt-oss-runtime-policy: MUST NOT be merged into main.
//
// Inert unless every temporary preview variable is set and unexpired; every
// other request, any method, gets the same generic no-store 404. The AWS
// clients load only after the whole gate passes.

import {
  handleDiagnosticRequest,
  notFoundResponse,
} from "../../../../lib/diagnostics/at4-runtime-policy/handler.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// One accepted matrix run per server instance.
const budget = { used: false };

export async function POST(request: Request) {
  return handleDiagnosticRequest(request, {
    env: process.env,
    clock: () => Date.now(),
    loadClients: async () =>
      (
        await import("../../../../lib/diagnostics/at4-runtime-policy/aws-clients.mjs")
      ).awsClients,
    log: (line: string) => console.info(line),
    budget,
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
