import { getEmailDomain, normalizeEmailAddress } from "@/lib/email-list";
import type { EmailVerificationResult } from "@/lib/email-verifier.types";

const DNS_ENDPOINT = "https://cloudflare-dns.com/dns-query";
const DEFAULT_TIMEOUT_MS = 4_000;
const ROLE_PREFIXES = new Set([
  "admin",
  "info",
  "support",
  "sales",
  "contact",
  "webmaster",
  "postmaster",
  "billing",
  "help",
  "noreply",
]);

const DISPOSABLE_DOMAINS = new Set([
  "10minutemail.com",
  "dispostable.com",
  "guerrillamail.com",
  "mailinator.com",
  "maildrop.cc",
  "sharklasers.com",
  "temp-mail.org",
  "tempail.com",
  "tempmail.com",
  "throwawaymail.com",
  "yopmail.com",
]);

const DNS_STATUS_NAMES: Record<number, string> = {
  1: "FORMERR",
  2: "SERVFAIL",
  4: "NOTIMP",
  5: "REFUSED",
};

interface DnsAnswer {
  type?: unknown;
  data?: unknown;
}

interface DnsPayload {
  Status?: unknown;
  Answer?: unknown;
}

type DnsLookup =
  | { kind: "ok"; found: boolean }
  | { kind: "nxdomain" }
  | { kind: "failure"; reason: string };

export interface VerifyOptions {
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

export function isValidEmailSyntax(value: string): boolean {
  const email = normalizeEmailAddress(value);
  const atIndex = email.indexOf("@");
  if (atIndex <= 0 || atIndex !== email.lastIndexOf("@") || email.length > 254) return false;

  const localPart = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  if (
    localPart.length > 64 ||
    localPart.startsWith(".") ||
    localPart.endsWith(".") ||
    localPart.includes("..") ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(localPart)
  ) {
    return false;
  }

  if (domain.length > 253 || !domain.includes(".")) return false;
  const labels = domain.split(".");
  const lastLabel = labels.at(-1);
  if (lastLabel === undefined || lastLabel.length < 2) return false;

  return labels.every(
    (label) =>
      label.length >= 1 &&
      label.length <= 63 &&
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label),
  );
}

function isDisposableDomain(domain: string | null): boolean {
  if (!domain) return false;
  return Array.from(DISPOSABLE_DOMAINS).some(
    (disposableDomain) => domain === disposableDomain || domain.endsWith(`.${disposableDomain}`),
  );
}

function isRoleBasedAddress(email: string): boolean {
  const atIndex = email.indexOf("@");
  if (atIndex <= 0) return false;
  const localPart = email.slice(0, atIndex).toLowerCase().split("+")[0] ?? "";
  return ROLE_PREFIXES.has(localPart);
}

function result(
  email: string,
  status: EmailVerificationResult["status"],
  fields: Omit<EmailVerificationResult, "email" | "status" | "checkedAt">,
): EmailVerificationResult {
  return { email, status, ...fields, checkedAt: new Date().toISOString() };
}

