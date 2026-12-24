export interface EmailSendResult {
  configured: boolean;
  sent: boolean;
  provider?: "resend";
  error?: string;
}

export function isEmailDeliveryConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

/**
 * Sends transactional verification/reset emails via Resend free tier when configured.
 * Never pretends an email was sent when no provider key is present.
 */
export async function sendTransactionalEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<EmailSendResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return { configured: false, sent: false };
  }

  const from =
    process.env.RESEND_FROM_EMAIL?.trim() || "Karthikeya Finance <onboarding@resend.dev>";

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: params.subject,
        text: params.text,
        html: params.html,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      return {
        configured: true,
        sent: false,
        provider: "resend",
        error: `Email provider returned HTTP ${res.status}.`,
      };
    }

    return { configured: true, sent: true, provider: "resend" };
  } catch {
    return {
      configured: true,
      sent: false,
      provider: "resend",
      error: "Email delivery request timed out or failed.",
    };
  }
}
