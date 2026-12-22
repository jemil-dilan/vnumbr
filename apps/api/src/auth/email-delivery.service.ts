import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { EmailOutboxService } from '../email/email-outbox.service.js';
import type { EmailTemplateData, EmailTemplateName } from '../email/email.templates.js';

/**
 * Account-link emails (verification, password reset). They go through the
 * durable outbox like every other transactional email, but are delivered
 * immediately because the request must not return before the customer can
 * click the link. A provider failure still surfaces as 503 for registration.
 */
@Injectable()
export class EmailDeliveryService {
  constructor(private readonly outbox: EmailOutboxService) {}

  isConfigured(): boolean {
    return this.outbox.isConfigured();
  }

  async sendVerification(email: string, name: string, token: string): Promise<void> {
    await this.sendAccountLink(email, name, token, 'account-verify');
  }

  async sendPasswordReset(email: string, name: string, token: string): Promise<void> {
    await this.sendAccountLink(email, name, token, 'account-reset');
  }

  /** Best-effort welcome once the address is verified. Never throws. */
  async sendWelcome(email: string, name: string): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      await this.outbox.sendNow({
        recipient: email,
        template: 'welcome',
        data: { name },
      });
    } catch {
      // A welcome email must never block verification.
    }
  }

  private async sendAccountLink(email: string, name: string, token: string, template: EmailTemplateName): Promise<void> {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException('Le service de messagerie est temporairement indisponible.');
    }
    const url = new URL(template === 'account-verify' ? '/verify-email' : '/reset-password', process.env.WEB_ORIGIN!);
    url.searchParams.set('token', token);
    const data: EmailTemplateData = {
      name,
      url: url.toString(),
      expiry: template === 'account-verify' ? '24 heures' : '1 heure',
    };

    let delivered: boolean;
    try {
      delivered = await this.outbox.sendNow({ recipient: email, template, data });
    } catch {
      delivered = false;
    }
    if (!delivered) {
      throw new ServiceUnavailableException('La vérification par e-mail n’a pas pu être envoyée.');
    }
  }
}
