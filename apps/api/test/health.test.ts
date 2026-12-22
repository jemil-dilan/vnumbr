import assert from 'node:assert/strict';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module.js';

const app = await NestFactory.create(AppModule);
app.setGlobalPrefix('api/v1');
await app.listen(0, '127.0.0.1');
const baseUrl = await app.getUrl();

test.after(async () => {
  await app.close();
});

test('health endpoint reports the API as available', async () => {
  const response = await fetch(`${baseUrl}/api/v1/health`);
  const body = await response.text();
  assert.equal(response.status, 200, body);
  assert.deepEqual(JSON.parse(body), { status: 'ok' });
});
