import { createFileRoute } from "@tanstack/react-router";

import { handleVerifyRequest } from "@/lib/email-verification.server";

export const Route = createFileRoute("/api/verify")({
  server: {
    handlers: {
      POST: async ({ request }) => handleVerifyRequest(request),
    },
  },
});