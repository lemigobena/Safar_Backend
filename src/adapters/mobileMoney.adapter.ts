import crypto from 'node:crypto';
import { z } from 'zod';
import { env } from '../config/env.js';
import { verifyHmacHexOrBase64 } from '../utils/jwt.js';

export type MobileMoneyProvider = 'TELEBIRR' | 'CBE_BIRR';

export interface InitiateMobileMoneyRequest {
  provider: MobileMoneyProvider;
  txRef: string;
  amountEtb: number;
  payerPhone: string;
  bookingCode: string;
  description: string;
  expiresAt: Date;
}

export interface InitiateMobileMoneyResponse {
  provider: MobileMoneyProvider;
  mode: 'simulated';
  status: 'PENDING';
  txRef: string;
  providerRef: string;
  amountEtb: number;
  currency: 'ETB';
  checkoutUrl: string;
  ussdPushPrompt: string;
  webhookEndpoint: string;
  expiresAt: string;
}

const rawWebhookSchema = z
  .object({
    txRef: z.string().trim().min(4, 'txRef is required'),
    providerRef: z.string().trim().min(1).optional(),
    status: z.string().trim().min(1, 'status is required'),
    amount: z.coerce.number().positive('amount must be a positive number'),
    currency: z.string().trim().toUpperCase().optional().default('ETB'),
    paidAt: z.string().optional(),
    reason: z.string().optional(),
  })
  .strict();

export interface NormalizedWebhookEvent {
  provider: MobileMoneyProvider;
  txRef: string;
  providerRef: string | null;
  status: 'PAID' | 'FAILED';
  rawStatus: string;
  amountEtb: number;
  currency: string;
  paidAt: string | null;
  reason: string | null;
}

export function getWebhookSecret(provider: MobileMoneyProvider): string {
  return provider === 'TELEBIRR'
    ? env.TELEBIRR_WEBHOOK_SECRET
    : env.CBE_BIRR_WEBHOOK_SECRET;
}

/**
 * Simulates server-to-server Mobile Money payment initiation (Telebirr / CBE Birr).
 * Replace this body with the real gateway HTTP request once merchant credentials exist.
 */
export async function initiateMobileMoneyPayment(
  req: InitiateMobileMoneyRequest,
): Promise<InitiateMobileMoneyResponse> {
  const prefix = req.provider === 'TELEBIRR' ? 'TB' : 'CBE';
  const providerRef = `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const providerPath = req.provider === 'TELEBIRR' ? 'telebirr' : 'cbe-birr';

  const checkoutUrl =
    req.provider === 'TELEBIRR'
      ? `telebirr://pay?ref=${encodeURIComponent(req.txRef)}&amount=${req.amountEtb}`
      : `cbebirr://pay?ref=${encodeURIComponent(req.txRef)}&amount=${req.amountEtb}`;

  const providerLabel = req.provider === 'TELEBIRR' ? 'Telebirr' : 'CBE Birr';

  return {
    provider: req.provider,
    mode: 'simulated',
    status: 'PENDING',
    txRef: req.txRef,
    providerRef,
    amountEtb: req.amountEtb,
    currency: 'ETB',
    checkoutUrl,
    ussdPushPrompt: `Simulated ${providerLabel} prompt sent to ${req.payerPhone} for ${req.amountEtb} ETB (${req.bookingCode}).`,
    webhookEndpoint: `/api/payments/webhook/${providerPath}`,
    expiresAt: req.expiresAt.toISOString(),
  };
}

export function verifyWebhookSignature(
  provider: MobileMoneyProvider,
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
): boolean {
  if (!signatureHeader) return false;
  const secret = getWebhookSecret(provider);
  return verifyHmacHexOrBase64(rawBody, secret, signatureHeader);
}

export function parseWebhookPayload(
  provider: MobileMoneyProvider,
  payload: unknown,
): { success: true; data: NormalizedWebhookEvent } | { success: false; issues: string[] } {
  const parsed = rawWebhookSchema.safeParse(payload);
  if (!parsed.success) {
    return {
      success: false,
      issues: parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`),
    };
  }

  const rawStatus = parsed.data.status.toUpperCase();
  let normalizedStatus: 'PAID' | 'FAILED';

  if (['PAID', 'SUCCESS', 'SUCCEEDED', 'COMPLETED'].includes(rawStatus)) {
    normalizedStatus = 'PAID';
  } else if (['FAILED', 'FAILURE', 'CANCELLED', 'DECLINED', 'EXPIRED'].includes(rawStatus)) {
    normalizedStatus = 'FAILED';
  } else {
    return {
      success: false,
      issues: [`status: Unsupported provider status '${parsed.data.status}'`],
    };
  }

  return {
    success: true,
    data: {
      provider,
      txRef: parsed.data.txRef,
      providerRef: parsed.data.providerRef ?? null,
      status: normalizedStatus,
      rawStatus,
      amountEtb: parsed.data.amount,
      currency: parsed.data.currency,
      paidAt: parsed.data.paidAt ?? null,
      reason: parsed.data.reason ?? null,
    },
  };
}

export interface MobileMoneyGatewayStatus {
  id: 'telebirr' | 'cbe_birr';
  name: string;
  provider: MobileMoneyProvider;
  mode: 'simulated' | 'live';
  status: 'Healthy' | 'Degraded';
  latencyMs: number;
  webhookConfigured: boolean;
  timeoutMs: number;
  lastCheckedAt: string;
}

export async function getMobileMoneyGatewayHealth(options?: {
  timeoutMs?: number;
  simulateTimeout?: boolean;
}): Promise<MobileMoneyGatewayStatus[]> {
  const timeoutMs = options?.timeoutMs ?? 5000;
  const startedAt = Date.now();

  if (options?.simulateTimeout) {
    return [
      {
        id: 'telebirr',
        name: 'Telebirr Mobile Money',
        provider: 'TELEBIRR',
        mode: 'simulated',
        status: 'Degraded',
        latencyMs: timeoutMs,
        webhookConfigured: env.TELEBIRR_WEBHOOK_SECRET.length >= 8,
        timeoutMs,
        lastCheckedAt: new Date().toISOString(),
      },
      {
        id: 'cbe_birr',
        name: 'CBE Birr Mobile Money',
        provider: 'CBE_BIRR',
        mode: 'simulated',
        status: 'Degraded',
        latencyMs: timeoutMs,
        webhookConfigured: env.CBE_BIRR_WEBHOOK_SECRET.length >= 8,
        timeoutMs,
        lastCheckedAt: new Date().toISOString(),
      },
    ];
  }

  const telebirrConfigured = env.TELEBIRR_WEBHOOK_SECRET.length >= 8;
  const cbeConfigured = env.CBE_BIRR_WEBHOOK_SECRET.length >= 8;
  const elapsed = Math.max(4, Date.now() - startedAt + 18);

  return [
    {
      id: 'telebirr',
      name: 'Telebirr Mobile Money',
      provider: 'TELEBIRR',
      mode: 'simulated',
      status: telebirrConfigured ? 'Healthy' : 'Degraded',
      latencyMs: elapsed,
      webhookConfigured: telebirrConfigured,
      timeoutMs,
      lastCheckedAt: new Date().toISOString(),
    },
    {
      id: 'cbe_birr',
      name: 'CBE Birr Mobile Money',
      provider: 'CBE_BIRR',
      mode: 'simulated',
      status: cbeConfigured ? 'Healthy' : 'Degraded',
      latencyMs: elapsed + 6,
      webhookConfigured: cbeConfigured,
      timeoutMs,
      lastCheckedAt: new Date().toISOString(),
    },
  ];
}
