import { createHmac, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { markInvoicePaid } from "../billing";

/** Deliveries signed longer ago (or further ahead) than this are rejected, so a captured request cannot be replayed. */
const TOLERANCE_SECONDS = 5 * 60;

interface PaymentEvent {
  type: string;
  /** `invoiceId` is null for payments that were not made against an invoice. */
  data: { paymentId: string; invoiceId: string | null };
}

/** Checks `Payment-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. */
export function verifySignature(
  rawBody: Buffer,
  header: string | undefined,
  secret: string,
  nowSeconds: number,
): boolean {
  if (!header) return false;
  let timestamp = "";
  let signature = "";
  for (const part of header.split(",")) {
    const [key, value = ""] = part.trim().split("=", 2);
    if (key === "t") timestamp = value;
    if (key === "v1") signature = value;
  }
  const signedAt = Number(timestamp);
  if (!/^\d+$/.test(timestamp) || Math.abs(nowSeconds - signedAt) > TOLERANCE_SECONDS) return false;

  const expected = Buffer.from(createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex"));
  const received = Buffer.from(signature);
  if (received.length !== expected.length) return false;
  return timingSafeEqual(received, expected);
}

export function paymentWebhookHandler(secret: string): RequestHandler {
  return async (req, res) => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (!Buffer.isBuffer(req.body) || !verifySignature(req.body, req.get("Payment-Signature"), secret, nowSeconds)) {
      res.status(400).json({ error: "Invalid signature" });
      return;
    }
    const event = JSON.parse(req.body.toString("utf8")) as PaymentEvent;
    if (event.type === "payment.succeeded" && event.data.invoiceId) {
      await markInvoicePaid(event.data.invoiceId, event.data.paymentId);
    }
    res.sendStatus(204);
  };
}
