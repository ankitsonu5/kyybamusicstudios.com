/**
 * Monday Madness booking service.
 *
 * The store / payments / validation modules are the designer's audited
 * handoff code, kept as-is (only import paths and redirect URLs changed) so the
 * original tests in test/monday still apply. This file wires them into the main
 * backend: one shared Stripe account, the webhook route and cross-blocking with
 * the room it occupies in the main /booking system.
 */
import Stripe from "stripe";
import type { PoolClient } from "pg";
import { config } from "../config.ts";
import { externalBlockers, lockRoomDay, ownBlockingBookings, pool, type Queryable } from "../db.ts";
import { BookingStore } from "./store.mjs";
import { createPaymentService } from "./payments.mjs";

type ReserveInput = { date: string; start: number; hours: number };

/**
 * Monday Madness ledger: its own schema in the shared PostgreSQL database.
 * A Monday session that overlaps a main-system booking for the shared room is
 * refused. Both systems take the same room+day lock inside their write
 * transaction, so they can never both sell the same time (any number of
 * server processes).
 */
export const mondayStore = new BookingStore({
  pool,
  schema: config.mondaySchema,
  beforeReserve: config.mondayRoomId
    ? async (client: PoolClient, input: ReserveInput) => {
        await lockRoomDay(client, config.mondayRoomId, input.date);
        const end = input.start + input.hours * 60;
        // Studio bookings of the shared room + admin blocks (closures, holds).
        const clash = (await ownBlockingBookings(config.mondayRoomId, input.date, client)).some(
          (b) => input.start < b.endMinute && b.startMinute < end,
        );
        if (clash) {
          const error = new Error("That session overlaps an existing reservation.") as Error & { code: string };
          error.code = "SLOT_UNAVAILABLE";
          throw error;
        }
      }
    : undefined,
});

/** Monday sessions occupy the shared room in the main booking system. */
export async function mondayBlocks(date: string, q: Queryable = pool, excludeId?: string) {
  const active = (await mondayStore.listActive(date, q)) as unknown as { id: string; start: number; hours: number }[];
  return active
    .filter((b) => b.id !== excludeId)
    .map((b) => ({ startMinute: b.start, endMinute: b.start + b.hours * 60 }));
}
if (config.mondayRoomId) {
  externalBlockers.push(async (roomId, date, q, exclude) =>
    roomId === config.mondayRoomId
      ? mondayBlocks(date, q, exclude?.source === "monday" ? exclude.id : undefined)
      : [],
  );
}

/**
 * Local-development stand-in for Stripe (PAYMENTS_MODE=mock, never allowed in
 * production): every Checkout Session is created already paid, so the booking
 * confirms immediately without leaving the page.
 */
function mockStripe() {
  const session = async (bookingId: string) => {
    const b = await mondayStore.get(bookingId);
    if (!b) throw new Error("No such mock session");
    return {
      id: `cs_mock_${b.id}`,
      object: "checkout.session",
      client_reference_id: b.id,
      metadata: { booking_id: b.id },
      mode: "payment",
      livemode: false,
      amount_total: b.amount,
      currency: b.currency,
      status: "complete",
      payment_status: "paid",
      url: null,
    };
  };
  return {
    checkout: {
      sessions: {
        create: async (params: { client_reference_id: string }) =>
          session(params.client_reference_id),
        retrieve: async (id: string) => session(id.replace(/^cs_mock_/, "")),
        expire: async (id: string) => session(id.replace(/^cs_mock_/, "")),
      },
    },
    webhooks: {
      constructEvent: () => {
        throw new Error("Mock mode has no webhooks");
      },
    },
  };
}

const key = config.stripeSecretKey;
export const mondayLiveMode =
  config.paymentsMode === "stripe" && key.startsWith("sk_live_");
/** False when Stripe mode is on but no usable key is set: checkout is refused before any slot is held. */
export const mondayPaymentsReady =
  config.paymentsMode === "mock" ||
  (/^sk_(test|live)_/.test(key) && !key.includes("xxx"));

const stripeClient =
  config.paymentsMode === "mock"
    ? mockStripe()
    : new Stripe(mondayPaymentsReady ? key : "sk_test_unconfigured", {
        maxNetworkRetries: 2,
        timeout: 15_000,
      });

export const mondayPayments = createPaymentService({
  stripe: stripeClient,
  store: mondayStore,
  origin: config.frontendUrl,
  liveMode: mondayLiveMode,
});

/** Does this Stripe Checkout Session belong to a Monday Madness booking? */
export async function isMondaySession(
  session: { metadata?: Record<string, string> | null } | undefined,
): Promise<boolean> {
  const id = session?.metadata?.booking_id;
  return typeof id === "string" && !!(await mondayStore.get(id));
}

/** Recover bookings whose webhook was missed (every minute, like the original server). */
export function startMondayReconciler() {
  if (!mondayPaymentsReady) return;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      for (const b of (await mondayStore.pendingRecovery(25)) as { id: string }[]) {
        try {
          await mondayPayments.reconcileBooking(b.id);
        } catch (e) {
          console.warn({
            code: "MONDAY_RECONCILIATION_PENDING",
            bookingId: b.id,
            reason: (e as { code?: string }).code ?? "INTERNAL",
          });
        }
      }
    } finally {
      running = false;
    }
  }, 60_000);
  timer.unref();
}
