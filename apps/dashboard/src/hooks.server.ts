import { logger } from "@lumi/foundation";
import type { Handle } from "@sveltejs/kit/hooks";
import "dotenv/config";
import {
  readSession,
  SessionCookie,
  setSessionCookie,
} from "#lib/server/session.js";

export const handle: Handle = async ({ event, resolve }) => {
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
        event.cookies.delete(SessionCookie, { path: "/" });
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
  if (event.url.protocol === "https:") {
    response.headers.set(
      "strict-transport-security",
      "max-age=31536000; includeSubDomains",
    );
  }

  return response;
};
