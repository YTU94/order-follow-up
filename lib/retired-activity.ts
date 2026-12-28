const retired = new Set(["shuqin", "sanma", "yanchi", "fengge"]);

export function retiredActivityRedirect(url: URL) {
  const channel = /^\/activity\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  if (channel && retired.has(channel)) return Response.redirect(new URL("/activity", url), 301);
}

export function retiredActivityError(key: string | null) {
  if (key && retired.has(key)) return Response.json({ error: "Channel retired" }, { status: 410 });
}
