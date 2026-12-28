import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { csrfMiddleware } from './auth/csrf.middleware';
import { ZodExceptionFilter } from './common/validation';
import { config } from './config';
import { AppModule } from './app.module';

async function bootstrap() {
  // Validate configuration early so misconfiguration fails at startup, not on first request.
  void config.jwtSecret;
  void config.dataEncryptionKey;

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  app.set('trust proxy', config.trustProxy); // behind a reverse proxy / load balancer: use X-Forwarded-For for rate limits
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cookieParser());
  app.use(csrfMiddleware);
  app.useBodyParser('json', { limit: '1mb' });
  app.enableCors({ origin: config.corsOrigins, credentials: true });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ZodExceptionFilter());
  if (!process.env.S3_BUCKET) {
    // Development-only local uploads. Served with nosniff and as attachments for non-media types.
    app.useStaticAssets(config.storage.uploadDir, {
      prefix: '/uploads/',
      setHeaders: (res, path) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (!/\.(jpe?g|png|webp|gif|avif|mp3|m4a|ogg|wav|mp4)$/i.test(path)) res.setHeader('Content-Disposition', 'attachment');
      },
    });
  }
  app.enableShutdownHooks();
  await app.listen(config.port);
  Logger.log(`API listening on http://localhost:${config.port}/api/v1`, 'Bootstrap');
  // Fill the response cache for the pages almost every visitor opens first.
  for (const path of ['public/site', 'public/home']) {
    fetch(`http://127.0.0.1:${config.port}/api/v1/${path}`).catch(() => undefined);
  }
}

bootstrap();
