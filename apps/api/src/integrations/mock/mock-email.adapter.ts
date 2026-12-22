import type { EmailMessage, EmailPort, SentEmail } from '../ports/email.port.js';
import { MockProviderError, resolveScenario } from './scenario.js';
import type { MockScenario } from './scenario.js';

const EMAIL_SCENARIOS = ['success', 'provider-error'] as const;

export class MockEmailAdapter implements EmailPort {
  readonly name = 'mock-email';
  readonly messages: Array<EmailMessage & { messageId: string; sentAt: Date }> = [];
  private sequence = 0;

  constructor(
    private readonly scenario: MockScenario = 'success',
    private readonly clock: () => Date = () => new Date(),
  ) {}

  isConfigured(): boolean {
    return true;
  }

  async send(message: EmailMessage): Promise<SentEmail> {
    const scenario = resolveScenario(this.scenario, EMAIL_SCENARIOS);
    if (scenario === 'provider-error') throw new MockProviderError('Le service e-mail mock est indisponible.', 'PROVIDER_ERROR');

    const recipients = Array.isArray(message.to) ? message.to : [message.to];
    if (!recipients.length || recipients.some((recipient) => !recipient.includes('@'))) {
      throw new MockProviderError('Destinataire e-mail invalide.', 'INVALID_RECIPIENT');
    }
    if (!message.subject.trim() || !message.text.trim()) {
      throw new MockProviderError('Sujet et contenu requis.', 'INVALID_MESSAGE');
    }

    this.sequence += 1;
    const messageId = `mock-email-${String(this.sequence).padStart(4, '0')}`;
    const sentAt = this.clock();
    this.messages.push({ ...message, messageId, sentAt });
    return { provider: this.name, messageId, accepted: recipients, sentAt };
  }
}
