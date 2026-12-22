import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { type VerificationCase, type CustomerDocument } from '../generated/prisma/client.js';

/**
 * Document types accepted in a verification checklist. This is the VNumber
 * internal requirement (D-007): whenever a selected DIDWW DID group requires
 * registration, the customer must provide one identity document and one
 * address proof. The list is stored on each case so future provider-specific
 * checklists can differ without a schema change.
 */
export const KYC_DOCUMENT_TYPES = ['IDENTITY', 'ADDRESS_PROOF'] as const;
export type KycDocumentType = (typeof KYC_DOCUMENT_TYPES)[number];

export const KYC_PROVIDER_NAME = 'DIDWW';

export interface CaseSummary {
  id: string;
  status: string;
  countryCode: string;
  providerName: string;
  requiredDocumentTypes: string[];
  checklist: Array<{ documentType: string; approved: boolean; pending: boolean; rejectionReason: string | null }>;
  createdAt: Date;
  decidedAt: Date | null;
}

/**
 * Single source of truth for the KYC gate consumed by M5-07 rental
 * provisioning: activation is refused unless the selected number's DID group
 * does not require registration, or the customer owns an APPROVED case
 * covering every required document type.
 */
@Injectable()
export class KycService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Requirement lookup for one catalog number. Never creates anything: when
   * the DID group does not require registration, no document is requested and
   * the frontend shows no KYC at all.
   */
  async requirements(customerId: string, providerNumberId: string): Promise<{ required: boolean; case: CaseSummary | null }> {
    const providerNumber = await this.prisma.providerNumber.findUnique({
      where: { id: providerNumberId },
      select: { registrationRequired: true, countryCode: true, availability: true },
    });
    if (!providerNumber) throw new NotFoundException('Numéro introuvable.');
    if (!providerNumber.registrationRequired) return { required: false, case: null };

    const existing = await this.prisma.verificationCase.findUnique({
      where: { customerId_countryCode_providerName: { customerId, countryCode: providerNumber.countryCode, providerName: KYC_PROVIDER_NAME } },
      include: { documents: { orderBy: { createdAt: 'desc' } } },
    });
    return { required: true, case: existing ? toCaseSummary(existing) : null };
  }

  /** Get-or-create the open case for a registration-required number. */
  async openCase(customerId: string, providerNumberId: string): Promise<CaseSummary> {
    const providerNumber = await this.prisma.providerNumber.findUnique({
      where: { id: providerNumberId },
      select: { registrationRequired: true, countryCode: true, availability: true },
    });
    if (!providerNumber) throw new NotFoundException('Numéro introuvable.');
    if (!providerNumber.registrationRequired) {
      throw new BadRequestException('Aucune vérification d’identité n’est requise pour ce numéro.');
    }

    const existing = await this.prisma.verificationCase.findUnique({
      where: { customerId_countryCode_providerName: { customerId, countryCode: providerNumber.countryCode, providerName: KYC_PROVIDER_NAME } },
      include: { documents: { orderBy: { createdAt: 'desc' } } },
    });
    if (existing && existing.status === 'APPROVED') return toCaseSummary(existing);

    const created = await this.prisma.verificationCase.upsert({
      where: { customerId_countryCode_providerName: { customerId, countryCode: providerNumber.countryCode, providerName: KYC_PROVIDER_NAME } },
      create: {
        customerId,
        countryCode: providerNumber.countryCode,
        providerName: KYC_PROVIDER_NAME,
        requiredDocumentTypes: [...KYC_DOCUMENT_TYPES],
      },
      update: {},
      include: { documents: { orderBy: { createdAt: 'desc' } } },
    });
    return toCaseSummary(created);
  }

  /** All verification cases of the caller's workspace, newest first. */
  async listCases(customerId: string): Promise<CaseSummary[]> {
    const cases = await this.prisma.verificationCase.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      include: { documents: { orderBy: { createdAt: 'desc' } } },
    });
    return cases.map(toCaseSummary);
  }

  /**
   * KYC gate. True when the provider number needs no registration, or when the
   * matching case exists and every required document type has an APPROVED
   * document. Missing case, pending or rejected documents all return false.
   */
  async isSatisfied(customerId: string, providerNumberId: string): Promise<boolean> {
    const providerNumber = await this.prisma.providerNumber.findUnique({
      where: { id: providerNumberId },
      select: { registrationRequired: true, countryCode: true },
    });
    if (!providerNumber || !providerNumber.registrationRequired) return true;

    const existing = await this.prisma.verificationCase.findUnique({
      where: { customerId_countryCode_providerName: { customerId, countryCode: providerNumber.countryCode, providerName: KYC_PROVIDER_NAME } },
      include: { documents: { where: { status: 'APPROVED' }, select: { documentType: true } } },
    });
    if (!existing || existing.status !== 'APPROVED') return false;
    const approvedTypes = new Set(existing.documents.map((doc) => doc.documentType));
    return existing.requiredDocumentTypes.every((type) => approvedTypes.has(type));
  }
}

export function toCaseSummary(
  verificationCase: VerificationCase & { documents: CustomerDocument[] },
): CaseSummary {
  const latestByType = new Map<string, CustomerDocument>();
  for (const doc of verificationCase.documents) {
    if (!latestByType.has(doc.documentType)) latestByType.set(doc.documentType, doc);
  }
  return {
    id: verificationCase.id,
    status: verificationCase.status,
    countryCode: verificationCase.countryCode,
    providerName: verificationCase.providerName,
    requiredDocumentTypes: verificationCase.requiredDocumentTypes,
    checklist: verificationCase.requiredDocumentTypes.map((type) => {
      const docs = verificationCase.documents.filter((doc) => doc.documentType === type);
      return {
        documentType: type,
        approved: docs.some((doc) => doc.status === 'APPROVED'),
        pending: docs.some((doc) => doc.status === 'PENDING'),
        rejectionReason: docs.find((doc) => doc.status === 'REJECTED')?.rejectionReason ?? null,
      };
    }),
    createdAt: verificationCase.createdAt,
    decidedAt: verificationCase.decidedAt,
  };
}
