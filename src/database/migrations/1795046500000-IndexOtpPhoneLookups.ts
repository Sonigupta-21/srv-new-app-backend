import { MigrationInterface, QueryRunner } from 'typeorm';

export class IndexOtpPhoneLookups1795046500000 implements MigrationInterface {
  async up(queryRunner: Pick<QueryRunner, 'query'>): Promise<void> {
    for (const table of ['dealers', 'electricians', 'app_users', 'counterboys']) {
      await queryRunner.query(`
        CREATE INDEX IF NOT EXISTS "IDX_${table}_otp_phone_normalized" ON "${table}"
        (regexp_replace(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), '^0+', ''))
      `);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['dealers', 'electricians', 'app_users', 'counterboys']) {
      await queryRunner.query(`DROP INDEX IF EXISTS "IDX_${table}_otp_phone_normalized"`);
    }
  }
}
