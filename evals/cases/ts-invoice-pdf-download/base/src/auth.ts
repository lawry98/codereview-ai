import type { Request, RequestHandler, Response } from "express";
import { query } from "./db";

export interface SessionUser {
  id: string;
  accountId: string;
}

type AuthenticatedHandler = (req: Request, res: Response, user: SessionUser) => Promise<void>;

async function findSessionUser(sessionId: unknown): Promise<SessionUser | undefined> {
  if (typeof sessionId !== "string" || sessionId === "") return undefined;
  const [user] = await query<SessionUser>(
    `SELECT u.id, u.account_id AS "accountId"
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > now()`,
    [sessionId],
  );
  return user;
}

/** Wraps a route handler so it only runs for a signed-in user, who is passed to it. */
export function authenticated(handler: AuthenticatedHandler): RequestHandler {
  return async (req, res) => {
    const user = await findSessionUser(req.signedCookies?.session);
    if (!user) {
      res.status(401).json({ error: "Sign in required" });
      return;
    }
    await handler(req, res, user);
  };
}
