type QrEligibilityRecord = {
  isActive?: boolean | null;
  legacyId?: string | number | null;
  product?: {
    isActive?: boolean | null;
    sku?: string | null;
    name?: string | null;
  } | null;
};

/**
 * Applies to every issued product QR, including legacy products and codes created
 * after migration (without legacyId). Catalogue visibility never revokes a QR.
 * Only the QR's own active flag controls revocation; reuse is checked by the scan transaction.
 */
export function isQrRedeemable(qr?: QrEligibilityRecord | null): boolean {
  return Boolean(qr?.isActive && qr.product);
}
