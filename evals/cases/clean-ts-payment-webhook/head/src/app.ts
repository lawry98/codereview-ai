import express from "express";
import { paymentWebhookHandler } from "./webhooks/payments";

export function createApp(env: NodeJS.ProcessEnv = process.env): express.Express {
  const webhookSecret = env.PAYMENT_WEBHOOK_SECRET;
  if (!webhookSecret) throw new Error("PAYMENT_WEBHOOK_SECRET is not set");

  const app = express();
  // The signature covers the exact bytes that were sent, so this route needs the raw body (before the JSON parser).
  app.post(
    "/webhooks/payments",
    express.raw({ type: "application/json", limit: "100kb" }),
    paymentWebhookHandler(webhookSecret),
  );
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  return app;
}
