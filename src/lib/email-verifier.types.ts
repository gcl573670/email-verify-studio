export type VerificationStatus = "valid" | "invalid" | "risky" | "unknown";

export interface EmailVerificationResult {
  email: string;
  status: VerificationStatus;
  domain: string | null;
  mxFound: boolean | null;
  hasARecord: boolean | null;
  hasAaaaRecord: boolean | null;
  disposable: boolean;
  roleBased: boolean;
  reason: string;
  checkedAt: string;
}

export type ResultStatus = VerificationStatus | "pending";

export type EmailListRow = Omit<EmailVerificationResult, "status"> & {
  status: ResultStatus;
};