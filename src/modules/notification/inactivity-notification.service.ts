import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Notification } from '../../database/entities/notification.entity';
import { NotificationService } from './notification.service';

type InactivityCandidate = {
  id: string;
  name: string;
  daysSinceScan: number;
};

@Injectable()
export class InactivityNotificationService {
  private readonly logger = new Logger(InactivityNotificationService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly notificationService: NotificationService,
    @InjectRepository(Notification)
    private readonly notificationRepository: Repository<Notification>,
  ) {}

  async sendDailyInactivityNotifications() {
    try {
      const candidates = await this.dataSource.query<InactivityCandidate[]>(`
        SELECT
          e.id,
          e.name,
          (
            (now() AT TIME ZONE 'Asia/Kolkata')::date -
            (COALESCE(MAX(s."scannedAt"), e."firstAppLoginAt") AT TIME ZONE 'Asia/Kolkata')::date
          )::int AS "daysSinceScan"
        FROM "electricians" e
        LEFT JOIN "scans" s
          ON s."userId" = e.id::text
         AND s."role" = 'electrician'
        WHERE e.status <> 'suspended'
          AND (e."appInstalled" = true OR e."firstAppLoginAt" IS NOT NULL)
        GROUP BY e.id, e.name, e."firstAppLoginAt"
        HAVING (
          (now() AT TIME ZONE 'Asia/Kolkata')::date -
          (COALESCE(MAX(s."scannedAt"), e."firstAppLoginAt") AT TIME ZONE 'Asia/Kolkata')::date
        )::int IN (23, 29, 30)
      `);

      for (const candidate of candidates) {
        const stage = Number(candidate.daysSinceScan);
        const content = this.getMessage(stage, candidate.name);
        if (!content || await this.wasSentToday(candidate.id, content.title)) continue;

        const notification = await this.notificationService.create({
          title: content.title,
          message: content.message,
          targetUserIds: [candidate.id],
        }, null as unknown as string);
        await this.notificationService.send(notification.id);
      }
    } catch (error) {
      this.logger.error('Failed to send daily inactivity notifications', error);
    }
  }

  async ensureInactiveNotification(userId: string) {
    const rows = await this.dataSource.query<Array<InactivityCandidate & { status: string }>>(`
      SELECT
        e.id,
        e.name,
        e.status,
        (
          (now() AT TIME ZONE 'Asia/Kolkata')::date -
          (COALESCE(
            (SELECT MAX(s."scannedAt") FROM "scans" s
              WHERE s."userId" = e.id::text AND s."role" = 'electrician'),
            e."firstAppLoginAt"
          ) AT TIME ZONE 'Asia/Kolkata')::date
        )::int AS "daysSinceScan"
      FROM "electricians" e
      WHERE e.id = $1
        AND e.status <> 'suspended'
        AND (e."appInstalled" = true OR e."firstAppLoginAt" IS NOT NULL)
    `, [userId]);

    const candidate = rows[0];
    const daysSinceScan = Number(candidate?.daysSinceScan ?? 0);
    if (!candidate || daysSinceScan < 23) return false;

    const stage = daysSinceScan >= 30 ? 30 : daysSinceScan === 29 ? 29 : 23;
    const content = this.getMessage(stage, candidate.name);
    if (!content) return false;

    const alreadySent = stage === 30
      ? await this.wasSentToday(candidate.id, content.title)
      : await this.wasEverSent(candidate.id, content.title);
    if (alreadySent) return false;

    const notification = await this.notificationService.create({
      title: content.title,
      message: content.message,
      targetUserIds: [candidate.id],
    }, null as unknown as string);
    await this.notificationService.send(notification.id);
    return true;
  }

  private getMessage(daysSinceScan: number, name: string) {
    const reminderMessage = `Hi ${name}, your account is getting inactive. Just scan products to stay active with SRV Electricals.`;
    if (daysSinceScan === 23) {
      return {
        title: 'Your account is getting inactive',
        message: reminderMessage,
      };
    }
    if (daysSinceScan === 29) {
      return {
        title: 'Your account may become inactive tomorrow',
        message: `Hi ${name}, your account may become inactive tomorrow. Just scan products to stay active with SRV Electricals.`,
      };
    }
    if (daysSinceScan === 30) {
      return {
        title: 'Your account is inactive',
        message: reminderMessage,
      };
    }
    return null;
  }

  private async wasSentToday(userId: string, title: string) {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const existing = await this.notificationRepository
      .createQueryBuilder('notification')
      .where('notification.title = :title', { title })
      .andWhere('notification.createdAt >= :startOfDay', { startOfDay })
      .andWhere(':userId = ANY(notification.targetUserIds)', { userId })
      .getOne();
    return Boolean(existing);
  }

  private async wasEverSent(userId: string, title: string) {
    const existing = await this.notificationRepository
      .createQueryBuilder('notification')
      .where('notification.title = :title', { title })
      .andWhere(':userId = ANY(notification.targetUserIds)', { userId })
      .getOne();
    return Boolean(existing);
  }
}
