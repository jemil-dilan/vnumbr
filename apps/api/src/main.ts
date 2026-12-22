import 'reflect-metadata';
import express from 'express';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { config } from './config/configuration.js';

async function bootstrap(): Promise<void> {
  // bodyParser: false lets us register the parsers ourselves with an explicit
  // body limit while still capturing the exact request bytes on req.rawBody
  // for payment webhook signature verifiers (Stripe HMAC-SHA256).
  const app = await NestFactory.create(AppModule, { rawBody: true, bodyParser: false });
  app.setGlobalPrefix('api/v1');
  // CSP is disabled on purpose: the API serves invoice HTML documents that use
  // inline styles. Every other helmet default (HSTS, no-sniff, frameguard...)
  // stays active.
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(
    express.json({
      limit: '256kb',
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ extended: true, limit: '256kb' }));
  // A one-element allowlist makes the cors middleware echo the request Origin
  // only when it matches WEB_ORIGIN. A bare string always answers with
  // WEB_ORIGIN even for a different origin, which browsers reject with an
  // opaque "CORS error" on the caller side; the boot log names the accepted
  // origin so a port mismatch is visible in the API logs instead.
  app.enableCors({
    origin: [config.webOrigin],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });
  app.enableShutdownHooks();
  Logger.log(`CORS accepts browser Origin ${config.webOrigin} only`, 'Bootstrap');
  await app.listen(config.port, '0.0.0.0');
}

void bootstrap();
