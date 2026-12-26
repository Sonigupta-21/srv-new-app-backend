import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationController } from './notification.controller';
import { NotificationService } from './notification.service';
import { Notification } from '../../database/entities/notification.entity';
import { InactivityNotificationService } from './inactivity-notification.service';

@Module({
  imports: [TypeOrmModule.forFeature([Notification])],
  controllers: [NotificationController],
  providers: [NotificationService, InactivityNotificationService],
  exports: [NotificationService, InactivityNotificationService],
})
export class NotificationModule {}
