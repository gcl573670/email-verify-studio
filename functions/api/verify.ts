import { handleVerifyRequest } from "../../src/lib/email-verification.server";

export async function onRequestPost(context: { request: Request }): Promise<Response> {
  return handleVerifyRequest(context.request);
}