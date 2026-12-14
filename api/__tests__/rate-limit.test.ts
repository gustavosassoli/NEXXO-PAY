import { describe, it, expect, vi, beforeEach } from 'vitest';
import { testDb } from '../_lib/test-db.js';
import { checkRateLimit, RATE_LIMIT_CONFIGS } from '../_lib/rateLimit.js';

describe('Rate Limiting', () => {
  beforeEach(() => {
    testDb.clear();
    vi.clearAllMocks();
  });

  it('allows requests within limit', async () => {
    const config = { windowMs: 60_000, maxRequests: 5, keyPrefix: 'test' };

    for (let i = 0; i < 5; i++) {
      const result = await checkRateLimit('192.168.1.1', config);
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(5 - i - 1);
    }
  });

  it('blocks requests exceeding limit', async () => {
    const config = { windowMs: 60_000, maxRequests: 3, keyPrefix: 'test' };

    // Make 3 allowed requests
    for (let i = 0; i < 3; i++) {
      const result = await checkRateLimit('192.168.1.1', config);
      expect(result.allowed).toBe(true);
    }

    // 4th request should be blocked
    const result = await checkRateLimit('192.168.1.1', config);
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
    expect(result.retryAfter).toBeGreaterThan(0);
  });

  it('rate limits are per-IP', async () => {
    const config = { windowMs: 60_000, maxRequests: 2, keyPrefix: 'test' };

    // IP 1 makes 2 requests
    await checkRateLimit('192.168.1.1', config);
    await checkRateLimit('192.168.1.1', config);
    const result1 = await checkRateLimit('192.168.1.1', config);
    expect(result1.allowed).toBe(false);

    // IP 2 should still be allowed
    const result2 = await checkRateLimit('192.168.1.2', config);
    expect(result2.allowed).toBe(true);
  });

  it('rate limit resets after window expires', async () => {
    const config = { windowMs: 1000, maxRequests: 2, keyPrefix: 'test' }; // 1 second window

    // Make 2 requests
    await checkRateLimit('192.168.1.1', config);
    await checkRateLimit('192.168.1.1', config);

    // Should be blocked
    let result = await checkRateLimit('192.168.1.1', config);
    expect(result.allowed).toBe(false);

    // Wait for window to expire
    await new Promise(resolve => setTimeout(resolve, 1100));

    // Should be allowed again
    result = await checkRateLimit('192.168.1.1', config);
    expect(result.allowed).toBe(true);
  });

  it('uses default configs for different endpoints', () => {
    expect(RATE_LIMIT_CONFIGS.auth).toEqual({ windowMs: 60_000, maxRequests: 10, keyPrefix: 'auth' });
    expect(RATE_LIMIT_CONFIGS.payments).toEqual({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'payments' });
    expect(RATE_LIMIT_CONFIGS.balance).toEqual({ windowMs: 60_000, maxRequests: 60, keyPrefix: 'balance' });
    expect(RATE_LIMIT_CONFIGS.default).toEqual({ windowMs: 60_000, maxRequests: 100, keyPrefix: 'api' });
  });
});