import { MigrationInterface, QueryRunner } from 'typeorm';

export class ExpandBundledLauncherIcons1794900000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "app_icons" ("id", "name", "imageUrl", "nativeKey", "isActive", "displayOrder", "createdAt", "updatedAt")
      VALUES
        ('00000000-0000-4000-8000-000000000004', 'Independence Day', '/app-icons/independence-day.png', 'independence-day', false, 30, now(), now()),
        ('00000000-0000-4000-8000-000000000005', 'Holi', '/app-icons/holi.png', 'holi', false, 40, now(), now()),
        ('00000000-0000-4000-8000-000000000006', 'Dussehra', '/app-icons/dussehra.png', 'dussehra', false, 50, now(), now()),
        ('00000000-0000-4000-8000-000000000007', 'Navratri', '/app-icons/navratri.png', 'navratri', false, 60, now(), now()),
        ('00000000-0000-4000-8000-000000000008', 'Eid', '/app-icons/eid.png', 'eid', false, 70, now(), now()),
        ('00000000-0000-4000-8000-000000000009', 'Christmas', '/app-icons/christmas.png', 'christmas', false, 80, now(), now()),
        ('00000000-0000-4000-8000-000000000010', 'Gurpurab', '/app-icons/gurpurab.png', 'gurpurab', false, 90, now(), now()),
        ('00000000-0000-4000-8000-000000000011', 'Raksha Bandhan', '/app-icons/raksha-bandhan.png', 'raksha-bandhan', false, 100, now(), now()),
        ('00000000-0000-4000-8000-000000000012', 'Janmashtami', '/app-icons/janmashtami.png', 'janmashtami', false, 110, now(), now()),
        ('00000000-0000-4000-8000-000000000013', 'Ganesh Chaturthi', '/app-icons/ganesh-chaturthi.png', 'ganesh-chaturthi', false, 120, now(), now()),
        ('00000000-0000-4000-8000-000000000014', 'Pongal', '/app-icons/pongal.png', 'pongal', false, 130, now(), now()),
        ('00000000-0000-4000-8000-000000000015', 'Onam', '/app-icons/onam.png', 'onam', false, 140, now(), now()),
        ('00000000-0000-4000-8000-000000000016', 'Baisakhi', '/app-icons/baisakhi.png', 'baisakhi', false, 150, now(), now()),
        ('00000000-0000-4000-8000-000000000017', 'New Year', '/app-icons/new-year.png', 'new-year', false, 160, now(), now())
      ON CONFLICT ("nativeKey") WHERE "nativeKey" IS NOT NULL DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "app_icons" WHERE "nativeKey" IN ('independence-day', 'holi', 'dussehra', 'navratri', 'eid', 'christmas', 'gurpurab', 'raksha-bandhan', 'janmashtami', 'ganesh-chaturthi', 'pongal', 'onam', 'baisakhi', 'new-year')`);
  }
}
