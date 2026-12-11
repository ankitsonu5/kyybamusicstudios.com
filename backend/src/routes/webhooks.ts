import express, { Router } from "express";
import type Stripe from "stripe";
import { config } from "../config.ts";
import { markWebhookEvent } from "../db.ts";
import { applySession, stripe } from "../lib/payments.ts";
import { isMondaySession, mondayPayments } from "../monday/service.ts";
import { kickMailer } from "../lib/mailer.ts";

export const webhooks = Router();

// Stripe needs the *raw* body to verify the signature — this router is mounted
// before express.json() in server.ts.
webhooks.post("/stripe", express.raw({ type: "application/json" }), async (req, res) => {
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(req.body, req.get("stripe-signature") ?? "", config.stripeWebhookSecret);
  } catch (err) {
    console.warn("[stripe] bad webhook signature:", (err as Error).message);
    return res.status(400).send("Invalid signature");
  }

  // Monday Madness bookings have their own idempotent event ledger and
  // verification. A thrown error answers 500 so Stripe retries the event.
  if (event.type.startsWith("checkout.session.") && (await isMondaySession(event.data.object as Stripe.Checkout.Session))) {
    try {
      const result = await mondayPayments.handleWebhook(event);
      kickMailer();
      return res.json(result);
    } catch (err) {
      console.error({ code: "MONDAY_WEBHOOK_RETRY_REQUIRED", eventId: event.id, reason: (err as { code?: string }).code ?? "INTERNAL" });
      return res.status(500).json({ error: "WEBHOOK_RETRY_REQUIRED" });
    }
  }

  // Idempotency: Stripe may deliver the same event more than once.
  if (!(await markWebhookEvent(event.id, event.type))) return res.json({ received: true, duplicate: true });

  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.expired": {
      const b = await applySession(event.data.object);
      console.log(`[stripe] ${event.type} → booking ${b?.reference ?? "?"} is ${b?.status ?? "unknown"}`);
      break;
    }
    case "checkout.session.async_payment_failed":
      console.warn("[stripe] async payment failed for session", event.data.object.id);
      break;
  }
  kickMailer();
  res.json({ received: true });
});
