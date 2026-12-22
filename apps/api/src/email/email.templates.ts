// impeccable-disable overused-font: email clients only render web-safe system fonts
/**
 * Transactional email templates (M6-04). Every template is plain French copy
 * rendered to both text and email-safe HTML: table layout, inline styles, no
 * external images, no scripts. Values are escaped before interpolation.
 *
 * Templates never receive OTP codes: a code-ready email only says where to
 * read the code in the authenticated app, never the code itself.
 */

export const EMAIL_TEMPLATES = [
  'account-verify',
  'account-reset',
  'welcome',
  'top-up',
  'order-paid',
  'number-assigned',
  'code-ready',
  'no-code-refund',
  'rental-active',
  'rental-renewed',
  'renewal-soon',
  'payment-failed',
  'number-released',
  'documents-required',
  'provisioning-started',
  'provisioning-failed',
  'cancelled',
  'document-approved',
  'document-rejected',
  'ticket-reply',
  'invoice-issued',
] as const;

export type EmailTemplateName = (typeof EMAIL_TEMPLATES)[number];
export type EmailTemplateData = Record<string, string | undefined>;

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

interface Content {
  subject: string;
  title: string;
  intro: string;
  lines: string[];
  action?: { label: string; url: string };
  note?: string;
}

export function renderEmail(template: EmailTemplateName, data: EmailTemplateData): RenderedEmail {
  const content = buildContent(template, data);
  return {
    subject: content.subject,
    html: renderHtml(content),
    text: renderText(content),
  };
}

