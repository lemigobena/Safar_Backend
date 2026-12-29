import crypto from 'node:crypto';
import {
  getWebhookSecret,
  initiateMobileMoneyPayment,
  parseWebhookPayload,
  verifyWebhookSignature,
} from '../../adapters/mobileMoney.adapter.js';
import type { MobileMoneyProvider } from '../../adapters/mobileMoney.adapter.js';
import { sendTicketReceiptSms } from '../../adapters/ussdSms.adapter.js';
import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { publishReservationChanged } from '../../realtime/liveEvents.js';
import { logAudit } from '../audit/audit.service.js';
import { isReservationLockExpired } from '../reservations/reservations.service.js';
import type {
  InitiatePaymentInput,
  SimulatePaymentConfirmInput,
} from './payments.schema.js';

const BLOCKED_PASSENGER_METHODS = new Set([
  'PAY_AT_STATION',
  'OPERATORCASH',
  'OPERATOR_CASH',
  'CASH',
  'STATION_CASH',
]);

function generateTxRef(): string {
  return `SFR-TX-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

export async function initiatePassengerPayment(
  input: InitiatePaymentInput,
  actor: { id: string; phone: string },
) {
  const normalizedMethod = input.method.trim().toUpperCase();

  // API-155: Explicitly block PAY_AT_STATION / OperatorCash on Passenger checkout.
  if (BLOCKED_PASSENGER_METHODS.has(normalizedMethod)) {
    await logAudit({
      entityType: 'Reservation',
      entityId: input.reservationId,
      action: 'PAYMENT_METHOD_BLOCKED',
      newValue: {
        attemptedMethod: input.method,
        provider: input.provider,
        reason: 'PAY_AT_STATION_NOT_ALLOWED',
      },
      actorId: actor.id,
      actorRole: 'PASSENGER',
      channel: 'Mobile',
    });

    throw Errors.forbidden(
      'PAY_AT_STATION_NOT_ALLOWED',
      'PAY_AT_STATION and cash payments are not allowed on Passenger checkout. Use MobileMoney (Telebirr or CBE Birr).',
      { attemptedMethod: input.method, allowedMethods: ['MobileMoney'] },
    );
  }

  if (normalizedMethod !== 'MOBILEMONEY' && normalizedMethod !== 'MOBILE_MONEY') {
    throw Errors.badRequest(
      'INVALID_PAYMENT_METHOD',
      `Unsupported payment method '${input.method}'. Use 'MobileMoney'.`,
      { allowedMethods: ['MobileMoney'] },
    );
  }

  const now = new Date();

  const prepared = await db.transaction(async (tx) => {
    const reservation = await tx.orm.public.Reservation.where({
      id: input.reservationId,
    })
      .forUpdate()
      .first();

    if (!reservation) {
      throw Errors.notFound('RESERVATION_NOT_FOUND', 'Reservation not found');
    }

    if (reservation.passengerId !== actor.id) {
      throw Errors.forbidden(
        'RESERVATION_ACCESS_DENIED',
        'You can only pay for your own reservations',
      );
    }

    if (reservation.status === 'Confirmed') {
      throw Errors.conflict(
        'RESERVATION_ALREADY_CONFIRMED',
        'This reservation is already confirmed and paid',
      );
    }

    if (reservation.status === 'Cancelled') {
      throw Errors.conflict(
        'RESERVATION_CANCELLED',
        'This reservation was cancelled. Please select a seat again.',
      );
    }

    if (isReservationLockExpired(reservation, now)) {
      if (reservation.status !== 'Expired') {
        await tx.orm.public.Reservation.where({ id: reservation.id }).update({
          status: 'Expired',
          updatedAt: now,
        });

        await logAudit(
          {
            entityType: 'Reservation',
            entityId: reservation.id,
            action: 'RESERVATION_EXPIRED',
            oldValue: {
              status: reservation.status,
              lockedUntil: reservation.lockedUntil?.toISOString() ?? null,
            },
            newValue: { status: 'Expired' },
            actorId: 'seat-lock-lazy-expiry',
            actorRole: 'SYSTEM',
            channel: reservation.channel,
          },
          tx,
        );
      }

      throw Errors.gone(
        'RESERVATION_LOCK_EXPIRED',
        'Seat lock has expired. Please hold a seat again before paying.',
        {
          reservationId: reservation.id,
          bookingCode: reservation.bookingCode,
          expiredAt: reservation.lockedUntil?.toISOString() ?? null,
        },
      );
    }

    const trip = await tx.orm.public.Trip.where({ id: reservation.tripId })
      .include('route', (r) =>
        r.include('originStation').include('destinationStation'),
      )
      .first();

    if (!trip || !trip.route) {
      throw Errors.notFound('TRIP_NOT_FOUND', 'Trip route pricing not found');
    }

    // Server-authoritative pricing: always read from Route.officialFare.
    const officialAmount = decimalToNumber(trip.route.officialFare);

    const existingPayment = await tx.orm.public.Payment.where({
      reservationId: reservation.id,
    })
      .forUpdate()
      .first();

    let payment: NonNullable<typeof existingPayment>;
    let reused = false;

    if (existingPayment) {
      if (existingPayment.status === 'Paid') {
        throw Errors.conflict(
          'PAYMENT_ALREADY_PAID',
          'Payment for this reservation has already been completed',
        );
      }
      if (existingPayment.status === 'Pending' && existingPayment.txRef) {
        payment = existingPayment;
        reused = true;
      } else {
        const updated = await tx.orm.public.Payment.where({
          id: existingPayment.id,
        }).update({
          amount: officialAmount.toFixed(2),
          method: 'MobileMoney',
          status: 'Pending',
          txRef: existingPayment.txRef ?? generateTxRef(),
          updatedAt: now,
        });
        payment = updated ?? existingPayment;
      }
    } else {
      payment = await tx.orm.public.Payment.create({
        reservationId: reservation.id,
        amount: officialAmount.toFixed(2),
        method: 'MobileMoney',
        status: 'Pending',
        txRef: generateTxRef(),
        updatedAt: now,
      });
    }

    if (!reused) {
      await logAudit(
        {
          entityType: 'Payment',
          entityId: payment.id,
          action: 'PAYMENT_INITIATED',
          newValue: {
            reservationId: reservation.id,
            bookingCode: reservation.bookingCode,
            txRef: payment.txRef,
            amountEtb: officialAmount,
            method: 'MobileMoney',
            provider: input.provider,
            status: payment.status,
          },
          actorId: actor.id,
          actorRole: 'PASSENGER',
          channel: reservation.channel,
        },
        tx,
      );
    }

    return {
      payment,
      reused,
      reservation,
      officialAmount,
      origin: trip.route.originStation?.city ?? '',
      destination: trip.route.destinationStation?.city ?? '',
    };
  });

  const txRef = prepared.payment.txRef ?? generateTxRef();
  const payerPhone = input.payerPhone ?? actor.phone;
  const expiresAt =
    prepared.reservation.lockedUntil ?? new Date(now.getTime() + 10 * 60_000);

  const checkout = await initiateMobileMoneyPayment({
    provider: input.provider,
    txRef,
    amountEtb: prepared.officialAmount,
    payerPhone,
    bookingCode: prepared.reservation.bookingCode,
    description: `Safar ticket ${prepared.origin} to ${prepared.destination} (Seat ${prepared.reservation.seatNo})`,
    expiresAt,
  });

  return {
    payment: {
      id: prepared.payment.id,
      reservationId: prepared.reservation.id,
      txRef,
      amountEtb: prepared.officialAmount,
      method: prepared.payment.method,
      status: prepared.payment.status,
      provider: input.provider,
      reused: prepared.reused,
    },
    checkout,
    reservation: {
      id: prepared.reservation.id,
      bookingCode: prepared.reservation.bookingCode,
      seatNo: prepared.reservation.seatNo,
      status: prepared.reservation.status,
      lockedUntil: prepared.reservation.lockedUntil?.toISOString() ?? null,
    },
  };
}

export async function processMobileMoneyWebhook(params: {
  provider: MobileMoneyProvider;
  rawBody: Buffer | string;
  signatureHeader: string | undefined;
  body: unknown;
}) {
  const sigValid = verifyWebhookSignature(
    params.provider,
    params.rawBody,
    params.signatureHeader,
  );

  if (!sigValid) {
    throw Errors.unauthorized(
      'INVALID_WEBHOOK_SIGNATURE',
      'Webhook HMAC signature verification failed',
    );
  }

  const parsed = parseWebhookPayload(params.provider, params.body);
  if (!parsed.success) {
    throw Errors.badRequest(
      'INVALID_WEBHOOK_PAYLOAD',
      'Invalid Mobile Money webhook payload',
      parsed.issues,
    );
  }

  const event = parsed.data;
  if (event.currency !== 'ETB') {
    throw Errors.badRequest(
      'UNSUPPORTED_CURRENCY',
      `Unsupported currency '${event.currency}'. Expected 'ETB'.`,
    );
  }

  const now = new Date();

  const result = await db.transaction(async (tx) => {
    const payment = await tx.orm.public.Payment.where({ txRef: event.txRef })
      .forUpdate()
      .first();

    if (!payment) {
      throw Errors.notFound(
        'PAYMENT_NOT_FOUND',
        `No payment found for txRef '${event.txRef}'`,
      );
    }

    const expectedAmount = decimalToNumber(payment.amount);
    if (Math.abs(expectedAmount - event.amountEtb) >= 0.01) {
      await logAudit(
        {
          entityType: 'Payment',
          entityId: payment.id,
          action: 'PAYMENT_AMOUNT_MISMATCH',
          oldValue: { expectedAmountEtb: expectedAmount },
          newValue: {
            receivedAmountEtb: event.amountEtb,
            provider: event.provider,
            txRef: event.txRef,
          },
          actorId: `webhook:${event.provider.toLowerCase()}`,
          actorRole: 'SYSTEM',
          channel: 'Webhook',
        },
        tx,
      );

      throw Errors.badRequest(
        'AMOUNT_MISMATCH',
        `Payment amount mismatch: expected ${expectedAmount} ETB, received ${event.amountEtb} ETB`,
      );
    }

    const reservation = await tx.orm.public.Reservation.where({
      id: payment.reservationId,
    })
      .forUpdate()
      .first();

    if (!reservation) {
      throw Errors.notFound(
        'RESERVATION_NOT_FOUND',
        'Reservation linked to payment was not found',
      );
    }

    // Strict idempotency: already finalized callbacks return 200 without re-mutating or re-auditing.
    if (payment.status === 'Paid') {
      return {
        idempotent: true,
        txRef: event.txRef,
        provider: event.provider,
        paymentStatus: 'Paid' as const,
        reservationStatus: reservation.status,
        bookingCode: reservation.bookingCode,
      };
    }

    if (payment.status === 'RefundPending' || payment.status === 'Refunded') {
      return {
        idempotent: true,
        txRef: event.txRef,
        provider: event.provider,
        paymentStatus: payment.status,
        reservationStatus: reservation.status,
        bookingCode: reservation.bookingCode,
      };
    }

    if (event.status === 'FAILED') {
      await logAudit(
        {
          entityType: 'Payment',
          entityId: payment.id,
          action: 'PAYMENT_FAILED',
          oldValue: { status: payment.status },
          newValue: {
            provider: event.provider,
            providerRef: event.providerRef,
            rawStatus: event.rawStatus,
            reason: event.reason,
          },
          actorId: `webhook:${event.provider.toLowerCase()}`,
          actorRole: 'SYSTEM',
          channel: 'Webhook',
        },
        tx,
      );

      return {
        idempotent: false,
        txRef: event.txRef,
        provider: event.provider,
        paymentStatus: payment.status,
        outcome: 'FAILED' as const,
        reservationStatus: reservation.status,
        bookingCode: reservation.bookingCode,
      };
    }

    // event.status === 'PAID'
    if (reservation.status === 'Cancelled' || isReservationLockExpired(reservation, now)) {
      await tx.orm.public.Payment.where({ id: payment.id }).update({
        status: 'RefundPending',
        updatedAt: now,
      });

      let nextReservationStatus = reservation.status;
      if (reservation.status === 'Locked') {
        await tx.orm.public.Reservation.where({ id: reservation.id }).update({
          status: 'Expired',
          updatedAt: now,
        });
        nextReservationStatus = 'Expired';
      }

      await logAudit(
        {
          entityType: 'Payment',
          entityId: payment.id,
          action: 'PAYMENT_LATE_REFUND_PENDING',
          oldValue: {
            paymentStatus: payment.status,
            reservationStatus: reservation.status,
            lockedUntil: reservation.lockedUntil?.toISOString() ?? null,
          },
          newValue: {
            paymentStatus: 'RefundPending',
            reservationStatus: nextReservationStatus,
            provider: event.provider,
            providerRef: event.providerRef,
            reason: 'RESERVATION_NO_LONGER_ACTIVE',
          },
          actorId: `webhook:${event.provider.toLowerCase()}`,
          actorRole: 'SYSTEM',
          channel: 'Webhook',
        },
        tx,
      );

      return {
        idempotent: false,
        txRef: event.txRef,
        provider: event.provider,
        paymentStatus: 'RefundPending' as const,
        reservationStatus: nextReservationStatus,
        bookingCode: reservation.bookingCode,
        refundReason:
          reservation.status === 'Cancelled'
            ? 'RESERVATION_CANCELLED'
            : 'RESERVATION_LOCK_EXPIRED',
      };
    }

    // Active lock + valid payment → confirm payment & reservation atomically!
    await tx.orm.public.Payment.where({ id: payment.id }).update({
      status: 'Paid',
      updatedAt: now,
    });

    await tx.orm.public.Reservation.where({ id: reservation.id }).update({
      status: 'Confirmed',
      lockedUntil: null,
      updatedAt: now,
    });

    await logAudit(
      {
        entityType: 'Payment',
        entityId: payment.id,
        action: 'PAYMENT_CONFIRMED',
        oldValue: { status: payment.status },
        newValue: {
          status: 'Paid',
          provider: event.provider,
          providerRef: event.providerRef,
          amountEtb: event.amountEtb,
          txRef: event.txRef,
        },
        actorId: `webhook:${event.provider.toLowerCase()}`,
        actorRole: 'SYSTEM',
        channel: 'Webhook',
      },
      tx,
    );

    await logAudit(
      {
        entityType: 'Reservation',
        entityId: reservation.id,
        action: 'RESERVATION_CONFIRMED',
        oldValue: {
          status: reservation.status,
          lockedUntil: reservation.lockedUntil?.toISOString() ?? null,
        },
        newValue: {
          status: 'Confirmed',
          lockedUntil: null,
          txRef: event.txRef,
        },
        actorId: `webhook:${event.provider.toLowerCase()}`,
        actorRole: 'SYSTEM',
        channel: 'Webhook',
      },
      tx,
    );

    const receiptMeta = await tx.orm.public.Trip.where({ id: reservation.tripId })
      .include('route', (r) =>
        r.include('originStation').include('destinationStation'),
      )
      .include('vehicle')
      .first();

    const passengerRecord = reservation.passengerId
      ? await tx.orm.public.Passenger.where({ id: reservation.passengerId }).first()
      : null;

    return {
      idempotent: false,
      txRef: event.txRef,
      provider: event.provider,
      paymentStatus: 'Paid' as const,
      reservationStatus: 'Confirmed' as const,
      bookingCode: reservation.bookingCode,
      reservationId: reservation.id,
      amountEtb: event.amountEtb,
      _smsTarget: {
        phone: passengerRecord?.phone ?? reservation.walkInPhone ?? null,
        lang: passengerRecord?.preferredLang ?? ('EN' as const),
        origin: receiptMeta?.route?.originStation?.city ?? '',
        destination: receiptMeta?.route?.destinationStation?.city ?? '',
        plannedDeparture: receiptMeta?.plannedDeparture.toISOString() ?? '',
        seatNo: reservation.seatNo,
        amountEtb: event.amountEtb,
        plateNo: receiptMeta?.vehicle?.plateNo ?? '',
      },
    };
  });

  if (!result.idempotent && result.reservationId) {
    publishReservationChanged({ id: result.reservationId });
  }

  if (
    !result.idempotent &&
    result.paymentStatus === 'Paid' &&
    '_smsTarget' in result &&
    result._smsTarget.phone
  ) {
    try {
      await sendTicketReceiptSms({
        to: result._smsTarget.phone,
        receipt: {
          lang: result._smsTarget.lang,
          kind: 'CONFIRMED',
          bookingCode: result.bookingCode,
          origin: result._smsTarget.origin,
          destination: result._smsTarget.destination,
          plannedDeparture: result._smsTarget.plannedDeparture,
          seatNo: result._smsTarget.seatNo,
          amountEtb: result._smsTarget.amountEtb,
          plateNo: result._smsTarget.plateNo,
        },
      });
    } catch (err) {
      // Best-effort SMS delivery: never roll back or fail a confirmed payment webhook.
      console.error('[PaymentWebhook] Failed to send confirmation SMS:', err);
    }
  }

  if ('_smsTarget' in result) {
    const { _smsTarget: _unused, ...publicResult } = result;
    return publicResult;
  }

  return result;
}

export async function getPaymentStatusForPassenger(
  txRef: string,
  passengerId: string,
) {
  const payment = await db.orm.public.Payment.where({ txRef })
    .include('reservation')
    .first();

  if (!payment || !payment.reservation) {
    throw Errors.notFound('PAYMENT_NOT_FOUND', `No payment found for txRef '${txRef}'`);
  }

  if (payment.reservation.passengerId !== passengerId) {
    throw Errors.forbidden(
      'PAYMENT_ACCESS_DENIED',
      'You can only view status for your own payments',
    );
  }

  return {
    id: payment.id,
    txRef: payment.txRef,
    amountEtb: decimalToNumber(payment.amount),
    method: payment.method,
    status: payment.status,
    reservation: {
      id: payment.reservation.id,
      bookingCode: payment.reservation.bookingCode,
      seatNo: payment.reservation.seatNo,
      status: payment.reservation.status,
      lockedUntil: payment.reservation.lockedUntil?.toISOString() ?? null,
    },
    updatedAt: payment.updatedAt.toISOString(),
  };
}

export async function getPassengerRefunds(passengerId: string) {
  const reservations = await db.orm.public.Reservation.where({ passengerId })
    .include('payment')
    .include('trip', (t) =>
      t
        .include('route', (r) =>
          r.include('originStation').include('destinationStation'),
        )
        .include('vehicle'),
    )
    .orderBy((r) => r.updatedAt.desc())
    .all();

  const refunds = [];

  for (const res of reservations) {
    const payment = res.payment;
    if (!payment) continue;
    if (payment.status !== 'RefundPending' && payment.status !== 'Refunded') {
      continue;
    }

    const isRefunded = payment.status === 'Refunded';
    const origin = res.trip?.route?.originStation?.city ?? '';
    const destination = res.trip?.route?.destinationStation?.city ?? '';

    refunds.push({
      paymentId: payment.id,
      txRef: payment.txRef,
      amountEtb: decimalToNumber(payment.amount),
      method: payment.method,
      status: payment.status,
      step: isRefunded ? 3 : 2,
      steps: [
        { key: 'PAYMENT_RECEIVED', label: 'Payment Recorded', completed: true },
        {
          key: 'REFUND_PENDING',
          label: 'Refund Under Review',
          completed: true,
        },
        { key: 'REFUNDED', label: 'Refund Completed', completed: isRefunded },
      ],
      reservation: {
        id: res.id,
        bookingCode: res.bookingCode,
        seatNo: res.seatNo,
        status: res.status,
        route: origin && destination ? `${origin} - ${destination}` : '',
        origin,
        destination,
        plannedDeparture: res.trip?.plannedDeparture.toISOString() ?? '',
        plateNo: res.trip?.vehicle?.plateNo ?? '',
      },
      createdAt: payment.createdAt.toISOString(),
      updatedAt: payment.updatedAt.toISOString(),
    });
  }

  return refunds;
}

/**
 * Dev/sandbox-only USSD push confirmation simulator.
 * Verifies passenger ownership, signs a real HMAC-SHA256 webhook payload, and
 * delegates straight to `processMobileMoneyWebhook` so production confirmation,
 * locking, idempotency, audit logging, and SMS delivery all execute identically.
 */
export async function simulatePassengerPaymentConfirm(
  txRef: string,
  passengerId: string,
  input: SimulatePaymentConfirmInput,
) {
  if (env.NODE_ENV === 'production') {
    throw Errors.forbidden(
      'SIMULATOR_DISABLED',
      'Payment push simulation is disabled in production',
    );
  }

  const payment = await db.orm.public.Payment.where({ txRef })
    .include('reservation')
    .first();

  if (!payment || !payment.reservation) {
    throw Errors.notFound('PAYMENT_NOT_FOUND', `No payment found for txRef '${txRef}'`);
  }

  if (payment.reservation.passengerId !== passengerId) {
    throw Errors.forbidden(
      'PAYMENT_ACCESS_DENIED',
      'You can only confirm your own pending payments',
    );
  }

  if (input.decision === 'APPROVE' && input.pin === undefined) {
    throw Errors.badRequest(
      'PIN_REQUIRED',
      'Enter a simulated 4-6 digit PIN to approve payment',
    );
  }

  const prefix = input.provider === 'TELEBIRR' ? 'TB' : 'CBE';
  const webhookPayload = {
    txRef,
    providerRef: `${prefix}-SIM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    status: input.decision === 'APPROVE' ? 'PAID' : 'FAILED',
    amount: decimalToNumber(payment.amount),
    currency: 'ETB',
    paidAt: new Date().toISOString(),
    ...(input.decision === 'DECLINE' ? { reason: 'Cancelled by passenger in USSD prompt' } : {}),
  };

  const rawBody = Buffer.from(JSON.stringify(webhookPayload), 'utf8');
  const signature = crypto
    .createHmac('sha256', getWebhookSecret(input.provider))
    .update(rawBody)
    .digest('hex');

  return processMobileMoneyWebhook({
    provider: input.provider,
    rawBody,
    signatureHeader: signature,
    body: webhookPayload,
  });
}
