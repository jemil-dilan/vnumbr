import type { EmailMessage, EmailPort, SentEmail } from '../integrations/ports/email.port.js';

/**
 * Brevo transactional email adapter (M6-04). The API key never leaves the
 * server and is never logged; failures surface only the HTTP status.
 */
export class BrevoEmailAdapter implements EmailPort {
  readonly name = 'brevo';
  private readonly resolveSecret?: (variable: string) => string;

  constructor(options: { resolveSecret?: (variable: string) => string } = {}) {
    /** D-017: stored credential first, environment variable as fallback. */
    this.resolveSecret = options.resolveSecret;
  }

  private apiKey(): string {
    if (this.resolveSecret) return this.resolveSecret('BREVO_API_KEY');
    return process.env.BREVO_API_KEY ?? '';
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey() && process.env.EMAIL_FROM);
  }

  async send(message: EmailMessage): Promise<SentEmail> {
    if (!this.isConfigured()) throw new Error('EMAIL_NOT_CONFIGURED');

    const recipients = Array.isArray(message.to) ? message.to : [message.to];
    if (!recipients.length || recipients.some((recipient) => !recipient.includes('@'))) {
      throw new Error('INVALID_RECIPIENT');
    }

    let response: Response;
    try {
      response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': this.apiKey(),
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          sender: { email: process.env.EMAIL_FROM, name: process.env.EMAIL_FROM_NAME || 'VNumber' },
          to: recipients.map((email) => ({ email })),
          subject: message.subject,
          htmlContent: message.html ?? `<p>${escapeText(message.text)}</p>`,
          textContent: message.text,
        }),
        signal: AbortSignal.timeout(12_000),
      });
    } catch {
      throw new Error('EMAIL_PROVIDER_UNREACHABLE');
    }

    if (!response.ok) {
      throw new Error(`EMAIL_PROVIDER_HTTP_${response.status}`);
    }

    const body = await response.json().catch(() => null) as { messageId?: string } | null;
    return {
      provider: this.name,
      messageId: body?.messageId ?? `brevo-${Date.now().toString(36)}`,
      accepted: recipients,
      sentAt: new Date(),
    };
  }
}

function escapeText(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!);
}
