import { KYCStatus } from '../enums';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

export const kycDocumentFields = ['aadharFrontImage', 'panDocument', 'gstDocument'] as const;

export function hasNewKycDocument(data: Record<string, any>, current: Record<string, any>) {
  return kycDocumentFields.some(key => {
    const value = typeof data[key] === 'string' ? data[key].trim() : '';
    const previous = typeof current[key] === 'string' ? current[key].trim() : '';
    return value !== '' && value !== previous;
  });
}

export function filterKycReview<T extends ObjectLiteral>(query: SelectQueryBuilder<T>) {
  const account = query.alias;
  const documents = kycDocumentFields.map(field => `NULLIF(BTRIM(${account}.${field}), '') IS NOT NULL`);
  return query
    .andWhere(`${account}.kycStatus = :reviewKycStatus`, { reviewKycStatus: KYCStatus.PENDING })
    .andWhere(`${account}.kycSubmittedAt IS NOT NULL`)
    .andWhere(`(${documents.join(' OR ')})`);
}

export function applyKycSubmission(data: Record<string, any>, current: Record<string, any> = {}) {
  if (data.kycStatus && data.kycStatus !== KYCStatus.PENDING) {
    if (current.kycSubmittedAt) data.kycSubmittedAt = null;
    return;
  }
  if (!hasNewKycDocument(data, current)) return;
  data.kycSubmittedAt = new Date();
  if (!data.kycStatus) {
    data.kycStatus = KYCStatus.PENDING;
    data.kycRejectionReason = null;
  }
}
