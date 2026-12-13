export function messageKey(repo: string, kind: "pr" | "issue", number: number): string {
  return `${repo.toLowerCase()}#${kind}#${number}`;
}

export function deliveryEntityKey(event: string, body: string): string | null {
  if (event !== "issues" && event !== "pull_request" && event !== "pull_request_review") return null;
  const kind = event === "issues" ? "issue" : "pr";
  let payload: { repository?: { full_name?: unknown }; issue?: { number?: unknown }; pull_request?: { number?: unknown } } | null;
  try {
    payload = JSON.parse(body);
  } catch {
    return null;
  }
  const repo = payload?.repository?.full_name;
  const number = (kind === "issue" ? payload?.issue : payload?.pull_request)?.number;
  if (typeof repo !== "string" || !repo || typeof number !== "number" || !Number.isSafeInteger(number) || number < 1) return null;
  return messageKey(repo, kind, number);
}
