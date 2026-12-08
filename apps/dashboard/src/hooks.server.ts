import { logger } from "@lumi/observability";
import type { Handle } from "@sveltejs/kit/hooks";
import "dotenv/config";
import { isCrossOriginMutatingRequest } from "#lib/server/csrf.js";
import { publicWebBaseUrl } from "#lib/server/env.js";
import {
  clearSessionCookie,
  readSession,
  SessionCookie,
  setSessionCookie,
} from "#lib/server/session.js";

const originIsConfigured =
  Boolean(process.env.ORIGIN?.trim()) ||
  Boolean(
    process.env.PROTOCOL_HEADER?.trim() && process.env.HOST_HEADER?.trim(),
  );

if (process.env.NODE_ENV === "production") {
  if (!originIsConfigured) {
    throw new Error(
      "The dashboard cannot determine its public origin. Set ORIGIN=https://<host> or set PROTOCOL_HEADER and HOST_HEADER.",
    );
  }
  if (!process.env.WEB_BASE_URL?.trim()) {
    throw new Error(
      "WEB_BASE_URL is required in production; it is the origin that CSRF checks and HSTS use.",
    );
  }
}

const expectedOrigin = publicWebBaseUrl();
const secureOrigin = expectedOrigin.startsWith("https://");

export const handle: Handle = async ({ event, resolve }) => {
  const crossOriginForRequest = isCrossOriginMutatingRequest(
    event.request,
    event.url.origin,
  );
  const crossOriginForConfig = isCrossOriginMutatingRequest(
    event.request,
    expectedOrigin,
  );
  if (crossOriginForRequest || crossOriginForConfig) {
    return new Response("Forbidden: cross-origin request", {
      status: 403,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  const cookie = event.cookies.get(SessionCookie);

  event.locals.sessionId = null;
  event.locals.session = null;

  if (cookie) {
    try {
      const loaded = await readSession(cookie);
      if (loaded) {
        event.locals.sessionId = loaded.id;
        event.locals.session = loaded.record;
        setSessionCookie(event.cookies, loaded.id);
      } else {
        clearSessionCookie(event.cookies);
      }
    } catch (error) {
      logger.error("[dashboard] could not load session", error);
    }
  }

  const response = await resolve(event);

  response.headers.set("x-content-type-options", "nosniff");
  response.headers.set("x-frame-options", "DENY");
  response.headers.set("referrer-policy", "same-origin");
  response.headers.set("cross-origin-opener-policy", "same-origin");
  response.headers.set(
    "permissions-policy",
    "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  );
  if (event.url.protocol === "https:" || secureOrigin) {
    response.headers.set(
      "strict-transport-security",
      "max-age=31536000; includeSubDomains",
    );
  }

  return response;
};
