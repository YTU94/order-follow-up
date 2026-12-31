// SDK messages can contain credentials, cookies and full webhook URLs.
const safeMessage = /^(?:D1 statement outside service scope|Invalid archive read(?: batch)?|D1 (?:query|batch) failed|D1 unavailable|Notification service unavailable|(?:archive|collectors|traders|polls) (?:HTTP \d{3}|unhealthy|incomplete))$/;
const safeCode = /\b(?:D1_ERROR|SQLITE_(?:BUSY|FULL|ERROR|CONSTRAINT|TOOBIG|INTERRUPT)|ETIMEDOUT|ECONNRESET)\b/;

export function logFailure(event: string, path: string, cause?: unknown) {
  const message = cause instanceof Error ? cause.message : "";
  const type = cause instanceof Error && ["TypeError", "SyntaxError", "TimeoutError"].includes(cause.name) ? cause.name : "Error";
  const error = safeMessage.test(message) ? message : message.match(safeCode)?.[0] ?? type;
  console.error({ event, path, error });
}
