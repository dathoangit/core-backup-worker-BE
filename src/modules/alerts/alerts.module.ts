import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';

import { BackupCoreModule } from '../backup/backup-core.module';
import { BackupRunEntity } from '../backup/entities/backup-run.entity';
import { CacheModule } from '../cache/cache.module';
import { SettingsModule } from '../settings/settings.module';
import { AlertService } from './alert.service';
import { AlertsController } from './alerts.controller';
import { EmailNotifier } from './email.notifier';
import { TelegramNotifier } from './telegram.notifier';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    SettingsModule,
    BackupCoreModule,
    CacheModule,
    TypeOrmModule.forFeature([BackupRunEntity]),
  ],
  controllers: [AlertsController],
  providers: [AlertService, TelegramNotifier, EmailNotifier],
  exports: [AlertService],
})
export class AlertsModule {}
