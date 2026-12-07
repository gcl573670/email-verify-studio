import type { EmailVerificationResult } from "@/lib/email-verifier.types";

export function serializeValidEmails(
  results: readonly Pick<EmailVerificationResult, "email" | "status">[],
): string {
  return results
    .filter((result) => result.status === "valid")
    .map((result) => result.email)
    .join("\n");
}

function csvCell(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export function serializeAllResultsCsv(results: readonly EmailVerificationResult[]): string {
  const header = ["email", "status", "domain", "mx_found", "disposable", "role_based", "reason"];
  const rows = results.map((result) =>
    [
      result.email,
      result.status,
      result.domain ?? "",
      result.mxFound === null ? "" : String(result.mxFound),
      String(result.disposable),
      String(result.roleBased),
      result.reason,
    ].map(csvCell),
  );

  return [header.map(csvCell).join(","), ...rows.map((row) => row.join(","))].join("\n");
}