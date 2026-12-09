import express, { Router } from "express";
import type Stripe from "stripe";
import { config } from "../config.ts";
import { db } from "../db.ts";
import { applySession, stripe } from "../lib/payments.ts";

export const webhooks = Router();

// Stripe needs the *raw* body to verify the signature — this router is mounted
// before express.json() in server.ts.
webhooks.post("/stripe", express.raw({ type: "application/json" }), (req, res) => {
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(req.body, req.get("stripe-signature") ?? "", config.stripeWebhookSecret);
  } catch (err) {
    console.warn("[stripe] bad webhook signature:", (err as Error).message);
    return res.status(400).send("Invalid signature");
  }

  // Idempotency: Stripe may deliver the same event more than once.
  const fresh = db.prepare("INSERT OR IGNORE INTO webhook_events (id, type) VALUES (?, ?)").run(event.id, event.type);
  if (fresh.changes === 0) return res.json({ received: true, duplicate: true });

  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.expired": {
      const b = applySession(event.data.object);
      console.log(`[stripe] ${event.type} → booking ${b?.reference ?? "?"} is ${b?.status ?? "unknown"}`);
      break;
    }
    case "checkout.session.async_payment_failed":
      console.warn("[stripe] async payment failed for session", event.data.object.id);
      break;
  }
  res.json({ received: true });
});
