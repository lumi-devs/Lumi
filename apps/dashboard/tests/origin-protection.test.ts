import { describe, expect, it } from "vitest";
import { isCrossOriginMutatingRequest } from "../src/lib/server/csrf";

const URL_ORIGIN = "https://dashboard.lumi.example";

function makeRequest(
  method: string,
  headers: Record<string, string> = {},
): Request {
  return new Request(`${URL_ORIGIN}/guilds/123/settings`, {
    method,
    headers,
  });
}

describe("isCrossOriginMutatingRequest", () => {
  it("allows safe GET and HEAD requests even with cross-origin headers", () => {
    expect(
      isCrossOriginMutatingRequest(
        makeRequest("GET", {
          origin: "https://evil.example",
          "sec-fetch-site": "cross-site",
        }),
        URL_ORIGIN,
      ),
    ).toBe(false);

    expect(
      isCrossOriginMutatingRequest(
        makeRequest("HEAD", {
          origin: "https://evil.example",
          "sec-fetch-site": "cross-site",
        }),
        URL_ORIGIN,
      ),
    ).toBe(false);
  });

  it("allows state-changing requests with a matching Origin header", () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      expect(
        isCrossOriginMutatingRequest(
          makeRequest(method, { origin: URL_ORIGIN }),
          URL_ORIGIN,
        ),
      ).toBe(false);
    }
  });

  it("rejects state-changing requests with a mismatched or null Origin header", () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      expect(
        isCrossOriginMutatingRequest(
          makeRequest(method, { origin: "https://evil.example" }),
          URL_ORIGIN,
        ),
      ).toBe(true);
    }

    expect(
      isCrossOriginMutatingRequest(
        makeRequest("POST", { origin: "null" }),
        URL_ORIGIN,
      ),
    ).toBe(true);
  });

  it("rejects Sec-Fetch-Site: cross-site when Origin is absent", () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      expect(
        isCrossOriginMutatingRequest(
          makeRequest(method, { "sec-fetch-site": "cross-site" }),
          URL_ORIGIN,
        ),
      ).toBe(true);
    }
  });

  it("allows Sec-Fetch-Site same-origin, same-site, and none when Origin is absent", () => {
    for (const site of ["same-origin", "same-site", "none"]) {
      expect(
        isCrossOriginMutatingRequest(
          makeRequest("POST", { "sec-fetch-site": site }),
          URL_ORIGIN,
        ),
      ).toBe(false);
    }
  });

  it("allows mutating requests when neither Origin nor Sec-Fetch-Site is present", () => {
    expect(isCrossOriginMutatingRequest(makeRequest("POST"), URL_ORIGIN)).toBe(
      false,
    );
  });
});
