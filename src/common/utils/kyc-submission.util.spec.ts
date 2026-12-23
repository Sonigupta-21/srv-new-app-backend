import { applyKycSubmission } from './kyc-submission.util';
import { KYCStatus } from '../enums';
describe('KYC upload review', () => {
  it('timestamps a new photo and requests review for previously verified KYC', () => {
    const update: any = { aadharFrontImage: '/uploads/new.jpg' };
    applyKycSubmission(update, { kycStatus: KYCStatus.VERIFIED, aadharFrontImage: '/uploads/old.jpg' });
    expect(update).toMatchObject({ kycStatus: KYCStatus.PENDING, kycSubmittedAt: expect.any(Date), kycRejectionReason: null });
  });
  it('does not create a new submission for an unchanged photo or profile-only edit', () => {
    const same: any = { aadharFrontImage: '/uploads/old.jpg' }; applyKycSubmission(same, same);
    const name: any = { name: 'Corrected' }; applyKycSubmission(name);
    expect(same).not.toHaveProperty('kycSubmittedAt'); expect(name).not.toHaveProperty('kycSubmittedAt');
  });
  it('retains an explicit admin review decision', () => {
    const update = { panDocument: '/uploads/new.jpg', kycStatus: KYCStatus.VERIFIED };
    applyKycSubmission(update, { kycSubmittedAt: new Date() });
    expect(update).toMatchObject({ kycStatus: KYCStatus.VERIFIED, kycSubmittedAt: null });
  });
});
