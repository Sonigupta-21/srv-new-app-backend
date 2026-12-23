import { MigrationInterface, QueryRunner } from 'typeorm';

export class CustomerKycSubmissions1795046600000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "app_users" ADD COLUMN "kycSubmittedAt" timestamptz');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "app_users" DROP COLUMN "kycSubmittedAt"');
  }
}
