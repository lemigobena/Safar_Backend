import { type SendSmsParams, sendSms } from './sms.js';

/** Waiting time before each new try of an SMS that failed (FR-14). */
export const SMS_RETRY_DELAYS_MS: readonly number[] = [30_000, 2 * 60_000, 10 * 60_000];
const MAX_QUEUED_SMS = 1000;

interface QueuedSms {
  params: SendSmsParams;
  retriesDone: number;
  timer: NodeJS.Timeout | null;
}

/**
 * Failed messages waiting for another try, by recipient and subject. Kept in
 * memory: a restart loses them until a notifications table exists.
 */
const queue = new Map<string, QueuedSms>();

function redact(err: unknown): string {
  return err instanceof Error
    ? err.message.replace(/\+?\d[\d\s()-]{6,}\d/g, '[redacted]')
    : 'Unknown SMS error';
}

function drop(key: string): void {
  const item = queue.get(key);
  if (item?.timer) clearTimeout(item.timer);
  queue.delete(key);
}

function schedule(key: string, item: QueuedSms): void {
  const delay = SMS_RETRY_DELAYS_MS[item.retriesDone];
  if (delay === undefined) {
    queue.delete(key);
    console.error('[SMS] Gave up after repeated failures', { subject: key });
    return;
  }
  item.timer = setTimeout(() => void retry(key, item), delay);
  item.timer.unref();
}

async function retry(key: string, item: QueuedSms): Promise<void> {
  // A newer message about the same subject replaced this one.
  if (queue.get(key) !== item) return;
  item.timer = null;
  item.retriesDone += 1;
  try {
    await sendSms(item.params);
    if (queue.get(key) === item) queue.delete(key);
  } catch (err) {
    console.error('[SMS] Retry failed', { subject: key, retry: item.retriesDone, error: redact(err) });
    if (queue.get(key) === item) schedule(key, item);
  }
}

/**
 * Sends now, or queues the message for automatic retries. [subject] names what
 * the message is about (for example a reservation): a newer message about it
 * replaces an older one still waiting, so nobody gets outdated news.
 * Returns whether it was sent right away.
 */
export async function sendSmsOrRetry(
  params: SendSmsParams,
  subject: string,
  send: typeof sendSms = sendSms,
): Promise<boolean> {
  drop(subject);
  try {
    await send(params);
    return true;
  } catch (err) {
    const willRetry = queue.size < MAX_QUEUED_SMS;
    console.error('[SMS] Failed to send', { subject, willRetry, error: redact(err) });
    if (willRetry) {
      const item: QueuedSms = { params, retriesDone: 0, timer: null };
      drop(subject);
      queue.set(subject, item);
      schedule(subject, item);
    }
    return false;
  }
}

export function getQueuedSmsCount(): number {
  return queue.size;
}

export function clearSmsRetryQueue(): void {
  for (const key of [...queue.keys()]) drop(key);
}
