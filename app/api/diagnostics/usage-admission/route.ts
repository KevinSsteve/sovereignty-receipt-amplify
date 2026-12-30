// TEMPORARY preview-only Task 7.2 usage-admission diagnostic route.
// DO NOT MERGE. Branch test/preview-usage-admission must never be merged.
//
// Inert unless every preview-only diagnostic variable is set and unexpired;
// otherwise every request (any method) gets the same generic no-store 404.
// No inference, no prompt, no Bedrock, no KMS.
//
// The admission adapter and the timeout probe are module-level lazy
// singletons: created on the first accepted call of this server instance,
// then reused. Nothing database-related loads at build or import time.

import {
  createLazySingleton,
  handleAdmissionDiagnostic,
  notFoundResponse,
} from "../../../../lib/diagnostics/usage-admission/handler.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const admission = createLazySingleton(async () =>
  (
    await import("../../../../lib/diagnostics/usage-admission/admission-loader.mjs")
  ).createAdmission(process.env),
);

const timeoutProbe = createLazySingleton(async () =>
  (
    await import("../../../../lib/diagnostics/usage-admission/timeout-probe.mjs")
  ).createTimeoutProbe({ clock: () => performance.now() }),
);

export async function POST(request: Request) {
  return handleAdmissionDiagnostic(request, {
    env: process.env,
    now: Date.now(),
    clock: () => performance.now(),
    admission,
    timeoutProbe,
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
