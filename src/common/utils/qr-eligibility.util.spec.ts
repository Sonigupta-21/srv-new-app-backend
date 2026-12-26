import { isQrRedeemable } from './qr-eligibility.util';

describe('isQrRedeemable', () => {
  it('allows a pending migrated QR whose historical product is archived', () => {
    expect(isQrRedeemable({
      isActive: true,
      legacyId: '123',
      product: { isActive: false },
    })).toBe(true);
  });

  it('allows an issued QR after its product is hidden from the catalogue', () => {
    expect(isQrRedeemable({
      isActive: true,
      legacyId: null,
      product: { isActive: false },
    })).toBe(true);
  });

  it.each([
    { sku: 'SRV-WELCOME', name: 'Welcome to SRV' },
    { sku: 'SRV-ADJUST', name: 'Adjust Points' },
  ])('allows a new QR for hidden system reward product $sku', (product) => {
    expect(isQrRedeemable({
      isActive: true,
      legacyId: null,
      product: { ...product, isActive: false },
    })).toBe(true);
  });

  it('rejects a missing QR or missing product', () => {
    expect(isQrRedeemable(null)).toBe(false);
    expect(isQrRedeemable({ isActive: true, product: null })).toBe(false);
  });

  it('does not allow an inactive QR', () => {
    expect(isQrRedeemable({
      isActive: false,
      legacyId: '123',
      product: { isActive: true },
    })).toBe(false);
  });
});
