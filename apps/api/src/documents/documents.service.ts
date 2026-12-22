import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional, PayloadTooLargeException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AuthContext } from '../auth/auth.types.js';
import { STORAGE_PORT } from '../integrations/ports/tokens.js';
import type { StoragePort } from '../integrations/ports/storage.port.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma, type CustomerDocument, type VerificationCase } from '../generated/prisma/client.js';
import { emitNotification, NotificationsService } from '../notifications/notifications.service.js';
import { decryptDocument, DOCUMENT_ENCRYPTION_VERSION, encryptDocument } from './document.crypto.js';

const WRITE_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);
const READ_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const ALLOWED_DOCUMENT_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'application/pdf']);

const MIME_SIGNATURES: Array<{ mime: string; test: (bytes: Uint8Array) => boolean }> = [
  { mime: 'image/jpeg', test: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', test: (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { mime: 'application/pdf', test: (b) => b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 },
];

export interface UploadedFileInfo {
  originalname?: string;
  mimetype?: string;
  size: number;
  buffer: Buffer;
}

export interface DocumentView {
  id: string;
  caseId: string | null;
  documentType: string;
  status: string;
  mimeType: string | null;
  sizeBytes: number | null;
  rejectionReason: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
}

export interface StoredDocument {
  document: DocumentView;
  caseStatus: string;
}

/**
 * Customer document lifecycle: encrypted upload, owner-only retrieval, admin
 * review. Every stored byte is AES-256-GCM encrypted before it reaches the
 * storage adapter; only metadata, checksum and status live in the database.
 */
@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async upload(auth: AuthContext, caseId: string, documentType: string, file: UploadedFileInfo, ipAddress: string | undefined): Promise<StoredDocument> {
    const customerId = requireCustomerId(auth);
    if (!caseId) throw new BadRequestException('Dossier de vérification manquant.');
    if (!documentType) throw new BadRequestException('Type de document manquant.');
    if (!file || file.buffer.length === 0) throw new BadRequestException('Fichier manquant.');
    if (file.size > MAX_DOCUMENT_BYTES) throw new PayloadTooLargeException('Le fichier dépasse la taille maximale de 10 Mo.');

    const verificationCase = await this.ownedCase(customerId, caseId);
    if (verificationCase.status === 'APPROVED') {
      throw new ConflictException('Ce dossier de vérification est déjà approuvé.');
    }
    if (!verificationCase.requiredDocumentTypes.includes(documentType)) {
      throw new BadRequestException('Type de document non requis pour ce dossier.');
    }

    const existingForType = await this.prisma.customerDocument.findMany({
      where: { caseId, documentType },
      select: { status: true },
    });
    if (existingForType.some((doc) => doc.status === 'APPROVED')) {
      throw new ConflictException('Un document de ce type a déjà été approuvé.');
    }
    if (existingForType.some((doc) => doc.status === 'PENDING')) {
      throw new ConflictException('Un document de ce type est déjà en cours de vérification.');
    }

    const declaredMime = file.mimetype ?? '';
    if (!ALLOWED_DOCUMENT_MIME_TYPES.has(declaredMime)) {
      throw new BadRequestException('Format non accepté. Formats acceptés : JPEG, PNG ou PDF.');
    }
    if (!sniffMime(file.buffer)) {
      throw new BadRequestException('Le contenu du fichier ne correspond pas au format déclaré.');
    }

    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const encrypted = encryptDocument(file.buffer);

    const created = await this.prisma.customerDocument.create({
      data: {
        customerId,
        countryCode: verificationCase.countryCode,
        documentType,
        storageKey: `documents/${customerId}/${verificationCase.id}/${Date.now().toString(36)}`,
        storageDriver: this.storage.name,
        mimeType: declaredMime,
        sizeBytes: file.size,
        checksum,
        encryptionVersion: DOCUMENT_ENCRYPTION_VERSION,
        status: 'PENDING',
        caseId,
      },
    });

    try {
      await this.storage.put({
        key: created.storageKey,
        body: encrypted,
        contentType: 'application/octet-stream',
        metadata: { documentId: created.id },
      });
    } catch (error) {
      await this.prisma.customerDocument.delete({ where: { id: created.id } }).catch(() => undefined);
      throw error;
    }

    await this.prisma.auditLog.create({
      data: {
        customerId,
        actorId: auth.userId,
        action: 'document.uploaded',
        targetType: 'CustomerDocument',
        targetId: created.id,
        metadata: { caseId, documentType, sizeBytes: file.size, mimeType: declaredMime },
        ipAddress: ipAddress ?? null,
      },
    });

    return { document: toDocumentView(created), caseStatus: verificationCase.status };
  }

  async listMine(auth: AuthContext): Promise<DocumentView[]> {
    const customerId = requireCustomerId(auth);
    const docs = await this.prisma.customerDocument.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
    });
    return docs.map(toDocumentView);
  }

  /** Owner-only download. A document from another tenant is a 404, never a 403. */
  async downloadForCustomer(auth: AuthContext, documentId: string, ipAddress: string | undefined): Promise<DecryptedDocument> {
    const customerId = requireCustomerId(auth);
    const doc = await this.prisma.customerDocument.findUnique({ where: { id: documentId } });
    if (!doc || doc.customerId !== customerId) throw new NotFoundException('Document introuvable.');
    return this.decryptAndAudit(doc, auth.userId, ipAddress);
  }

  async adminList(auth: AuthContext, filters: { status?: string; caseId?: string }): Promise<Array<DocumentView & { customerId: string; countryCode: string }>> {
    assertRole(auth, READ_ROLES);
    const where: { status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED'; caseId?: string } = {};
    if (filters.status) {
      if (!['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED'].includes(filters.status)) {
        throw new BadRequestException('Statut de document invalide.');
      }
      where.status = filters.status as 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED';
    }
    if (filters.caseId) where.caseId = filters.caseId;
    const docs = await this.prisma.customerDocument.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 });
    return docs.map((doc) => ({ ...toDocumentView(doc), customerId: doc.customerId, countryCode: doc.countryCode }));
  }

  async adminDownload(auth: AuthContext, documentId: string, ipAddress: string | undefined): Promise<DecryptedDocument & { customerId: string }> {
    assertRole(auth, READ_ROLES);
    const doc = await this.prisma.customerDocument.findUnique({ where: { id: documentId } });
    if (!doc) throw new NotFoundException('Document introuvable.');
    const decrypted = await this.decryptAndAudit(doc, auth.userId, ipAddress);
    return { ...decrypted, customerId: doc.customerId };
  }

  async adminApprove(auth: AuthContext, documentId: string, ipAddress: string | undefined): Promise<StoredDocument> {
    assertRole(auth, WRITE_ROLES);
    const doc = await this.prisma.customerDocument.findUnique({ where: { id: documentId } });
    if (!doc) throw new NotFoundException('Document introuvable.');
    if (doc.status === 'APPROVED') throw new ConflictException('Ce document est déjà approuvé.');

    const approved = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.customerDocument.update({
        where: { id: doc.id },
        data: { status: 'APPROVED', reviewedById: auth.userId, reviewedAt: new Date(), rejectionReason: null },
      });
      const caseStatus = await this.recomputeCaseStatus(tx, doc.caseId, auth.userId);
      await tx.auditLog.create({
        data: {
          customerId: doc.customerId,
          actorId: auth.userId,
          action: 'document.approved',
          targetType: 'CustomerDocument',
          targetId: doc.id,
          metadata: { caseId: doc.caseId, documentType: doc.documentType, caseStatus },
          ipAddress: ipAddress ?? null,
        },
      });
      await emitNotification(this.notifications, tx, {
        customerId: doc.customerId,
        kind: 'DOCUMENT_APPROVED',
        title: 'Document validé',
        body: `Votre document « ${doc.documentType} » a été validé.`,
        email: {
          template: 'document-approved',
          data: { documentType: doc.documentType },
        },
      });
      return { updated, caseStatus };
    });

    return { document: toDocumentView(approved.updated), caseStatus: approved.caseStatus };
  }

  async adminReject(auth: AuthContext, documentId: string, reason: string, ipAddress: string | undefined): Promise<StoredDocument> {
    assertRole(auth, WRITE_ROLES);
    const trimmed = typeof reason === 'string' ? reason.trim() : '';
    if (trimmed.length < 5 || trimmed.length > 500) {
      throw new BadRequestException('Le motif de rejet est obligatoire (5 à 500 caractères).');
    }
    const doc = await this.prisma.customerDocument.findUnique({ where: { id: documentId } });
    if (!doc) throw new NotFoundException('Document introuvable.');
    if (doc.status === 'REJECTED') throw new ConflictException('Ce document est déjà rejeté.');

    const rejected = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.customerDocument.update({
        where: { id: doc.id },
        data: { status: 'REJECTED', reviewedById: auth.userId, reviewedAt: new Date(), rejectionReason: trimmed },
      });
      const caseStatus = await this.recomputeCaseStatus(tx, doc.caseId, auth.userId);
      await tx.auditLog.create({
        data: {
          customerId: doc.customerId,
          actorId: auth.userId,
          action: 'document.rejected',
          targetType: 'CustomerDocument',
          targetId: doc.id,
          metadata: { caseId: doc.caseId, documentType: doc.documentType, caseStatus },
          ipAddress: ipAddress ?? null,
        },
      });
      await emitNotification(this.notifications, tx, {
        customerId: doc.customerId,
        kind: 'DOCUMENT_REJECTED',
        title: 'Document à remplacer',
        body: `Votre document « ${doc.documentType} » n’a pas été validé. Motif : ${trimmed}`,
        email: {
          template: 'document-rejected',
          data: { documentType: doc.documentType, reason: trimmed },
        },
      });
      return { updated, caseStatus };
    });

    return { document: toDocumentView(rejected.updated), caseStatus: rejected.caseStatus };
  }

  /**
   * Case status is derived, never manual: APPROVED once every required
   * document type has at least one APPROVED document; otherwise PENDING.
   */
  private async recomputeCaseStatus(
    tx: Prisma.TransactionClient,
    caseId: string | null,
    decidedById: string,
  ): Promise<string> {
    if (!caseId) return 'PENDING';
    const verificationCase = await tx.verificationCase.findUnique({
      where: { id: caseId },
      include: { documents: { select: { documentType: true, status: true } } },
    });
    if (!verificationCase) return 'PENDING';
    const approvedTypes = new Set(verificationCase.documents.filter((doc) => doc.status === 'APPROVED').map((doc) => doc.documentType));
    const allApproved = verificationCase.requiredDocumentTypes.every((type: string) => approvedTypes.has(type));
    const nextStatus = allApproved ? 'APPROVED' : 'PENDING';
    if (verificationCase.status !== nextStatus) {
      await tx.verificationCase.update({
        where: { id: caseId },
        data: { status: nextStatus, decidedById, decidedAt: allApproved ? new Date() : null },
      });
    }
    return nextStatus;
  }

  private async ownedCase(customerId: string, caseId: string): Promise<VerificationCase> {
    const verificationCase = await this.prisma.verificationCase.findUnique({ where: { id: caseId } });
    if (!verificationCase || verificationCase.customerId !== customerId) throw new NotFoundException('Dossier de vérification introuvable.');
    return verificationCase;
  }

  private async decryptAndAudit(doc: CustomerDocument, actorId: string, ipAddress: string | undefined): Promise<DecryptedDocument> {
    const stored = await this.storage.get(doc.storageKey);
    const content = decryptDocument(stored);
    const integrity = doc.checksum ? createHash('sha256').update(content).digest('hex') === doc.checksum : true;
    if (!integrity) throw new Error('Document checksum mismatch');
    await this.prisma.auditLog.create({
      data: {
        customerId: doc.customerId,
        actorId,
        action: 'document.downloaded',
        targetType: 'CustomerDocument',
        targetId: doc.id,
        metadata: { storageKey: doc.storageKey },
        ipAddress: ipAddress ?? null,
      },
    });
    return { content, mimeType: doc.mimeType ?? 'application/octet-stream', sizeBytes: content.length, documentType: doc.documentType, status: doc.status };
  }
}

export interface DecryptedDocument {
  content: Buffer;
  mimeType: string;
  sizeBytes: number;
  documentType: string;
  status: string;
}

function sniffMime(bytes: Uint8Array): boolean {
  return MIME_SIGNATURES.some((signature) => signature.test(bytes));
}

export function toDocumentView(doc: CustomerDocument): DocumentView {
  return {
    id: doc.id,
    caseId: doc.caseId,
    documentType: doc.documentType,
    status: doc.status,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    rejectionReason: doc.rejectionReason,
    reviewedAt: doc.reviewedAt,
    createdAt: doc.createdAt,
  };
}

function requireCustomerId(auth: AuthContext): string {
  if (!auth.customerId) throw new ForbiddenException('Sélectionnez un espace client actif.');
  return auth.customerId;
}

function assertRole(auth: AuthContext, allowed: Set<string>): void {
  if (!auth.globalRoles.some((role) => allowed.has(role))) {
    throw new ForbiddenException('Accès réservé aux administrateurs.');
  }
}