function buildContent(template: EmailTemplateName, data: EmailTemplateData): Content {
  const name = data.name?.trim() || 'Bonjour';
  switch (template) {
    case 'account-verify':
      return {
        subject: 'Confirmez votre adresse e-mail — VNumber',
        title: 'Confirmez votre adresse e-mail',
        intro: `${name}, confirmez votre adresse pour activer votre compte VNumber.`,
        lines: [],
        action: { label: 'Confirmer mon adresse', url: data.url ?? '' },
        note: `Ce lien expire dans ${data.expiry ?? '24 heures'}. Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail.`,
      };
    case 'account-reset':
      return {
        subject: 'Réinitialisez votre mot de passe — VNumber',
        title: 'Réinitialisez votre mot de passe',
        intro: `${name}, une demande de changement de mot de passe a été reçue pour votre compte.`,
        lines: [],
        action: { label: 'Choisir un nouveau mot de passe', url: data.url ?? '' },
        note: `Ce lien expire dans ${data.expiry ?? '1 heure'}. Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail.`,
      };
    case 'welcome':
      return {
        subject: 'Bienvenue chez VNumber',
        title: 'Votre compte est actif',
        intro: `${name}, votre adresse e-mail est confirmée. Vous pouvez dès maintenant recharger votre portefeuille et commander.`,
        lines: ['VNumber Instant : recevez un code SMS à usage unique.', 'VNumber Rent : louez un numéro et gardez-le au mois.'],
        note: 'Besoin d’aide ? Répondez à cet e-mail ou ouvrez un ticket depuis votre espace.',
      };
    case 'top-up':
      return {
        subject: `Recharge confirmée — ${data.currency ?? ''} ${data.amount ?? ''}`.trim(),
        title: 'Votre portefeuille est rechargé',
        intro: `${name}, votre recharge a bien été créditée.`,
        lines: [
          `Montant crédité : ${money(data.amount, data.currency)}`,
          ...(data.invoiceNumber ? [`Facture : ${data.invoiceNumber}`] : []),
        ],
        note: 'Le solde est disponible immédiatement dans votre espace.',
      };
    case 'order-paid':
      return {
        subject: `Paiement confirmé — ${data.orderNumber ?? ''}`.trim(),
        title: 'Paiement confirmé',
        intro: `${name}, votre commande est payée.`,
        lines: [
          `Commande : ${data.orderNumber ?? ''}`,
          `Montant : ${money(data.amount, data.currency)}`,
          ...(data.product ? [`Produit : ${data.product}`] : []),
        ],
        note: 'Nous préparons votre numéro. Vous recevrez un e-mail dès qu’il sera prêt.',
      };
    case 'number-assigned':
      return {
        subject: `Numéro attribué — ${data.orderNumber ?? ''}`.trim(),
        title: 'Votre numéro est attribué',
        intro: `${name}, un numéro a été attribué à votre commande.`,
        lines: [`Numéro : ${data.phoneE164 ?? ''}`, `Commande : ${data.orderNumber ?? ''}`],
        note: 'Le code SMS apparaîtra dans votre espace dès réception.',
      };
    case 'code-ready':
      return {
        subject: `Code SMS reçu — ${data.orderNumber ?? ''}`.trim(),
        title: 'Votre code SMS est arrivé',
        intro: `${name}, un code vient d’être reçu pour votre numéro temporaire.`,
        lines: [`Numéro : ${data.phoneE164 ?? ''}`, `Commande : ${data.orderNumber ?? ''}`],
        note: 'Pour protéger votre code, il n’est jamais envoyé par e-mail. Consultez-le dans votre espace VNumber, il y restera le temps nécessaire.',
      };
    case 'no-code-refund':
      return {
        subject: `Aucun code reçu — remboursement — ${data.orderNumber ?? ''}`.trim(),
        title: 'Aucun code reçu, montant recrédité',
        intro: `${name}, aucun code SMS n’est arrivé pour votre commande.`,
        lines: [
          `Commande : ${data.orderNumber ?? ''}`,
          `Montant recrédité : ${money(data.amount, data.currency)}`,
        ],
        note: 'Le montant est déjà disponible sur votre portefeuille. Aucune action n’est requise.',
      };
    case 'rental-active':
      return {
        subject: `Numéro activé — ${data.phoneE164 ?? ''}`.trim(),
        title: 'Votre numéro est actif',
        intro: `${name}, votre numéro loué est activé.`,
        lines: [
          `Numéro : ${data.phoneE164 ?? ''}`,
          ...(data.periodEnd ? [`Prochaine échéance : ${data.periodEnd}`] : []),
          ...(data.amount ? [`Montant : ${money(data.amount, data.currency)}`] : []),
        ],
        note: 'Vous pouvez gérer le numéro, suivre son échéance et l’annuler depuis votre espace.',
      };
    case 'rental-renewed':
      return {
        subject: `Location renouvelée — ${data.phoneE164 ?? ''}`.trim(),
        title: 'Votre location est renouvelée',
        intro: `${name}, votre numéro a été renouvelé pour une nouvelle période.`,
        lines: [
          `Numéro : ${data.phoneE164 ?? ''}`,
          ...(data.periodEnd ? [`Prochaine échéance : ${data.periodEnd}`] : []),
          ...(data.amount ? [`Montant : ${money(data.amount, data.currency)}`] : []),
        ],
        note: 'La facture correspondante est disponible dans votre espace.',
      };
    case 'renewal-soon':
      return {
        subject: `Renouvellement à venir — ${data.phoneE164 ?? ''}`.trim(),
        title: 'Renouvellement à venir',
        intro: `${name}, votre numéro va être renouvelé automatiquement.`,
        lines: [
          `Numéro : ${data.phoneE164 ?? ''}`,
          ...(data.periodEnd ? [`Date : ${data.periodEnd}`] : []),
          ...(data.amount ? [`Montant : ${money(data.amount, data.currency)}`] : []),
        ],
        note: 'Vérifiez votre solde pour éviter toute interruption.',
      };
    case 'payment-failed':
      return {
        subject: 'Renouvellement en attente — action requise',
        title: 'Le renouvellement n’a pas pu être prélevé',
        intro: `${name}, votre solde est insuffisant pour renouveler votre location.`,
        lines: [
          ...(data.phoneE164 ? [`Numéro : ${data.phoneE164}`] : []),
          ...(data.amount ? [`Montant requis : ${money(data.amount, data.currency)}`] : []),
          ...(data.periodEnd ? [`Échéance : ${data.periodEnd}`] : []),
        ],
        note: 'Rechargez votre portefeuille avant la fin du délai de grâce pour conserver votre numéro.',
      };
    case 'number-released':
      return {
        subject: `Numéro libéré — ${data.phoneE164 ?? ''}`.trim(),
        title: 'Votre numéro a été libéré',
        intro: `${name}, la location de votre numéro est terminée.`,
        lines: [
          ...(data.phoneE164 ? [`Numéro : ${data.phoneE164}`] : []),
          ...(data.effectiveAt ? [`Libéré le : ${data.effectiveAt}`] : []),
        ],
        note: 'Le numéro n’est plus réservé à votre compte. Vos factures restent disponibles dans votre espace.',
      };
    case 'documents-required':
      return {
        subject: 'Vérification requise pour activer votre numéro',
        title: 'Vérifiez vos documents',
        intro: `${name}, votre numéro sera activé après validation de vos documents.`,
        lines: [
          ...(data.orderNumber ? [`Commande : ${data.orderNumber}`] : []),
          ...(data.phoneE164 ? [`Numéro : ${data.phoneE164}`] : []),
        ],
        note: 'Importez vos pièces depuis votre espace. Elles sont chiffrées et visibles uniquement par l’équipe de vérification.',
      };
    case 'provisioning-started':
      return {
        subject: 'Activation en cours — VNumber',
        title: 'Votre numéro est en cours d’activation',
        intro: `${name}, nous préparons votre numéro.`,
        lines: [
          ...(data.orderNumber ? [`Commande : ${data.orderNumber}`] : []),
          ...(data.phoneE164 ? [`Numéro : ${data.phoneE164}`] : []),
        ],
        note: 'Aucune action n’est requise. Vous recevrez un e-mail dès que le numéro sera actif.',
      };
    case 'provisioning-failed':
      return {
        subject: 'Activation interrompue — VNumber',
        title: 'L’activation n’a pas abouti',
        intro: `${name}, nous n’avons pas pu activer votre numéro.`,
        lines: [
          ...(data.orderNumber ? [`Commande : ${data.orderNumber}`] : []),
          ...(data.reason ? [`Motif : ${data.reason}`] : []),
        ],
        note: 'Notre équipe peut relancer l’activation sans nouveau paiement. Aucune action n’est requise de votre part.',
      };
    case 'cancelled':
      return {
        subject: 'Votre demande d’annulation est enregistrée',
        title: 'Annulation enregistrée',
        intro: `${name}, votre demande a bien été prise en compte.`,
        lines: [
          ...(data.reference ? [`Référence : ${data.reference}`] : []),
          ...(data.effectiveAt ? [`Effet le : ${data.effectiveAt}`] : []),
        ],
        note: 'Aucun nouveau prélèvement ne sera effectué après cette date. Les factures déjà émises restent disponibles.',
      };
    case 'document-approved':
      return {
        subject: 'Vos documents sont validés — VNumber',
        title: 'Vérification terminée',
        intro: `${name}, vos documents ont été validés.`,
        lines: data.documentType ? [`Document : ${data.documentType}`] : [],
        note: 'La vérification n’est plus un frein : votre location peut être activée ou renouvelée normalement.',
      };
    case 'document-rejected':
      return {
        subject: 'Un document doit être remplacé — VNumber',
        title: 'Document rejeté',
        intro: `${name}, un document n’a pas pu être validé.`,
        lines: [
          ...(data.documentType ? [`Document : ${data.documentType}`] : []),
          ...(data.reason ? [`Motif : ${data.reason}`] : []),
        ],
        note: 'Importez un nouveau document depuis votre espace. Le motif n’est jamais partagé avec un tiers.',
      };
    case 'ticket-reply':
      return {
        subject: `Réponse à votre ticket${data.ticketReference ? ` ${data.ticketReference}` : ''} — VNumber`,
        title: 'Votre ticket a une réponse',
        intro: `${name}, notre équipe a répondu à votre demande.`,
        lines: [
          ...(data.ticketReference ? [`Ticket : ${data.ticketReference}`] : []),
          ...(data.excerpt ? [`Réponse : ${data.excerpt}`] : []),
        ],
        action: data.url ? { label: 'Lire la réponse', url: data.url } : undefined,
        note: 'Pour votre sécurité, ne répondez pas avec des mots de passe ou des codes SMS.',
      };
    case 'invoice-issued':
      return {
        subject: `Votre facture ${data.invoiceNumber ?? ''}`.trim(),
        title: 'Votre facture est disponible',
        intro: `${name}, une facture vient d’être émise pour votre compte.`,
        lines: [
          `Facture : ${data.invoiceNumber ?? ''}`,
          `Montant : ${money(data.amount ?? data.total, data.currency)}`,
        ],
        action: data.url ? { label: 'Ouvrir la facture', url: data.url } : undefined,
        note: 'La facture et sa version PDF restent accessibles à tout moment dans votre espace.',
      };
  }
}

