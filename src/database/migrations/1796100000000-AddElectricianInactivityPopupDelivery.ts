import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddElectricianInactivityPopupDelivery1796100000000 implements MigrationInterface {
  name = 'AddElectricianInactivityPopupDelivery1796100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE IF NOT EXISTS "electrician_inactivity_reminder_deliveries" (
      "electricianId" text NOT NULL REFERENCES "electricians"("id") ON DELETE CASCADE,
      "cycleStartedAt" timestamptz NOT NULL,
      "milestone" varchar(12) NOT NULL,
      "deliveryDate" date NOT NULL,
      "shownAt" timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY ("electricianId", "cycleStartedAt", "milestone", "deliveryDate")
    )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS "electrician_inactivity_reminder_deliveries"');
  }
}
