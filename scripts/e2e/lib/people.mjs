/** Signs somebody in without clicking through the pages, for everything that is not about signing in. */
import { randomInt } from "node:crypto";

import { StepError } from "./env.mjs";

const readCookies = (response) => response.headers.getSetCookie();
const asHeader = (cookies) => cookies.map((cookie) => cookie.split(";", 1)[0]).join("; ");

/** A whole sign-in over HTTP: start, the page of the fake GitHub, and back. Returns the `Set-Cookie` lines at its end. */
export async function signInOverHttp(base, fake, login) {
  // Sign-ins are counted by address, and a run has more of them than one person ever would.
  const headers = { "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}` };
  const started = await fetch(`${base}/api/auth/github/start`, {
    method: "POST",
    redirect: "manual",
    headers: { ...headers, origin: base },
    body: new URLSearchParams({ returnTo: "/" }),
  });
  const asked = started.headers.get("location");
  if (started.status !== 303 || asked === null) throw new StepError(`starting a sign-in answered ${started.status}`);
  const answer = await fetch(`${fake.apiUrl}/github.com/login/oauth/fake-answer${new URL(asked).search}&as=${login}`, { redirect: "manual" });
  const back = answer.headers.get("location");
  if (back === null) throw new StepError(`the fake GitHub does not know ${login}`);
  const finished = await fetch(back, { redirect: "manual", headers: { ...headers, cookie: asHeader(readCookies(started)) } });
  if (finished.headers.get("location") !== `${base}/`) throw new StepError(`the sign-in ended at ${finished.headers.get("location")}`);
  return readCookies(finished);
}

/** The same for a browser context of Playwright. */
export async function signIn(context, base, fake, login = "octocat") {
  const cookies = (await signInOverHttp(base, fake, login)).map((line) => {
    const [pair, ...attributes] = line.split(";").map((part) => part.trim());
    const equals = pair.indexOf("=");
    const httpOnly = attributes.some((attribute) => /^httponly$/i.test(attribute));
    return { name: pair.slice(0, equals), value: pair.slice(equals + 1), url: base, httpOnly, sameSite: "Lax" };
  });
  await context.addCookies(cookies.filter(({ value }) => value !== ""));
}
