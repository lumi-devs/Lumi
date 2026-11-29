const MUTATING_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);

/**
 * Checks whether a state-changing request (`POST`, `PUT`, `DELETE`, `PATCH`)
 * originates from a different origin or a `cross-site` fetch context.
 *
 * Follows YAGPDB-style defense-in-depth alongside `_csrf` form tokens:
 * - If `Origin` is present, it must match `urlOrigin`.
 * - Otherwise, if `Sec-Fetch-Site` is present, `"cross-site"` is rejected.
 */
export function isCrossOriginMutatingRequest(
  request: Request,
  urlOrigin: string,
): boolean {
  if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
    return false;
  }

  const origin = request.headers.get("origin");
  if (origin !== null) {
    return origin !== urlOrigin;
  }

  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite !== null) {
    return secFetchSite.trim().toLowerCase() === "cross-site";
  }

  return false;
}
