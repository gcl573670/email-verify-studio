export interface ParsedEmailList {
  uploadedCount: number;
  emails: string[];
}

export function normalizeEmailAddress(value: string): string {
  const email = value.trim();
  const atIndex = email.lastIndexOf("@");
  if (atIndex < 0) return email;

  const localPart = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1).toLowerCase();
  return `${localPart}@${domain}`;
}

export function getEmailDomain(value: string): string | null {
  const atIndex = value.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === value.length - 1) return null;
  return value.slice(atIndex + 1).toLowerCase();
}

export function parseEmailList(text: string): ParsedEmailList {
  const lines = text
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const uniqueEmails = new Map<string, string>();

  for (const line of lines) {
    const email = normalizeEmailAddress(line);
    const key = email.toLowerCase();
    if (!uniqueEmails.has(key)) uniqueEmails.set(key, email);
  }

  return { uploadedCount: lines.length, emails: Array.from(uniqueEmails.values()) };
}