import { cache } from "react";

export class UpstreamHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

export const json = cache(async (url: string, seconds: number, timeout: number | AbortSignal = 7000): Promise<unknown> => {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    redirect: "manual",
    signal: typeof timeout === "number" ? AbortSignal.timeout(timeout) : timeout,
    next: { revalidate: seconds },
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    throw new UpstreamHttpError(response.status);
  }
  return response.json();
});
