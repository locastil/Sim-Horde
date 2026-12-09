// Forwards /api/* to the coordinator; everything else is the static site in web/.
// What every visitor sees on first load (the globe, regions, towns, counties, markets) is kept at Cloudflare's edge
// for a few seconds, so most page loads are answered nearby instead of travelling to the coordinator's PC.
const EDGE = { "/api/v1/globe": 8, "/api/v1/regions": 60, "/api/v1/towns": 60, "/api/v1/us_counties": 60,
               "/api/v1/markets": 15, "/api/v1/progress": 60 };
// (not the stats or the volunteers list: they say who is online, and an old copy must never stand in for them)

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const target = new URL(url.pathname + url.search, env.COORDINATOR_ORIGIN);
      const ttl = request.method === "GET" && !url.search ? EDGE[url.pathname] : undefined;
      try {
        return await fetch(new Request(target, request), ttl ? { cf: { cacheEverything: true, cacheTtl: ttl } } : undefined);
      } catch {
        return Response.json({ error: "coordinator offline" }, { status: 503 });
      }
    }
    return env.ASSETS.fetch(request);
  },
};
