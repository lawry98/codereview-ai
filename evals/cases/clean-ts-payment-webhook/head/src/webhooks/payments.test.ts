import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifySignature } from "./payments";

const secret = "local-test-secret";
const now = 1_736_000_000;
const body = Buffer.from(JSON.stringify({ type: "payment.succeeded", data: { paymentId: "pay-1", invoiceId: "inv-1" } }));

function sign(timestamp: number, payload: Buffer = body): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}.`).update(payload).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

describe("verifySignature", () => {
  it("accepts a recent delivery signed with the secret", () => {
    expect(verifySignature(body, sign(now - 30), secret, now)).toBe(true);
  });

  it("rejects a changed body or a different secret", () => {
    expect(verifySignature(Buffer.from("{}"), sign(now), secret, now)).toBe(false);
    expect(verifySignature(body, sign(now), "another-secret", now)).toBe(false);
  });

  it("rejects missing, malformed and truncated headers", () => {
    expect(verifySignature(body, undefined, secret, now)).toBe(false);
    expect(verifySignature(body, `v1=${sign(now).split("v1=")[1]}`, secret, now)).toBe(false);
    expect(verifySignature(body, sign(now).slice(0, -2), secret, now)).toBe(false);
  });

  it("rejects deliveries signed more than five minutes away from now", () => {
    expect(verifySignature(body, sign(now - 301), secret, now)).toBe(false);
    expect(verifySignature(body, sign(now + 301), secret, now)).toBe(false);
    expect(verifySignature(body, sign(now - 300), secret, now)).toBe(true);
  });
});
