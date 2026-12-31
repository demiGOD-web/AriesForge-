import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { requestContextMiddleware } from './common/request-context';
import { resolveTrustProxy } from './common/security/trust-proxy';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Derive req.ip from X-Forwarded-For behind nginx so throttling is per client, not per proxy.
  const trustProxy = resolveTrustProxy(process.env);
  if (trustProxy) app.set('trust proxy', trustProxy);
  // Records client IP / user agent on audit rows; must come after `trust proxy`.
  app.use(requestContextMiddleware);
  app.setGlobalPrefix('api');
  // Security headers; tune CSP at the reverse proxy when serving the vanilla frontend.
  app.use(helmet({ contentSecurityPolicy: false }));
  app.enableCors({ origin: process.env.CORS_ORIGIN?.split(',') ?? false, credentials: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? (process.env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0');
  await app.listen(port, host);
}
void bootstrap();
