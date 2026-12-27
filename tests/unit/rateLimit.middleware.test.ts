import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express from 'express';
import { createLoginRateLimiter } from '../../src/middlewares/rateLimit.middleware.js';

async function withServer(
  configureApp: (app: express.Express) => void,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  configureApp(app);
  const server = app.listen(0);
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

describe('rateLimit.middleware', () => {
  it('enforces per-(IP, phone) limit with normalized phone spellings and per-IP limit', async () => {
    let nowMs = 1_000_000;
    const limiter = createLoginRateLimiter({
      windowMs: 60_000,
      maxPerIpPhone: 3,
      maxPerIp: 5,
      now: () => nowMs,
    });

    await withServer(
      (app) => {
        app.post('/login', limiter.middleware, (_req, res) => {
          res.status(200).json({ success: true });
        });
      },
      async (baseUrl) => {
        const spellings = ['0911223344', '+251911223344', '251 911-223-344'];
        for (const phone of spellings) {
          const res = await fetch(`${baseUrl}/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ phone }),
          });
          assert.equal(res.status, 200);
        }

        // 4th attempt for same phone (normalized) is blocked
        const blocked = await fetch(`${baseUrl}/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ phone: '(0911) 223344' }),
        });
        assert.equal(blocked.status, 429);
        assert.equal(blocked.headers.get('retry-after'), '60');
        const blockedBody = (await blocked.json()) as {
          success: boolean;
          error: { code: string; message: string };
        };
        assert.equal(blockedBody.success, false);
        assert.equal(blockedBody.error.code, 'RATE_LIMITED');

        // Different phone from same IP still allowed up to IP limit (5 total)
        const other1 = await fetch(`${baseUrl}/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ phone: '+251911223345' }),
        });
        assert.equal(other1.status, 200);

        const other2 = await fetch(`${baseUrl}/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ phone: '+251911223346' }),
        });
        assert.equal(other2.status, 200);

        // 6th allowed-IP attempt hits per-IP limit (5)
        const ipBlocked = await fetch(`${baseUrl}/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ phone: '+251911223347' }),
        });
        assert.equal(ipBlocked.status, 429);
        assert.equal(ipBlocked.headers.get('retry-after'), '60');

        // Advance time past window and prune -> allowed again
        nowMs += 60_001;
        limiter.prune(nowMs);
        const afterExpiry = await fetch(`${baseUrl}/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ phone: '+251911223344' }),
        });
        assert.equal(afterExpiry.status, 200);
      },
    );
  });

  it('ignores X-Forwarded-For unless Express trust proxy is configured', async () => {
    const limiter = createLoginRateLimiter({
      windowMs: 60_000,
      maxPerIpPhone: 1,
      maxPerIp: 10,
    });

    await withServer(
      (app) => {
        // trust proxy is NOT set here
        app.post('/login', limiter.middleware, (_req, res) => {
          res.status(200).json({ success: true });
        });
      },
      async (baseUrl) => {
        const res1 = await fetch(`${baseUrl}/login`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': '203.0.113.1',
          },
          body: JSON.stringify({ phone: '+251911223344' }),
        });
        assert.equal(res1.status, 200);

        // Spoofing X-Forwarded-For does not bypass limit when trust proxy is off
        const res2 = await fetch(`${baseUrl}/login`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': '203.0.113.2',
          },
          body: JSON.stringify({ phone: '+251911223344' }),
        });
        assert.equal(res2.status, 429);
      },
    );
  });
});