function money(amount: string | undefined, currency: string | undefined): string {
  if (!amount) return '—';
  return currency ? `${amount} ${currency}` : amount;
}

function renderText(content: Content): string {
  const parts = [content.title, '', content.intro];
  if (content.lines.length) parts.push('', ...content.lines);
  if (content.action) parts.push('', `${content.action.label} : ${content.action.url}`);
  if (content.note) parts.push('', content.note);
  parts.push('', 'VNumber', 'Ce message vous est adressé personnellement. Ne le transférez pas.');
  return parts.join('\n');
}

function renderHtml(content: Content): string {
  const lines = content.lines.filter((line) => line.length > 0);
  return [
    '<!doctype html><html lang="fr"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="color-scheme" content="light">',
    '<title>', escapeHtml(content.subject), '</title></head>',
    '<body style="margin:0;padding:0;background:#f4f7f4;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f4f7f4;padding:24px 12px;">',
    '<tr><td align="center">',
    '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #e1e7e1;border-radius:12px;">',
    '<tr><td style="padding:24px 28px 0;font-family:Arial,Helvetica,sans-serif;">',
    '<span style="display:inline-block;border-radius:50%;background:#0d7d68;color:#ffffff;font-size:13px;font-weight:700;line-height:28px;text-align:center;width:28px;height:28px;">V</span>',
    '<span style="margin-left:8px;color:#102137;font-size:13px;font-weight:700;letter-spacing:2px;">VNUMBER</span>',
    '</td></tr>',
    '<tr><td style="padding:16px 28px 0;font-family:Arial,Helvetica,sans-serif;color:#102137;">',
    '<h1 style="margin:0;font-size:22px;line-height:1.3;">', escapeHtml(content.title), '</h1>',
    '<p style="margin:12px 0 0;font-size:15px;line-height:1.6;color:#40504a;">', escapeHtml(content.intro), '</p>',
    lines.length
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0 0;background:#f8fbf9;border:1px solid #e6ede7;border-radius:8px;"><tr><td style="padding:14px 16px;font-family:Arial,Helvetica,sans-serif;color:#102137;font-size:14px;line-height:1.7;">${lines.map((line) => `<div>${escapeHtml(line)}</div>`).join('')}</td></tr></table>`
      : '',
    content.action
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 0;"><tr><td style="border-radius:8px;background:#0d7d68;"><a href="${escapeHtml(content.action.url)}" style="display:inline-block;padding:12px 20px;font-family:Arial,Helvetica,sans-serif;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;">${escapeHtml(content.action.label)}</a></td></tr></table>`
      : '',
    content.note
      ? `<p style="margin:20px 0 0;font-size:12px;line-height:1.6;color:#6b7a72;">${escapeHtml(content.note)}</p>`
      : '',
    '</td></tr>',
    '<tr><td style="padding:24px 28px 28px;font-family:Arial,Helvetica,sans-serif;color:#8a958e;font-size:11px;line-height:1.6;border-top:1px solid #edf1ed;margin-top:24px;">',
    'VNumber — Ce message vous est adressé personnellement. Ne le transférez pas et ne partagez jamais un code SMS.',
    '</td></tr>',
    '</table></td></tr></table></body></html>',
  ].join('');
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!);
}
