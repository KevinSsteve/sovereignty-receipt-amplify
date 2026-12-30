// TEMPORARY preview-only Task 6.3 runtime-policy diagnostic route.
// Branch test/preview-runtime-policy: MUST NOT be merged into main.
//
// Inert unless every preview-only variable is set and unexpired; otherwise
// every request (any method) gets the same generic no-store 404.

import { evaluateGate } from "../../../../lib/diagnostics/runtime-policy/gate.mjs";
import {
  logEvent,
  responseBody,
  runMatrix,
} from "../../../../lib/diagnostics/runtime-policy/matrix.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = {
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
  "X-Content-Type-Options": "nosniff",
};

function notFound() {
  return new Response('{"error":"not_found"}', {
    status: 404,
    headers: NO_STORE,
  });
}

export async function POST(request: Request) {
  // Read at most a small body; anything larger is refused by the gate.
  let bodyText = "";
  try {
    bodyText = (await request.text()).slice(0, 257);
  } catch {
    return notFound();
  }
  const gate = evaluateGate({
    method: request.method,
    env: process.env,
    header: (name: string) => request.headers.get(name),
    bodyText,
    now: Date.now(),
  });
  if (!gate.ok) {
    return notFound();
  }
  // Server-only AWS clients are loaded only after the gate passes.
  const { awsClients } =
    await import("../../../../lib/diagnostics/runtime-policy/aws-clients.mjs");
  const results = await runMatrix(awsClients, process.env);
  console.info(logEvent(results));
  return new Response(responseBody(gate.nonce, results), {
    status: 200,
    headers: NO_STORE,
  });
}

export const GET = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
export const HEAD = notFound;
export const OPTIONS = notFound;
