import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import compression from 'compression';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { rmqHelpers } from './rabbitmq/rabbitmq.helpers';
import { RmqEventDeserializer } from './rabbitmq/rmq-deserializer';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule);
  const configService = app.get(ConfigService);

  app.use(helmet());
  app.use(compression());

  const frontendOrigin = configService.get<string>('FRONTEND_URL');
  app.enableCors({
    origin: frontendOrigin,
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  const nodeEnv = configService.get<string>('NODE_ENV') || 'development';
  if (nodeEnv === 'development') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Question Generation Authoring API')
      .setDescription(
        'NestJS middleware for assessments, learning objectives, RabbitMQ orchestration, and PostgreSQL persistence',
      )
      .setVersion('1.0.0')
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  const rabbitmqUrl = configService.getOrThrow<string>('RABBITMQ_URL');
  const resultsQueue = rmqHelpers.topology.queues.generationResults;

  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.RMQ,
    options: {
      urls: [rabbitmqUrl],
      queue: resultsQueue.name,
      noAck: false,
      prefetchCount: 1,
      persistent: true,
      deserializer: new RmqEventDeserializer(),
      queueOptions: {
        durable: resultsQueue.durable,
        arguments: rmqHelpers.getQueueArguments(resultsQueue),
      },
    },
  });

  await app.startAllMicroservices();

  const port = Number(configService.getOrThrow<string>('PORT'));
  await app.listen(port);
  logger.log(`Nest-Backend HTTP listening on port ${port} (${nodeEnv})`);
  logger.log(`RMQ microservice consuming queue: ${resultsQueue.name}`);
}

void bootstrap();
