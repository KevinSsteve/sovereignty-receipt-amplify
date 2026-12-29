import type { NextApiRequest, NextApiResponse } from "next";

import {
  DIAGNOSTIC_HEADER,
  DIAGNOSTIC_MAX_BODY_BYTES,
  diagnosticInvalidRequestResponse,
  diagnosticNotFoundResponse,
  handleDiagnosticRequest,
  isDiagnosticAuthorized,
} from "../../../lib/preview-client-ip-diagnostic.mjs";

export const config = {
  api: {
    bodyParser: false,
    responseLimit: "16kb",
  },
};

function firstHeader(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function requestHeaders(request: NextApiRequest) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) {
      headers.set(name, value.join(","));
    } else if (value !== undefined) {
      headers.set(name, value);
    }
  }
  return headers;
}

async function readBoundedBody(request: NextApiRequest) {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const value of request) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    totalBytes += chunk.length;
    if (totalBytes > DIAGNOSTIC_MAX_BODY_BYTES) {
      request.resume();
      return null;
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString("utf8");
}

async function sendWebResponse(response: Response, output: NextApiResponse) {
  response.headers.forEach((value, name) => output.setHeader(name, value));
  output.status(response.status).send(await response.text());
}

export default async function handler(
  request: NextApiRequest,
  response: NextApiResponse,
) {
  if (request.method !== "POST") {
    await sendWebResponse(diagnosticNotFoundResponse(), response);
    return;
  }

  const token = firstHeader(request.headers[DIAGNOSTIC_HEADER]);
  if (!isDiagnosticAuthorized(token)) {
    await sendWebResponse(diagnosticNotFoundResponse(), response);
    return;
  }

  const body = await readBoundedBody(request);
  if (body === null) {
    await sendWebResponse(diagnosticInvalidRequestResponse(), response);
    return;
  }

  const webRequest = new Request(
    "https://diagnostic.invalid/api/diagnostics/client-ip",
    {
      method: "POST",
      headers: requestHeaders(request),
      body,
    },
  );
  await sendWebResponse(await handleDiagnosticRequest(webRequest), response);
}
