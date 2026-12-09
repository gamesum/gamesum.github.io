// AFTERGLO Alexa Smart Home skill — AWS Lambda proxy (Node.js 22.x runtime).
//
// Alexa smart-home skills must use a Lambda endpoint. This one only forwards
// each directive, unchanged, to the AFTERGLO Cloud Function, which holds all
// the logic (functions/src/smartHome/alexa.ts). Setup: tools/smart-home/SETUP.md.
//
// Environment variables (Lambda > Configuration > Environment variables):
//   AG_ENDPOINT       https://us-central1-afterglo-website-fbb89.cloudfunctions.net/smartHomeAlexa
//   AG_LAMBDA_SECRET  the same value as the AG_ALEXA_LAMBDA_SECRET Firebase secret
//
// Nothing is logged: directives carry the customer's access token.

const TIMEOUT_MS = 7000; // Alexa waits 8 s in total

function errorResponse(event, type, message) {
  const h = event?.directive?.header || {};
  return {
    event: {
      header: {
        namespace: "Alexa", name: "ErrorResponse", payloadVersion: "3",
        messageId: crypto.randomUUID(),
        ...(h.correlationToken ? { correlationToken: h.correlationToken } : {}),
      },
      ...(event?.directive?.endpoint ? { endpoint: { endpointId: event.directive.endpoint.endpointId } } : {}),
      payload: { type, message },
    },
  };
}

export const handler = async (event) => {
  const url = process.env.AG_ENDPOINT;
  const secret = process.env.AG_LAMBDA_SECRET;
  if (!url || !secret || !url.startsWith("https://")) {
    return errorResponse(event, "INTERNAL_ERROR", "skill not configured");
  }
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-ag-lambda-secret": secret,
        "user-agent": "AFTERGLO-Lighting/1.0 (afterglolighting.org)",
      },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) return errorResponse(event, "INTERNAL_ERROR", `upstream ${r.status}`);
    return await r.json();
  } catch (e) {
    return errorResponse(event, "ENDPOINT_UNREACHABLE", "AFTERGLO did not answer");
  }
};
