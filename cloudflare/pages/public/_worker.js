const site = "https://aywatch.pages.dev";
const upstream = "https://aoying-position-watch.yuanjiankang94.workers.dev";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.origin !== site || url.pathname.startsWith("/api/telegram/") || url.pathname.startsWith("/api/cron/"))
      return new Response(null, { status: 404 });
    if (!["GET", "HEAD", "POST"].includes(request.method)) return new Response(null, { status: 405 });
    if (request.method === "POST" && request.headers.get("Origin") !== site)
      return new Response(null, { status: 403 });

    // Serve the covers built with the canonical hostname, without rendering PNGs on each request.
    const cover = url.pathname.match(/^\/(watch|trader)\/([\w-]+)\/(?:opengraph|twitter)-image$/) ??
      url.pathname.match(/^\/cards\/(watch|trader|strategy)\/([\w-]+)$/);
    if (request.method !== "POST" && (cover || /^\/(?:opengraph|twitter)-image$/.test(url.pathname))) {
      const name = cover ? cover[1] + "-" + cover[2] : "home";
      const image = await env.ASSETS.fetch(new Request(site + "/share/" + name + ".png", { method: request.method }));
      if (image.ok && image.headers.get("Content-Type")?.startsWith("image/png")) return image;
    }

    // The existing private service checks both the request URL and Origin.
    const target = new URL(upstream);
    target.pathname = url.pathname;
    target.search = url.search;
    const next = new Request(target, request);
    next.headers.set("Host", target.host);
    next.headers.delete("X-Forwarded-Host");
    if (next.headers.get("Origin") === site) next.headers.set("Origin", upstream);
    const result = await env.SITE.fetch(next, { redirect: "manual" });
    const type = result.headers.get("Content-Type") || "";
    // Next embeds the base URL in metadata, RSC and the client-side report QR code.
    const rewrite = result.body && result.status === 200 && (
      /^(text\/(html|x-component|xml|plain)|application\/xml)\b/i.test(type) ||
      (url.pathname.startsWith("/_next/static/chunks/") && /^(text|application)\/javascript\b/i.test(type))
    );
    const response = new Response(rewrite ? (await result.text()).replaceAll(upstream, site) : result.body, result);
    if (rewrite) {
      for (const name of ["Content-Length", "Content-Encoding", "ETag", "Accept-Ranges"]) response.headers.delete(name);
    }
    const location = response.headers.get("Location");
    if (location) {
      const dest = new URL(location, target);
      if (dest.origin !== upstream) return new Response(null, { status: 502 });
      response.headers.set("Location", site + dest.pathname + dest.search + dest.hash);
    }
    return response;
  },
};
