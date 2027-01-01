// POST /api/infer (Tasks 8.2 and 10.1): guest-capable and
// receipt-or-nothing. The flow lives in lib/server/infer-handler.mjs; this
// file only composes it once per server instance and exposes the methods.
// Other methods, HEAD included, reach the same handler, which answers 405
// with Allow: POST and the X-Application-Request-Id header.

import { createInferHandler } from "../../../lib/server/infer-handler.mjs";
import { serverPreInvocationDeps } from "../../../lib/server/pre-invocation";
import { serverReceiptRuntime } from "../../../lib/server/receipt-runtime.mjs";
import { createLogger } from "../../../lib/server/structured-log.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const infer = createInferHandler({
  preInvocation: serverPreInvocationDeps,
  receiptRuntime: serverReceiptRuntime,
  logger: createLogger(),
});

const handle = (request: Request) => infer.handle(request);

export const POST = handle;
export const GET = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
export const HEAD = handle;
