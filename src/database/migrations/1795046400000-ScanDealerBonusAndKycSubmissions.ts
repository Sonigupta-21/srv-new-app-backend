import { MigrationInterface, QueryRunner } from 'typeorm';

export class ScanDealerBonusAndKycSubmissions1795046400000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['electricians', 'dealers']) {
      await queryRunner.query(`ALTER TABLE "${table}" ADD COLUMN "kycSubmittedAt" timestamptz`);
      await queryRunner.query(`CREATE INDEX "IDX_${table}_pending_kyc_upload" ON "${table}" ("kycSubmittedAt") WHERE "kycStatus" = 'pending' AND "kycSubmittedAt" IS NOT NULL`);
    }
    await queryRunner.query(`INSERT INTO "settings" ("key", "value", "description")
      VALUES ('dealerCommissionRate', '10', 'Dealer bonus percentage on associated electrician QR scans')
      ON CONFLICT ("key") DO UPDATE SET "value" = '10', "description" = EXCLUDED."description", "updatedAt" = now()`);
    await queryRunner.query(`CREATE UNIQUE INDEX "IDX_wallet_dealer_scan_commission" ON "wallet_transactions" ("userId", "referenceId")
      WHERE "source" = 'commission' AND "referenceType" = 'scan' AND "type" = 'credit'`);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX "IDX_wallet_dealer_scan_commission"');
    for (const table of ['electricians', 'dealers']) {
      await queryRunner.query(`DROP INDEX "IDX_${table}_pending_kyc_upload"`);
      await queryRunner.query(`ALTER TABLE "${table}" DROP COLUMN "kycSubmittedAt"`);
    }
    // Accrued bonuses and the configured rate are deliberately retained.
  }
}
