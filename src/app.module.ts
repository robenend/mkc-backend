import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuditController } from './audit/audit.controller';
import { AuditService } from './audit/audit.service';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { ResponseCacheInterceptor } from './common/response-cache.interceptor';
import { config } from './config';
import { createResourceController } from './content/resource.controller';
import { RESOURCES } from './content/resources';
import { DashboardController } from './dashboard/dashboard.controller';
import { ManageDonationsController, PublicGivingController } from './giving/giving.controller';
import { GivingService } from './giving/giving.service';
import { MediaController } from './media/media.controller';
import { StorageService } from './media/storage.service';
import { HealthController } from './health.controller';
import { NotificationsController } from './notifications/notifications.controller';
import { ManageApplicationsController, PublicApplicationsController } from './applications/applications.controller';
import { ClassesController } from './classes/classes.controller';
import { PeopleExtrasController } from './classes/people.controller';
import { ClassRemindersService } from './classes/reminders.service';
import { LearnController, StudentGuard } from './study/learn.controller';
import { StudyRemindersService } from './study/study-reminders.service';
import { GroupsController } from './study/groups.controller';
import { StudyService } from './study/study.service';
import { BibleService } from './study/bible.service';
import { StudyController } from './study/study.controller';
import { TelegramAccountController, TelegramWebhookController } from './telegram/telegram.controller';
import { RegistrationService } from './telegram/registration.service';
import { TelegramService } from './telegram/telegram.service';
import { NotificationService } from './notifications/notifications.service';
import { PrismaModule } from './prisma.service';
import { ReachController, SeenController } from './reach/reach.controller';
import { PublicController } from './public/public.controller';
import { SettingsController } from './settings/settings.controller';
import { SettingsService } from './settings/settings.service';
import { ManageSubmissionsController, PublicSubmissionsController } from './submissions/submissions.controller';
import { TranslationsController } from './translations/translations.controller';
import { TranslationSettingsController } from './translations/translation-settings.controller';
import { TranslatorService } from './translations/translators';
import { TranslationService } from './translations/translations.service';
import { UsersController } from './users/users.controller';

@Module({
  imports: [
    PrismaModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    JwtModule.register({
      global: true,
      secret: config.jwtSecret,
      signOptions: { expiresIn: config.sessionHours * 3600 },
    }),
  ],
  controllers: [
    HealthController,
    AuthController,
    PublicController,
    SeenController,
    ReachController,
    PublicSubmissionsController,
    PublicGivingController,
    PublicApplicationsController,
    TelegramWebhookController,
    DashboardController,
    // Specific /manage controllers are registered before the generic ones.
    ManageSubmissionsController,
    ManageDonationsController,
    MediaController,
    UsersController,
    SettingsController,
    AuditController,
    NotificationsController,
    ManageApplicationsController,
    ClassesController,
    PeopleExtrasController,
    StudyController,
    GroupsController,
    LearnController,
    TelegramAccountController,
    TranslationsController,
    TranslationSettingsController,
    ...RESOURCES.map(createResourceController),
  ],
  providers: [
    AuthService,
    AuthGuard,
    AuditService,
    NotificationService,
    TelegramService,
    RegistrationService,
    ClassRemindersService,
    StudyRemindersService,
    StudyService,
    BibleService,
    StudentGuard,
    SettingsService,
    TranslationService,
    TranslatorService,
    GivingService,
    StorageService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: ResponseCacheInterceptor },
  ],
})
export class AppModule {}
