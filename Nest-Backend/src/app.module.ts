import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AssessmentsModule } from './assessments/assessments.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { RolesGuard } from './common/guards/roles.guard';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { ResponseTransformInterceptor } from './common/interceptors/response-transform.interceptor';
import { validateEnv } from './config/env.validation';
import { buildTypeOrmOptions } from './database/data-source';
import { GenerationJobsModule } from './generation-jobs/generation-jobs.module';
import { HealthModule } from './health/health.module';
import { LearningObjectivesModule } from './learning-objectives/learning-objectives.module';
import { RabbitmqModule } from './rabbitmq/rabbitmq.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      envFilePath: ['.env', 'Nest-Backend/.env'],
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        buildTypeOrmOptions({
          NODE_ENV: configService.get<string>('NODE_ENV'),
          DATABASE_URL: configService.get<string>('DATABASE_URL'),
          DATABASE_SSL: configService.get<string>('DATABASE_SSL'),
          DB_HOST: configService.get<string>('DB_HOST'),
          DB_PORT: configService.get<string>('DB_PORT'),
          DB_USERNAME: configService.get<string>('DB_USERNAME'),
          DB_USER: configService.get<string>('DB_USER'),
          DB_PASSWORD: configService.get<string>('DB_PASSWORD'),
          DB_NAME: configService.get<string>('DB_NAME'),
        }),
    }),
    RabbitmqModule,
    LearningObjectivesModule,
    GenerationJobsModule,
    AssessmentsModule,
    HealthModule,
  ],
  // Global request lifecycle providers (managed by NestJS DI so Reflector/ConfigService inject cleanly):
  // Flow: [1/4 RolesGuard] -> [2/4 LoggingInterceptor:In] -> [3/4 Pipes] -> Controller -> [4/4 ResponseTransform & Logging:Out]
  // Any thrown error at any step is caught by AllExceptionsFilter.
  providers: [
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: LoggingInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseTransformInterceptor,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
  ],
})
export class AppModule {}