async function queryDns(
  domain: string,
  recordType: "MX" | "A" | "AAAA",
  timeoutMs: number,
  fetcher: typeof fetch,
): Promise<DnsLookup> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const url = new URL(DNS_ENDPOINT);
  url.searchParams.set("name", domain);
  url.searchParams.set("type", recordType);

  try {
    const response = await fetcher(url.toString(), {
      headers: { Accept: "application/dns-json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      return { kind: "failure", reason: `DNS resolver returned HTTP ${response.status}.` };
    }

    const payload = (await response.json()) as DnsPayload;
    const status = payload.Status;
    if (typeof status !== "number") {
      return { kind: "failure", reason: "DNS resolver returned an unreadable response." };
    }
    if (status === 3) return { kind: "nxdomain" };
    if (status !== 0) {
      const statusName = DNS_STATUS_NAMES[status] ?? `DNS status ${status}`;
      return { kind: "failure", reason: `DNS resolver reported ${statusName}.` };
    }

    const answers = Array.isArray(payload.Answer) ? (payload.Answer as DnsAnswer[]) : [];
    const dnsType = recordType === "MX" ? 15 : recordType === "A" ? 1 : 28;
    const found = answers.some(
      (answer) =>
        typeof answer === "object" &&
        answer !== null &&
        answer.type === dnsType &&
        typeof answer.data === "string" &&
        answer.data.length > 0,
    );
    return { kind: "ok", found };
  } catch {
    return {
      kind: "failure",
      reason: controller.signal.aborted
        ? `DNS ${recordType} lookup timed out.`
        : "DNS resolver could not be reached.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyEmailAddress(
  rawEmail: string,
  options: VerifyOptions = {},
): Promise<EmailVerificationResult> {
  const email = normalizeEmailAddress(rawEmail);
  const domain = getEmailDomain(email);
  const disposable = isDisposableDomain(domain);
  const roleBased = isRoleBasedAddress(email);
  const emptyDns = { mxFound: null, hasARecord: null, hasAaaaRecord: null };

  if (!isValidEmailSyntax(email)) {
    return result(email, "invalid", {
      domain,
      ...emptyDns,
      disposable,
      roleBased,
      reason: "The address does not match the expected email format.",
    });
  }

  if (disposable || roleBased) {
    const signals = [
      ...(disposable ? ["disposable email domain"] : []),
      ...(roleBased ? ["role-based address"] : []),
    ];
    return result(email, "risky", {
      domain,
      ...emptyDns,
      disposable,
      roleBased,
      reason: `Flagged as ${signals.join(" and ")}. Mail routing was not queried.`,
    });
  }

  if (!domain) {
    return result(email, "invalid", {
      domain,
      ...emptyDns,
      disposable,
      roleBased,
      reason: "The address does not contain a valid domain.",
    });
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetcher = options.fetcher ?? fetch;
  const mxLookup = await queryDns(domain, "MX", timeoutMs, fetcher);
  if (mxLookup.kind === "nxdomain") {
    return result(email, "invalid", {
      domain,
      mxFound: false,
      hasARecord: false,
      hasAaaaRecord: false,
      disposable,
      roleBased,
      reason: "The domain does not exist (DNS NXDOMAIN).",
    });
  }
  if (mxLookup.kind === "failure") {
    return result(email, "unknown", {
      domain,
      ...emptyDns,
      disposable,
      roleBased,
      reason: `${mxLookup.reason} Retry this address later.`,
    });
  }
  if (mxLookup.found) {
    return result(email, "valid", {
      domain,
      mxFound: true,
      hasARecord: null,
      hasAaaaRecord: null,
      disposable,
      roleBased,
      reason: "The domain has MX mail routing. This does not confirm that an individual inbox exists.",
    });
  }

  const [aLookup, aaaaLookup] = await Promise.all([
    queryDns(domain, "A", timeoutMs, fetcher),
    queryDns(domain, "AAAA", timeoutMs, fetcher),
  ]);
  const hasARecord = aLookup.kind === "ok" ? aLookup.found : null;
  const hasAaaaRecord = aaaaLookup.kind === "ok" ? aaaaLookup.found : null;

  if (aLookup.kind === "ok" && aLookup.found) {
    return result(email, "valid", {
      domain,
      mxFound: false,
      hasARecord: true,
      hasAaaaRecord,
      disposable,
      roleBased,
      reason: "The domain has an implicit mail-routing fallback through an A record. Inbox delivery is not guaranteed.",
    });
  }
  if (aaaaLookup.kind === "ok" && aaaaLookup.found) {
    return result(email, "valid", {
      domain,
      mxFound: false,
      hasARecord,
      hasAaaaRecord: true,
      disposable,
      roleBased,
      reason: "The domain has an implicit mail-routing fallback through an AAAA record. Inbox delivery is not guaranteed.",
    });
  }

  const failures = [aLookup, aaaaLookup].filter(
    (lookup): lookup is Extract<DnsLookup, { kind: "failure" }> => lookup.kind === "failure",
  );
  if (failures.length > 0) {
    return result(email, "unknown", {
      domain,
      mxFound: false,
      hasARecord,
      hasAaaaRecord,
      disposable,
      roleBased,
      reason: `${failures.map((failure) => failure.reason).join(" ")} Retry this address later.`,
    });
  }

  if (aLookup.kind === "nxdomain" || aaaaLookup.kind === "nxdomain") {
    return result(email, "invalid", {
      domain,
      mxFound: false,
      hasARecord: false,
      hasAaaaRecord: false,
      disposable,
      roleBased,
      reason: "The domain does not exist (DNS NXDOMAIN).",
    });
  }

  return result(email, "invalid", {
    domain,
    mxFound: false,
    hasARecord: false,
    hasAaaaRecord: false,
    disposable,
    roleBased,
    reason: "The domain has no MX, A, or AAAA mail-routing records.",
  });
}

function jsonResponse(body: unknown, status: number, extraHeaders: HeadersInit = {}): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store", ...Object.fromEntries(new Headers(extraHeaders)) },
  });
}

export async function handleVerifyRequest(
  request: Request,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use POST." }, 405, { Allow: "POST" });
  }
  if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
    return jsonResponse({ error: "Send a JSON request body." }, 415);
  }

  let body: unknown;
  try {
    const rawBody = await request.text();
    if (rawBody.length > 2_048) return jsonResponse({ error: "Request body is too large." }, 413);
    body = JSON.parse(rawBody) as unknown;
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400);
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return jsonResponse({ error: "Provide one email address in the email field." }, 400);
  }
  const payload = body as Record<string, unknown>;
  const email = payload["email"];
  const timeoutValue = payload["timeoutMs"] ?? DEFAULT_TIMEOUT_MS;
  if (typeof email !== "string" || email.length > 1_024) {
    return jsonResponse({ error: "Provide one email address in the email field." }, 400);
  }
  if (
    typeof timeoutValue !== "number" ||
    !Number.isInteger(timeoutValue) ||
    timeoutValue < 1_000 ||
    timeoutValue > 10_000
  ) {
    return jsonResponse({ error: "timeoutMs must be a whole number from 1000 to 10000." }, 400);
  }

  try {
    const result = await verifyEmailAddress(email, { fetcher, timeoutMs: timeoutValue });
    return jsonResponse(result, 200);
  } catch {
    return jsonResponse({ error: "Verification could not be completed." }, 500);
  }
}