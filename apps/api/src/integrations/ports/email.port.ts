export interface EmailMessage {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  template?: string;
  data?: Record<string, string>;
}

export interface SentEmail {
  provider: string;
  messageId: string;
  accepted: string[];
  sentAt: Date;
}

export interface EmailPort {
  readonly name: string;
  isConfigured(): boolean;
  send(message: EmailMessage): Promise<SentEmail>;
}
