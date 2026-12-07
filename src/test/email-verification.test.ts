import { describe, expect, it, vi } from "vitest";

import { serializeAllResultsCsv, serializeValidEmails } from "@/lib/email-exports";
import { parseEmailList } from "@/lib/email-list";
import {
  handleVerifyRequest,
  isValidEmailSyntax,
  verifyEmailAddress,
} from "@/lib/email-verification.server";
import type { EmailVerificationResult } from "@/lib/email-verifier.types";

function dnsResponse(status: number, answers: unknown[] = []): Response {
  return Response.json({ Status: status, Answer: answers }, {
    headers: { "content-type": "application/dns-json" },
  });
}

function responseResult(
  email: string,
  status: EmailVerificationResult["status"],
): EmailVerificationResult {
  return {
    email,
    status,
    domain: "example.com",
    mxFound: status === "valid",
    hasARecord: null,
    hasAaaaRecord: null,
    disposable: false,
    roleBased: false,
    reason: "Checked",
    checkedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("email list and exports", () => {
  it("counts uploaded lines and removes case-insensitive duplicates", () => {
    const list = parseEmailList("  Alex@Example.com  \n\nalex@example.COM\nteam@demo.net\n");

    expect(list.uploadedCount).toBe(3);
    expect(list.emails).toEqual(["Alex@example.com", "team@demo.net"]);
  });

  it("exports only valid email addresses with one address on each line", () => {
    const contents = serializeValidEmails([
      responseResult("good@example.com", "valid"),
      responseResult("bad@example.com", "invalid"),
      responseResult("maybe@example.com", "unknown"),
    ]);

    expect(contents).toBe("good@example.com");
    expect(contents.split("\n")).toEqual(["good@example.com"]);
  });

  it("includes each result and status in the all-results CSV", () => {
    const contents = serializeAllResultsCsv([
      responseResult("good@example.com", "valid"),
      responseResult("bad@example.com", "invalid"),
    ]);

    expect(contents).toContain('"email","status"');
    expect(contents).toContain('"good@example.com","valid"');
    expect(contents).toContain('"bad@example.com","invalid"');
  });
});

describe("email verification rules", () => {
  it("accepts correctly formatted email syntax", () => {
    expect(isValidEmailSyntax("reader@example.com")).toBe(true);
  });

  it("rejects malformed syntax without contacting DNS", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const result = await verifyEmailAddress("not-an-email", { fetcher });

    expect(result.status).toBe("invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("classifies a domain with MX records as valid", async () => {
    const fetcher: typeof fetch = async () =>
      dnsResponse(0, [{ type: 15, data: "10 mx.example.com" }]);
    const result = await verifyEmailAddress("reader@example.com", { fetcher });

    expect(result.status).toBe("valid");
    expect(result.mxFound).toBe(true);
    expect(result.reason).toContain("does not confirm that an individual inbox exists");
  });

  it("uses an A record when the domain has no MX record", async () => {
    const queriedTypes: string[] = [];
    const fetcher: typeof fetch = async (input) => {
      const type = new URL(input.toString()).searchParams.get("type") ?? "";
      queriedTypes.push(type);
      return type === "A"
        ? dnsResponse(0, [{ type: 1, data: "192.0.2.10" }])
        : dnsResponse(0);
    };
    const result = await verifyEmailAddress("reader@example.com", { fetcher });

    expect(result.status).toBe("valid");
    expect(result.mxFound).toBe(false);
    expect(result.hasARecord).toBe(true);
    expect(queriedTypes).toContain("AAAA");
  });

  it("classifies missing MX, A, and AAAA records as invalid", async () => {
    const fetcher: typeof fetch = async () => dnsResponse(0);
    const result = await verifyEmailAddress("reader@example.com", { fetcher });

    expect(result.status).toBe("invalid");
    expect(result.reason).toContain("no MX, A, or AAAA");
  });

  it("flags disposable email domains as risky", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const result = await verifyEmailAddress("reader@mailinator.com", { fetcher });

    expect(result.status).toBe("risky");
    expect(result.disposable).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("flags role-based addresses as risky", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const result = await verifyEmailAddress("support@example.com", { fetcher });

    expect(result.status).toBe("risky");
    expect(result.roleBased).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("returns unknown for DNS SERVFAIL instead of marking the address invalid", async () => {
    const fetcher: typeof fetch = async () => dnsResponse(2);
    const result = await verifyEmailAddress("reader@example.com", { fetcher });

    expect(result.status).toBe("unknown");
    expect(result.reason).toContain("SERVFAIL");
  });

  it("returns unknown when the DNS request times out", async () => {
    const fetcher: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Timeout", "AbortError")));
      });
    const result = await verifyEmailAddress("reader@example.com", { fetcher, timeoutMs: 5 });

    expect(result.status).toBe("unknown");
    expect(result.reason).toContain("timed out");
  });

  it("returns HTTP 400 for a request without an email address", async () => {
    const request = new Request("https://example.test/api/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const response = await handleVerifyRequest(request);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.any(String) });
  });
});