# Deployment Guide

CodeReview AI is a standard Next.js app, so it runs anywhere Node.js 22 or Docker runs. **Every environment variable is optional**: with none set it starts in [zero-key simulated mode](#zero-key-simulated-mode), and you add an AI provider key and a shared store when you want real reviews, demo credits that hold across instances and lasting share links. Below are the recommended options, easiest first.

| Option | Best for | Cost | Effort |
| --- | --- | --- | --- |
| [Vercel](#option-1-vercel-recommended) | Portfolio / personal projects, PR previews | Free (Hobby) | ~5 min |
| [Render / Railway](#option-2-render-or-railway) | Long-running server, simple dashboard | Free tier / usage-based | ~10 min |
| [Fly.io / Google Cloud Run](#option-3-flyio-or-google-cloud-run) | Containers, scale-to-zero, more control | Usage-based | ~15 min |

---

## Environment variables

All are read on the server at request time, never at build time, and none is exposed to the browser. `.env.example` lists them with comments; copy it to `.env.local` for local development. Empty values (`VAR=`) count as unset.

| Variable | Effect |
| --- | --- |
| `AI_PROVIDER` | `anthropic`, `openai` or `mock`. Unset: `anthropic` if `ANTHROPIC_API_KEY` is set, else `openai` if `OPENAI_API_KEY` is set, else `mock`. Naming `anthropic`/`openai` without its key is a configuration error (`/api/analyze` and `/api/review` answer 500, `/api/health` reports `degraded`). |
| `ANTHROPIC_API_KEY` | Enables the Anthropic provider (the default when set). Get one from the [Anthropic Console](https://console.anthropic.com/settings/keys). |
| `ANTHROPIC_MODEL` | Anthropic model ID. Default `claude-opus-5-5`. |
| `OPENAI_API_KEY` | Enables the OpenAI provider (Responses API). Get one from the [OpenAI dashboard](https://platform.openai.com/api-keys). |
| `OPENAI_MODEL` | OpenAI model ID. Default `gpt-5`. |
| `GITHUB_TOKEN` | Authenticates the GitHub API calls behind [GitHub PR reviews](#github-pr-reviews-apireview): 5,000 requests/hour. Unset: anonymous requests, 60 per hour and outbound IP. The website and `/api/mcp` review public repositories only, whatever the token can read, so a deployment needs no more than a fine-grained token with **Public repositories** (read-only) access. The CLI and the local MCP server read the same variable on your own machine and do review private repositories: there set **Contents** and **Pull requests** to Read-only on the selected repositories. The GitHub App does not use it. Create one at [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new). |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | When **both** are set, demo-credit counters and saved runs (share links) live in [Upstash Redis](https://upstash.com/) and are shared by every server instance. Otherwise each instance keeps its own in-memory store, which resets on restart. **Required in production** for credits and share links to hold across instances, and for [accounts](#accounts-sign-in-with-github) to work at all; see [Shared store with Upstash](#shared-store-with-upstash). |
| `RATE_LIMIT_PER_DAY` | Free live runs per visitor per UTC day on the server's AI key ([demo credits](#demo-credits-byok-and-share-links)), shared by `/api/review` (GitHub URLs and demo examples) and `/api/analyze` (snippets). Default `3`. Each client IP gets three times this. A credit is used when a run starts and is never refunded. Invalid or non-positive values fall back to the default. |
| `DEMO_DAILY_LIMIT` | Free live runs across all visitors per UTC day: the most the public demo can spend on your key in a day. Default `30`; invalid or non-positive values fall back to the default. |
| `DEMO_SIGNING_SECRET` | HMAC key that signs the visitor cookie (`cr_vid`) and hashes client IPs. At least 32 characters (shorter is a configuration error: `/api/health` reports `degraded`). Generate one with `openssl rand -base64 48`. Unset: a random secret per server process (`"signingSecret": "ephemeral"` in `/api/health`), so cookies stop verifying after a restart or on another instance and visitors get a new id (the IP and global caps still hold). **Set it in production.** |
| `SHARE_TTL_DAYS` | Days a finished run stays available at its share link `/r/<id>`. Integer 1-365, default `30`; invalid values fall back to the default. The in-memory store keeps runs for at most 24 hours whatever this says. |
| `SANDBOX_PROVIDER` | Sandbox for [sandbox proofs](#sandbox-proofs) in multi-agent runs: `auto` (default; Docker when the app is not on Vercel and Docker is ready, otherwise off), `docker`, `vercel` (opt-in, billed to your Vercel team) or `off`. Any other value turns proofs off with a reason that names the variable (never its value). |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | Vercel Sandbox credentials, read by the app only when `SANDBOX_PROVIDER=vercel` and it is **not** running on Vercel (on Vercel the deployment's OIDC token is used and these are ignored). All three are required there. `VERCEL_TOKEN` is a secret: it is redacted from run events and saved runs and never reported by `/api/health`; the two ids are identifiers. |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET` | Turn on the [GitHub App webhook](#github-app-webhook-apigithubwebhook) when **all three** are set and valid: the App ID (digits only), the App's PEM private key (multi-line, or one line with `\n` escapes; it must be the RSA key GitHub generates) and the webhook secret (trimmed). Otherwise `/api/github/webhook` answers `503` and nothing else changes. The key and the secret are redacted everywhere and never reported. Setup: [docs/GITHUB_APP.md](GITHUB_APP.md). |
| `GITHUB_APP_REVIEW_MODE` | Review mode of App reviews: `single-agent` (default) or `multi-agent` (case-insensitive; any other value means the default). App reviews never use a sandbox. |
| `GITHUB_APP_DAILY_LIMIT` | App review attempts per installation per UTC day. Positive integer, default `20`; invalid values fall back to the default. Nothing limits all installations together. |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `SESSION_SECRET` | Turn on [accounts](#accounts-sign-in-with-github) when **all three** are set and valid: the App's Client ID (not its App ID), a client secret from the App's settings, and a random value of at least 32 characters (`openssl rand -base64 48`) that signs cookies and encrypts the stored GitHub sign-ins. In production `PUBLIC_BASE_URL` and Upstash are required as well. Otherwise accounts are off and nothing else changes. Both secrets are redacted everywhere and never reported. Setup: [docs/GITHUB_APP.md](GITHUB_APP.md#sign-in-for-the-web-app). |
| `GITHUB_APP_SLUG` | The App's name in its address, `https://github.com/apps/<slug>`: lower-case letters, digits and hyphens. For the links to install the App and to change its repositories. Unset or invalid: people without an installation are told to ask the owner of the site. |
| `MCP_AUTH_TOKEN` | Protects the [MCP endpoint](#mcp-endpoint-apimcp). At least 32 characters (`openssl rand -hex 32`): every request needs `Authorization: Bearer <token>` and no demo credits are used. Unset: the endpoint is open and each review call uses one demo credit. Set but shorter than 32 characters: `/api/mcp` answers `503` (it never falls back to open). Redacted everywhere. |
| `PUBLIC_BASE_URL` | Public base URL for the share links (`<base>/r/<id>`) that MCP tools return, for example `https://reviews.example.com`. An absolute `http(s)` URL without credentials, query or fragment; anything else is ignored. Unset: `/api/mcp` uses the request's origin, which behind a proxy can be an internal address, so set it when self-hosting. With [accounts](#accounts-sign-in-with-github) its host is also the only one where people can sign in: required in production then, and `https` unless the host is `localhost`, `127.0.0.1` or `[::1]`. |

### Zero-key simulated mode

With no provider key the app uses a deterministic **Mock** provider: the same code always gets the same review, built from simple pattern checks, with no network calls. Every mock result is marked `simulated: true` in the API response and is labelled **Simulated** in the UI, so it is never mistaken for a real AI review. This is what CI, the tests and a fresh deploy without keys run on.

GitHub URL reviews work the same way: the Mock provider's default agent policy really fetches the pull request or repository from GitHub and drives the real agent tools (the diff or file list, up to 3 file reads, up to 5 pattern-based findings, then `finish`), so the review page shows a genuine event stream. Its findings come from simple heuristics, not an AI, and the run is labelled accordingly: the `done` event has `simulated: true` and its summary starts with "Simulated review".

Add `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` to switch to real reviews; no code change or rebuild is needed beyond restarting or redeploying so the new variables are picked up.

The bundled demo recordings (`demo/recordings/`, replayed by **Watch the recorded review** and at `/r/demo-<slug>`) are separate from the server's mode: they are files committed with the app, and those made with the Mock provider stay labelled **Simulated** whatever key the server has. `/api/health` reports how many are simulated (`demo.simulatedRecordings`); re-record them with `npm run record -- --live` (see [demo/README.md](../demo/README.md#recordings)).

### Demo credits, BYOK and share links

- **Demo credits.** Every live run on the server's AI key (`/api/review` and `/api/analyze`) uses one credit from three daily caps: per visitor (`RATE_LIMIT_PER_DAY`, tracked by the signed, HttpOnly `cr_vid` cookie), per client IP (three times that; IPs are stored only as HMAC hashes) and across all visitors (`DEMO_DAILY_LIMIT`). Counters reset at UTC midnight. When a cap is reached the run is refused with `429` and `{ "code": "credits_exhausted", "scope": "visitor" | "ip" | "global", "resetAt": "...", "byokAccepted": true }`. Responses carry `X-Demo-Credits-Remaining` and `X-Demo-Credits-Limit`; `GET /api/credits` reports the same without using a credit. Replays of recorded or shared runs never use credits.
- **Bring your own key (BYOK).** A request may carry `"byok": { "provider": "anthropic" | "openai", "apiKey": "..." }`. That run uses the visitor's key for that request only and skips credits. The key is never logged, stored, written to run events or saved with a share link (BYOK streams and saved runs are redacted of it), and the browser keeps it in the page's memory only. At most 20 of these runs per client IP and UTC day are saved, because no credit limits them; later ones finish without a share link (log line `Review run not saved as a share link: own_key_limit`).
- **Share links.** `/api/review` saves every run that is not cancelled, sanitized of keys and tokens, under a random 128-bit id sent up front in the `X-Share-Id` header; `/r/<id>` shows and replays it and `GET /api/runs/<id>` returns it as JSON, until `SHARE_TTL_DAYS` pass. A saved run is at most 512 KiB of JSON, the reviewed diff of a public pull request included. **Anyone with a link can view that run.** Runs of private repositories come only from a local MCP server that shares this deployment's store, or from before [the upgrade that refuses them](#production-checklist). Share pages and run JSON are sent with `X-Robots-Tag: noindex` and rendered per request, never from a shared cache, but treat a link as public. Snippet reviews are not saved.
- **What production needs.** Without Upstash each instance counts credits and saved own-key runs on its own (serverless platforms run many instances, so the real caps multiply) and a share link only opens on the instance that ran it, for at most 24 hours. Without `DEMO_SIGNING_SECRET` each instance signs cookies with its own random secret. So on Vercel or any multi-instance host, set [Upstash](#shared-store-with-upstash) and `DEMO_SIGNING_SECRET` (for example `openssl rand -base64 48 | npx vercel@latest env add DEMO_SIGNING_SECRET production`), then check `/api/health` for `"store": "upstash"` and `"signingSecret": "configured"`.
- **Client IPs behind proxies.** The per-IP caps (credits, saved own-key runs, [sign-in attempts](#accounts-sign-in-with-github)) use the first `X-Forwarded-For` entry (then `X-Real-IP`, then `CF-Connecting-IP`), hashed. Vercel overwrites `X-Forwarded-For` with the real client address, so it can't be spoofed there. Where clients reach the app directly, or through a proxy that appends to a client-sent `X-Forwarded-For` (nginx's `$proxy_add_x_forwarded_for`, Cloudflare), a client can choose that value and the per-IP caps no longer hold; the global cap (`DEMO_DAILY_LIMIT`) is still the hard ceiling on spend. On such hosts, have the proxy in front overwrite the header (nginx: `proxy_set_header X-Forwarded-For $remote_addr;`). With none of the three headers all visitors count as one address, and share its credits and its sign-in attempts.

### What is redacted

The events of a live review, saved runs, the diff sent to the page, MCP results, App reviews and everything the CLI prints have `[REDACTED]` in place of the configured keys, tokens and secrets, and of strings shaped like one (provider keys, GitHub, AWS and Slack tokens, bearer tokens, private keys). Two rules follow from who reads the result: a stranger who also wrote the reviewed text could put guesses in it and see which are hidden.

- A configured secret is only matched whole, never by a part of it.
- A configured secret under 20 characters is not redacted at all, because a value that short can be guessed. Real API keys and tokens are longer; generate `GITHUB_APP_WEBHOOK_SECRET` with `openssl rand -hex 32`.

### Health check

`GET /api/health` reports which modes the running server uses. It never returns key, token or signing-secret values. The start page shows visitors `model` and `sandbox` from it, or that results are simulated.

```bash
curl -s https://<your-app>/api/health
```

```json
{
  "status": "ok",
  "provider": "anthropic",
  "model": "claude-opus-5-5",
  "simulated": false,
  "store": "upstash",
  "commit": "3f2c1e0...",
  "demo": { "examples": 6, "recordings": 6, "simulatedRecordings": 6 },
  "credits": { "perVisitor": 3, "perIp": 9, "globalDaily": 30, "signingSecret": "configured" },
  "shareTtlDays": 30,
  "sandbox": { "available": false, "kind": null },
  "githubApp": { "configured": true },
  "mcp": { "auth": "token" },
  "accounts": { "enabled": true }
}
```

| Field | Meaning |
| --- | --- |
| `status` | `ok`, or `degraded` when the configuration is invalid (for example `AI_PROVIDER=openai` without `OPENAI_API_KEY`, a `UPSTASH_REDIS_REST_URL` that isn't an http(s) URL, or a `DEMO_SIGNING_SECRET` shorter than 32 characters). A degraded response is still HTTP 200, sets `provider`, `model`, `simulated`, `store`, `demo`, `credits`, `shareTtlDays`, `sandbox`, `githubApp`, `mcp` and `accounts` to `null`, and adds an `error` message that names the variable to fix (never its value). |
| `provider` / `model` | The provider and model `/api/analyze` and `/api/review` will use. |
| `simulated` | `true` when the Mock provider is active (zero-key mode). |
| `store` | `upstash` (shared credits and share links) or `memory` (per instance). |
| `commit` | `VERCEL_GIT_COMMIT_SHA` on Vercel deployments linked to Git; `null` elsewhere (local, Docker, and CLI deploys where Vercel doesn't set it). |
| `demo` | The bundled demo catalog: `examples`, `recordings` (examples with a bundled recording) and `simulatedRecordings` (of those, how many were made with the Mock provider). |
| `credits` | The daily caps in force (`perVisitor`, `perIp`, `globalDaily`) and `signingSecret`: `configured` when `DEMO_SIGNING_SECRET` is set, `ephemeral` when each process uses a random one. Never the secret itself. |
| `shareTtlDays` | `SHARE_TTL_DAYS` as applied (at most 1 day of it is kept on the `memory` store). |
| `sandbox` | Whether multi-agent runs get a sandbox for [proofs](#sandbox-proofs): `available` (`null` while that is being checked) and `kind` (`docker`, `vercel`, or `null` when unavailable). Never the reason, a token or an env value (run `npm run sandbox:check` on the host for the reason). The route waits at most 2 seconds for sandbox detection and otherwise answers `{ "available": null, "kind": null }` while the check carries on; a cold Docker check can take longer than that, so right after a start the field can read `null` and have an answer on the next call. Detection results are kept for 60 seconds. |
| `githubApp` | `configured`: `true` when `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_APP_WEBHOOK_SECRET` are all set and valid, so the [webhook](#github-app-webhook-apigithubwebhook) accepts deliveries. Never which variable is missing (the webhook's log line names it). |
| `mcp` | `auth`: how [`/api/mcp`](#mcp-endpoint-apimcp) authenticates: `token` (`MCP_AUTH_TOKEN` set, Bearer required), `credits` (no token: open, review calls use demo credits) or `misconfigured` (token shorter than 32 characters: every request answers `503`). |
| `accounts` | `enabled`: whether people can [sign in](#accounts-sign-in-with-github). Never which variable is missing (the server log names it). `true` does not prove that GitHub accepts the client ID and the secret: the first sign-in does. |

Responses are never cached (`Cache-Control: no-store`), so the endpoint is safe to use for uptime monitors. It does not report `GITHUB_TOKEN`; to check GitHub access, run the [stream check](#check-the-stream) below.

---

## GitHub PR reviews (`/api/review`)

`POST /api/review` takes `{ "url": "<GitHub pull request or repository URL>" }` and streams the review agent's run as Server-Sent Events: one `RunEvent` per frame (`id: <seq>`, `event: <type>`, `data: <json>`; `step_started`, `tool_call`, `tool_result` and `finding` events, schemas in `src/core/events.ts`), ending with `event: done` or, if the run fails, `event: error`. It also takes `{ "demo": "<slug>" }` for a bundled demo example, an optional `byok` (see [Demo credits, BYOK and share links](#demo-credits-byok-and-share-links)) and an optional `mode`: `"single-agent"` (default) or `"multi-agent"` (four specialists, merge and verifier, plus [sandbox proofs](#sandbox-proofs) when the server has a sandbox; [WEB_APP.md](WEB_APP.md#multi-agent-review-and-verification)). With `"extras": true` the stream also carries the reviewed diff and a confirmation that the run was saved ([frames](WEB_APP.md#post-apireview)). A repository that is not public ends the run with `source_not_found`, like one that does not exist. An invalid `mode` is a `400`. Invalid input (`400`, including any non-`github.com` URL), an oversized body (`413`), a body that isn't JSON (`415`), exhausted demo credits (`429`) and configuration errors (`500`) are answered with plain JSON `{ "error": string }` before anything streams. The server needs outbound HTTPS to `api.github.com`, and to the AI provider when a key is set.

What the host has to allow:

- **Node.js runtime, never cached.** The route sets `runtime = 'nodejs'` and `dynamic = 'force-dynamic'`.
- **Requests of up to 5 minutes.** Each run has hard limits: 240 seconds of agent wall time, 20 model turns, 60 tool calls, 400,000 tokens and 200,000 bytes per file (`DEFAULT_AGENT_LIMITS` in `src/core/agent/types.ts`). The route sets `maxDuration = 300` to leave room for the GitHub fetches before the first step and the final events. On Vercel that needs **Fluid compute**, the default on new projects (check Project → Settings → Functions); without it the Hobby plan caps functions at 60 seconds. On other hosts, every proxy and load balancer in front of the app must allow 5-minute responses (Cloud Run's default request timeout is 300 seconds).
- **Unbuffered streaming.** Responses carry `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform` (no caching, and no compression that would hold events back) and `X-Accel-Buffering: no` (nginx honours it by default), plus a `: ping` comment every 15 seconds so idle connections stay open. Any other proxy you add must pass the stream through without buffering, or the timeline only appears when the run ends.
- **GitHub API quota.** A run makes several GitHub API requests (pull request or repository metadata, the changed files, the file tree, one per file read). Anonymous requests are limited to 60 per hour per outbound IP, and serverless functions share outbound IPs with other projects, so set `GITHUB_TOKEN` in production. When GitHub refuses, the stream ends with an `event: error` frame whose code is `source_rate_limit`.

A run on the server's key uses one demo credit when it starts (the same budget as `/api/analyze`), whatever its outcome; BYOK runs use none. Every run that is not cancelled is saved for its share link (`X-Share-Id`).

### Check the stream

```bash
BASE=https://<your-app>
```

```bash
curl -N -X POST $BASE/api/review -H 'content-type: application/json' -d '{"url":"https://github.com/lawry98/codereview-ai/pull/1"}'
```

Frames arrive one by one while the agent works, and the output ends with an `event: done` frame followed by its `data:` line. To check only the event types:

```bash
curl -sN -X POST $BASE/api/review -H 'content-type: application/json' -d '{"url":"https://github.com/lawry98/codereview-ai/pull/1"}' | grep '^event:' | tail -n 1
```

It must print `event: done`. If it prints `event: error`, run the first command to see that frame's `data:` line: its `code` and `message` name the cause (for example `source_rate_limit`: set `GITHUB_TOKEN`). Without an AI key the `done` data contains `"simulated":true`; with one, `"simulated":false`. If everything arrives at once at the end, something between you and the app is buffering the response.

A multi-agent run is checked the same way with `-d '{"demo":"js-jwt-decode","mode":"multi-agent"}'` (a bundled example, so no GitHub requests). Its `done` data contains `"mode":"multi-agent"` and `"sandbox":"off"`, `"docker"` or `"vercel"`.

---

## GitHub App webhook (`/api/github/webhook`)

The optional [GitHub App](GITHUB_APP.md) posts one `COMMENT` review per pull request head commit on the repositories it is installed on. Registering and installing the App is done on GitHub by hand (step by step in [docs/GITHUB_APP.md](GITHUB_APP.md#set-up)); the deployment only needs the variables and a public HTTPS URL. In this build the App has only been exercised with the Mock provider and recorded or hand-written GitHub fixtures; no live delivery has been made (FOLLOWUPS P5-F01).

- **Variables.** `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_APP_WEBHOOK_SECRET` (all three, or the route answers `503`), optionally `GITHUB_APP_REVIEW_MODE` and `GITHUB_APP_DAILY_LIMIT` ([Environment variables](#environment-variables)). The private key can be added from its file: `npx vercel@latest env add GITHUB_APP_PRIVATE_KEY production < /path/to/<app>.private-key.pem`; where one line is required, use `\n` escapes (`awk '{printf "%s\\n", $0}' <file>`).
- **Webhook URL.** `https://<your-app>/api/github/webhook`, `POST` only. Point it at the public domain: per-deployment URLs may sit behind Deployment Protection, which GitHub cannot pass.
- **Runtime.** Node.js, never cached, `maxDuration = 300`. The route answers GitHub within milliseconds and runs the review after the response (`after()`), inside the same 300 seconds next to the 240-second run limit. On Vercel that needs **Fluid compute** (as for [`/api/review`](#github-pr-reviews-apireview)); without it a review can be cut off and nothing is posted.
- **Outbound access.** `api.github.com` (installation token, `GET /app`, the pull request, posting the review) and the AI provider when a key is set.
- **Shared store.** Set [Upstash](#shared-store-with-upstash) in production: the duplicate claim and the per-installation daily cap live in the store, so with the in-memory store they only hold per instance.
- **Check.** `/api/health` → `"githubApp": { "configured": true }`, then redeliver the App's `ping` from **Recent Deliveries** (expect `200` `{"ok":true}`). A `202` for a pull request only means "accepted": the outcome is the log line `GitHub App review posted|skipped|failed (installation <id>, <owner>/<repo>#<n>)...` ([log reference](GITHUB_APP.md#logs)).

## Accounts (sign in with GitHub)

With accounts, people keep a history of their reviews, start one from their pull requests, write private notes and post findings in their own name ([WEB_APP.md](WEB_APP.md#accounts)). They are off until you set them up: the steps on GitHub, the variables, who can sign in and what to test first are in [docs/GITHUB_APP.md](GITHUB_APP.md#sign-in-for-the-web-app). In this build sign-in and posting have only run against a fake GitHub and a fake Upstash.

- **When something is missing,** accounts are off as a whole: no **Sign in**, and `404` for their pages and API. Everything else works as before; a wrong value never stops the app.

  | Set | Result |
  | --- | --- |
  | None of `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `SESSION_SECRET` | Off, and nothing in the log. |
  | At least one of them, but not everything that is needed | Off. The log names what is missing or invalid, once per process: `Sign-in is off: missing or invalid SESSION_SECRET, PUBLIC_BASE_URL`. The line comes with the first request that asks, for example `/api/health`. |
  | All three, in development (`npm run dev`) | On, without `PUBLIC_BASE_URL` and Upstash. A restart signs everybody out and forgets their reviews. Open the app at `http://localhost:3000`: at `127.0.0.1` there is no sign-in. |
  | All three, in production (`npm start`, the Docker image, Vercel, previews included) | On with a valid `PUBLIC_BASE_URL` and Upstash, else off as above. |

- **One address.** Sign-in works on the host of `PUBLIC_BASE_URL` and nowhere else. On another address of the same deployment (a **preview deployment**, the `*.vercel.app` name beside your own domain, `www` beside the bare domain) there is no **Sign in**, and the account pages say where it works. Reviews work everywhere. Keep the account variables in Vercel's Production environment. To try sign-in before production, give another environment everything of its own: an App with that callback URL, `PUBLIC_BASE_URL` with an address that does not change per commit, `SESSION_SECRET` and an Upstash database.
- **Request limits.** Per client IP: 20 sign-in attempts per 10 minutes, and as many returns from GitHub. Per account and 10 minutes: 300 reads, 240 changes, 120 requests that ask GitHub and 10 posts, and at most 30 posts per day. The first one needs a proxy that sets `X-Forwarded-For` itself, as Vercel does. Without it, every visitor counts as the same one, or can invent an address: see [Client IPs behind proxies](#demo-credits-byok-and-share-links).
- **Request times.** The lists of repositories and pull requests and the preview of a post may take 60 seconds, a post 90 (`maxDuration` of their routes). A host or proxy that stops a post earlier leaves its findings marked as "not confirmed", although the review can be on GitHub.
- **What is stored.** GitHub's user id and user name; the reviews (what was reviewed, when, counts, score, cost); notes; the default for multi-agent reviews; and per sign-in the GitHub token, encrypted with a key from `SESSION_SECRET`. **Comments are plain text in your database:** other visitors never see them, but whoever can open the database can. How long all of it stays is in [WEB_APP.md](WEB_APP.md#settings-and-what-is-kept); the numbers are in `src/core/account/limits.ts`.
- **Changing a secret.** A new `SESSION_SECRET` signs everybody out and makes the stored GitHub tokens unreadable; reviews and notes stay. For a new client secret, generate a second one on GitHub, set it, redeploy, then delete the old one: nobody is signed out.
- **Log.** Only names of variables and of errors, never a token, an address or the text of a note:

  | Line | Meaning |
  | --- | --- |
  | `Sign-in is off: missing or invalid ...` | See above. |
  | `GitHub refused GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET or the callback URL, so nobody can sign in.` | Compare all three with the App's settings. |
  | `GitHub refused GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET, so no sign-in can be refreshed.` | The client secret was probably deleted on GitHub. |
  | `A sign-in failed: ...`, `An account request failed: ...`, `Could not read who is signed in: ...` | Usually the store did not answer. |
  | `A review was not added to the history: ...` | The review itself is saved, and its link works. |
  | `The data of an account was not deleted completely: ...` | The person was told to sign in and delete it again. |

- **Check.** `/api/health` → `"accounts": { "enabled": true }`, then the [first tests](GITHUB_APP.md#first-tests).

## MCP endpoint (`/api/mcp`)

Every deployment serves the [MCP server](MCP.md) at `https://<your-app>/api/mcp` (Streamable HTTP, stateless: each `POST` stands alone, replies are Server-Sent Events, `GET`/`DELETE` answer `405`). In this build it has only been exercised with the Mock provider, in tests and on a local production build; no real MCP client has connected yet (FOLLOWUPS P5-F02, P5-F06).

- **Authentication.** Set `MCP_AUTH_TOKEN` (at least 32 characters, `openssl rand -hex 32 | npx vercel@latest env add MCP_AUTH_TOKEN production`) to require `Authorization: Bearer <token>`; token holders use no demo credits. Without it the endpoint is open and each `review_pr` / `review_repo` call uses one [demo credit](#demo-credits-byok-and-share-links) (MCP clients keep no cookie, so the per-IP and global caps are what bind; `initialize`, `tools/list` and `get_run` are free). A token shorter than 32 characters makes every request answer `503`. There is no bring-your-own-key over MCP: reviews run on the deployment's key, or the Mock without one.
- **Share links.** Set `PUBLIC_BASE_URL` to the public URL (for example `https://<project>.vercel.app`) so the `shareUrl` the tools return points at it; otherwise the request's origin is used, which behind a proxy or under `next start` can be an internal address. Share links need [Upstash](#shared-store-with-upstash) to open on every instance.
- **Runtime.** Node.js, never cached, `maxDuration = 300` (Fluid compute on Vercel), request bodies up to 64 KiB, one JSON-RPC message per request (batches get `400`). Replies stream, so proxies must not buffer them (see [Unbuffered streaming](#github-pr-reviews-apireview)).
- **Browsers.** No CORS: the endpoint answers no `OPTIONS` preflight, so only server-side connectors and local clients can call it.
- **Check.** `/api/health` → `"mcp": { "auth": "token" }` (or `"credits"`), then the `initialize` request in [docs/MCP.md](MCP.md#check-it-with-curl).

---

## Sandbox proofs

In a multi-agent run, up to 2 kept `critical` or `warning` findings in JavaScript, TypeScript or Python files can be proven in a sandbox: a model-written, standard-library-only test runs against the pull request's code, then again after the proposed fix (the flow and the proof statuses are in [WEB_APP.md](WEB_APP.md#sandbox-proofs)). The feature is optional and **turns itself off** when no sandbox is available; reviews then run exactly as before, without proof cards. Only multi-agent runs use a sandbox: in the web app multi-agent `/api/review` runs, and multi-agent reviews from the MCP server (stdio and `/api/mcp`) and the CLI; the GitHub App, evals and demo recordings never do.

> **Status in this build:** no Docker daemon and no Vercel credentials were available, so neither adapter has started a real sandbox. Both are tested only against fake runners and a fake SDK. Run `npm run sandbox:check -- --smoke` on your own Docker host or Vercel team before you rely on proofs.

### Security model

- **Pull request code and model-written tests run only inside the sandbox**, never in the app's process or on the app's host.
- **No network** in the sandbox (Docker `--network none`; Vercel Sandbox network policy `deny-all`).
- **No secrets.** The sandbox gets no host environment variables (Docker sets only `HOME=/tmp`, `PYTHONDONTWRITEBYTECODE=1` and `NO_COLOR=1`; Vercel commands run with an empty environment), no mounts and no credentials. The Docker CLI process itself gets only `PATH`, `HOME`, `XDG_RUNTIME_DIR` and the `DOCKER_*` connection variables.
- **Non-root where possible.** Docker runs as uid 10001 with all capabilities dropped and `no-new-privileges`. Vercel commands run as the image's default non-root user with `sudo: false`, but the managed images may give that user passwordless `sudo`, so a test could still become root **inside** the VM: there the Firecracker microVM is the isolation boundary, together with deny-all egress, no secrets, no persistence and the 180-second lifetime.
- **Fixed commands.** The app runs only its own argument lists (`node --test <test>`, `node --experimental-strip-types --test <test>`, `python -m unittest -v <test>`, each under `timeout -s KILL`); the model chooses the test file's content and path (validated), never the command, and nothing passes through a host shell.
- **Bounded.** 1 CPU, 512 MB of memory (no swap), 128 processes, a 64 MB workspace, 30 seconds per command, 180 seconds per sandbox and 64 KiB of output (Docker). On Vercel only the CPU count and the lifetime can be set; memory, processes and disk follow the VM's own limits. At most 2 sandboxes per run, each removed (Docker) or stopped (Vercel) when its proof ends.
- **Untrusted output.** Test output and test code are truncated and redacted (key-shaped strings, plus the server's own secrets and a BYOK key before anything is streamed or saved), and the UI shows them as plain text.

### Choosing a provider

| `SANDBOX_PROVIDER` | Behaviour |
| --- | --- |
| unset / `auto` | Off on Vercel (`VERCEL` is set). Elsewhere Docker, when the `docker` CLI is on the app's `PATH`, the daemon answers and both images are present; otherwise off with a reason. |
| `docker` | Docker, also on hosts that set `VERCEL` (no Docker there, so it reports unavailable). |
| `vercel` | Vercel Sandbox. Never chosen automatically: it bills your Vercel team. |
| `off` | Off. |
| anything else | Off, with the reason "SANDBOX_PROVIDER must be one of auto, docker, vercel or off". |

### Self-hosted Docker

What the app needs:

1. **The `docker` CLI on the app's `PATH` and a reachable daemon.** The app drives Docker through the CLI (`docker run`, `docker exec`, `docker rm`), so the user that runs the app must be able to reach the daemon socket. **Access to the Docker socket is root-equivalent on that host**: anyone who controls the app process controls the host. Run the app on a dedicated host or VM that holds nothing else of value, or use [rootless Docker](https://docs.docker.com/engine/security/rootless/) (the app passes `DOCKER_HOST`, `DOCKER_CONTEXT` and `XDG_RUNTIME_DIR` through to the CLI). Docker Engine 20.10 or later is assumed.
2. **Both images, pulled beforehand.** Containers are started with `--pull never`, so a review never downloads anything:

   ```bash
   docker pull node:22-alpine
   ```

   ```bash
   docker pull python:3.12-alpine
   ```

   The tags are not pinned by digest yet; re-pull them to pick up updates.
3. **Run the app on the host itself** (`npm ci && npm run build && npm start`). The bundled `Dockerfile` image does not include the `docker` CLI, so inside it detection reports "Docker CLI not found" and proofs stay off. Mounting the host's Docker socket into the app's container would hand the app container root on the host; if you do it anyway, the same dedicated-host advice applies.

Each proof container is started with:

```
docker run -d --rm --name codereview-sbx-<uuid> --label codereview-ai.sandbox=1 --network none --user 10001:10001
  --cpus 1 --memory 512m --memory-swap 512m --pids-limit 128 --read-only
  --tmpfs /work:rw,exec,nosuid,size=64m,uid=10001,gid=10001,mode=0700 --tmpfs /tmp:rw,nosuid,size=16m
  --cap-drop ALL --security-opt no-new-privileges --pull never --workdir /work
  --env HOME=/tmp --env PYTHONDONTWRITEBYTECODE=1 --env NO_COLOR=1 <image> sleep 180
```

Files are written with `docker exec -i <id> tee` (no host paths), each command runs as `docker exec <id> timeout -s KILL <s> <argv>` with a host-side kill a few seconds later, and the container is removed with `docker rm -f` when the proof ends (`--rm` and the `sleep 180` lifetime remove it otherwise). To clean up leftovers, for example after the app was killed mid-proof:

```bash
docker ps -aq --filter label=codereview-ai.sandbox=1 | xargs -r docker rm -f
```

Check it (no AI key needed; `--smoke` starts two short-lived containers):

```bash
SANDBOX_PROVIDER=docker npm run sandbox:check -- --smoke
```

It prints `Sandbox: available (docker).`, then six checks per runtime (`node`, then `python`): the sandbox starts and accepts files, the fixed test fails on the buggy module, passes after the fix (`proof status: proven`), commands run as a non-root user, outbound connections fail, and no host AI/GitHub/Vercel/Upstash variable name is in the sandbox's environment. It ends with `Smoke checks: all 12 passed.` and exit code 0; any failed check is listed and the exit code is 1. Then set `SANDBOX_PROVIDER=docker` (or leave it unset for `auto`) in the app's environment and check `/api/health` for `"sandbox": { "available": true, "kind": "docker" }`.

### Vercel Sandbox

[Vercel Sandbox](https://vercel.com/docs/vercel-sandbox) runs each proof in an ephemeral Firecracker microVM through the official `@vercel/sandbox` SDK. It is **opt-in**: `auto` never picks it, because **each sandbox is billed to your Vercel team** (a multi-agent run creates at most 2; `sandbox:check -- --smoke` creates 2). Check your plan's Sandbox pricing and limits before you turn it on, and keep `DEMO_DAILY_LIMIT` in mind: every free multi-agent run on a public demo can create sandboxes.

On Vercel:

1. Add `SANDBOX_PROVIDER` with the value `vercel` to the project's Production environment (dashboard → Project → Settings → Environment Variables, or `npx vercel@latest env add SANDBOX_PROVIDER production`).
2. Redeploy. On Vercel the SDK authenticates with the deployment's **OIDC token**, which Vercel provides to functions: no token to create or store, and `VERCEL_TOKEN`/`VERCEL_ORG_ID`/`VERCEL_PROJECT_ID` are ignored there. If sandboxes fail to start, check that the project's OIDC federation setting is on.
3. Check `/api/health` for `"sandbox": { "available": true, "kind": "vercel" }` (on Vercel this needs no network call), then run a multi-agent review of a JavaScript, TypeScript or Python change and look for proof cards. A proof card with a sandbox error and no output means the sandbox could not start or failed; the review itself still finishes.

Elsewhere (local development, another host): set `SANDBOX_PROVIDER=vercel` and all three of `VERCEL_TOKEN` (create one at [vercel.com/account/tokens](https://vercel.com/account/tokens), scoped to the team), `VERCEL_ORG_ID` (the team id, `orgId` in `.vercel/project.json` after `npx vercel@latest link`) and `VERCEL_PROJECT_ID` (`projectId`). Keep `VERCEL` unset: the app treats any non-empty `VERCEL` as running on Vercel and then passes no credentials. A pulled `VERCEL_OIDC_TOKEN` alone is not used off Vercel. The SDK needs Node.js 22.19 or later (the rest of the app runs on 20.9+). Then:

```bash
SANDBOX_PROVIDER=vercel VERCEL_TOKEN=... VERCEL_ORG_ID=team_... VERCEL_PROJECT_ID=prj_... npm run sandbox:check -- --smoke
```

What the adapter asks for: the managed images `vercel/sandbox/node:22` and `vercel/sandbox/python:3.14`, 1 vCPU, a 180-second timeout, network policy `deny-all`, `persistent: false`, no environment, ports or source; every command runs with an empty environment, `sudo: false` and cwd `/vercel/sandbox`, through a small `sh` wrapper that prints the exit code after a per-run random marker (the code is read from that line, never from the SDK's own exit code). The SDK is loaded only when `SANDBOX_PROVIDER=vercel`, so a default deploy never runs it. Known gaps, to be checked against the real service:

- Memory, process count and disk cannot be set through SDK 5; the VM's own limits apply.
- The managed images may allow passwordless `sudo` for the default user (see [Security model](#security-model)).
- Before writing files, the adapter's `rm -f`/`mkdir -p` helper commands still trust the SDK's exit code; a failed helper can at worst turn a proof into a false "Fix failed", never a false pass.
- Python commands run without `PYTHONDONTWRITEBYTECODE`; a fix of exactly the same size written within the same second could run stale bytecode (again at worst a false "Fix failed").
- Code inside the sandbox runs as the same user as the wrapper, so a test written to attack it could read the marker and forge the exit line; this only counts if the SDK also loses the wrapper's own exit status at that moment.
- Disposal calls `stop()`; whether stopped sandboxes stay listed in the project is not yet known.

### Checking a sandbox

`npm run sandbox:check` prints the setting and whether a sandbox is available, and never starts one; `-- --smoke` also runs the fixed failing test, its fix and the isolation probes in each runtime (humans only: never in CI). It reads only the process environment (not `.env.local`) and never prints a credential value.

```
SANDBOX_PROVIDER: auto; not running on Vercel
Sandbox: unavailable. Docker sandbox unavailable: Docker daemon not reachable.
```

That is the output (exit code 2) on a machine with the Docker CLI but no running daemon. Other reasons name what is missing, after `Docker sandbox unavailable:` or `Vercel Sandbox unavailable:`: `Docker CLI not found`, `Docker image node:22-alpine is not present (run: docker pull node:22-alpine)`, `Vercel Sandbox needs VERCEL_TOKEN, VERCEL_ORG_ID and VERCEL_PROJECT_ID when not running on Vercel` (with `SANDBOX_PROVIDER=vercel` it also prints which of the three are `set` or `missing`). With `off`: `Sandbox proofs are turned off (SANDBOX_PROVIDER=off).`; on Vercel with `auto`: `Sandbox proofs are off on Vercel unless chosen: set SANDBOX_PROVIDER=vercel to use Vercel Sandbox.` Exit codes: `0` all checks passed (without `--smoke`: a sandbox is available), `1` a check failed or a usage error, `2` no sandbox is available.

---

## Option 1: Vercel (recommended)

Vercel is built by the Next.js team and needs no configuration for this project. Pick **one** of A or B to trigger production deploys. This repository's own project uses A: Vercel's Git integration deploys every push to `master` to production and gives every pull request a preview.

### A. Through the dashboard (Git integration)

1. Push this repository to GitHub (already done if you're reading this there).
2. Go to [vercel.com/new](https://vercel.com/new) and **Import** `codereview-ai`.
3. Vercel detects Next.js automatically. Leave the build settings as they are.
4. Under **Environment Variables**, add what you need (all optional; see [Environment variables](#environment-variables)):
   - `ANTHROPIC_API_KEY` and/or `OPENAI_API_KEY` for real reviews (without them the deploy runs in simulated mode)
   - `GITHUB_TOKEN` for GitHub PR reviews (strongly recommended: without it every function shares the anonymous limit of 60 GitHub requests per hour per IP; see [GitHub PR reviews](#github-pr-reviews-apireview))
   - `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` so demo credits and share links hold across instances
   - `DEMO_SIGNING_SECRET` (generate with `openssl rand -base64 48`) so visitor cookies verify on every instance
   - *(optional)* `AI_PROVIDER`, `ANTHROPIC_MODEL`, `OPENAI_MODEL`, `RATE_LIMIT_PER_DAY`, `DEMO_DAILY_LIMIT`, `SHARE_TTL_DAYS`
   - *(optional, billed)* `SANDBOX_PROVIDER=vercel` for [sandbox proofs](#vercel-sandbox) on Vercel Sandbox; without it proofs are off on Vercel
   - *(optional)* `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET` (plus `GITHUB_APP_REVIEW_MODE`, `GITHUB_APP_DAILY_LIMIT`) for the [GitHub App](#github-app-webhook-apigithubwebhook); `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `SESSION_SECRET` (plus `GITHUB_APP_SLUG`) for [accounts](#accounts-sign-in-with-github), Production environment only; `MCP_AUTH_TOKEN` and `PUBLIC_BASE_URL` for the [MCP endpoint](#mcp-endpoint-apimcp)
5. Click **Deploy**. You'll get a URL like `https://codereview-ai-<you>.vercel.app`. Open `/api/health` on it to confirm the modes.

From then on:

- Every push to `master` triggers a **production** deployment.
- Every other branch or pull request gets its own **preview** URL, so you can test changes before merging.

Or use the one-click button, which clones the repo and prompts for an Anthropic key:

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Flawry98%2Fcodereview-ai&env=ANTHROPIC_API_KEY&envDescription=Anthropic%20API%20key%20used%20for%20code%20reviews&envLink=https%3A%2F%2Fconsole.anthropic.com%2Fsettings%2Fkeys)

### B. Through the Vercel CLI

```bash
npm i -g vercel
```

```bash
vercel link
```

```bash
vercel env add ANTHROPIC_API_KEY production
```

```bash
vercel --prod
```

Repeat `vercel env add <NAME> production` for any other variable you want (for example `GITHUB_TOKEN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `DEMO_DAILY_LIMIT` and `SHARE_TTL_DAYS`). For the cookie signing secret, generate and add it in one go:

```bash
openssl rand -base64 48 | vercel env add DEMO_SIGNING_SECRET production
```

### Shared store with Upstash

Without Upstash each serverless instance keeps its own in-memory store, which resets on cold starts: demo credits are counted per instance and a share link only opens on the instance that ran it, for at most 24 hours. To share them:

1. In the Vercel dashboard open the project → **Storage** → **Create Database**, and pick **Upstash for Redis** from the Marketplace (or create a database at [console.upstash.com](https://console.upstash.com)).
2. Make sure the project has `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (the database's REST URL and REST token). If the integration created them under other names (for example `KV_REST_API_URL` / `KV_REST_API_TOKEN`), add the two `UPSTASH_*` variables with the same values; the app only reads the `UPSTASH_*` names.
3. Redeploy, then check that `/api/health` shows `"store": "upstash"`.

### Nice extras on Vercel

- **Custom domain:** Project → Settings → Domains.
- **Rename the URL:** Project → Settings → General → Project Name controls the `*.vercel.app` subdomain.
- **Analytics:** enable Web Analytics in the project dashboard for page-view stats.
- **Function duration:** `/api/analyze` sets `maxDuration = 60` seconds, which every plan allows. If reviews of very large files time out (`504` in the logs), raise it in `src/app/api/analyze/route.ts` to whatever your plan permits; with Fluid compute that's up to 300 seconds. `/api/review`, `/api/github/webhook` and `/api/mcp` already set `maxDuration = 300` and need Fluid compute (see [GitHub PR reviews](#github-pr-reviews-apireview)).

> **Note:** Vercel's Hobby plan is for non-commercial use. For a portfolio project that's fine; move to Pro if you monetize it.

---

## Option 2: Render or Railway

Both platforms deploy straight from GitHub using the included `Dockerfile`.

### Render

1. [dashboard.render.com](https://dashboard.render.com) → **New → Web Service** → connect the repo.
2. Pick **Docker** as the runtime. Render builds the included `Dockerfile` and no build or start commands are needed.
3. Add the environment variables you need (for real reviews, `ANTHROPIC_API_KEY` and/or `OPENAI_API_KEY`), and set the health check path to `/api/health`.
4. Deploy. Note that free instances sleep when idle, so the first request after a while is slow.

### Railway

1. [railway.com/new](https://railway.com/new) → **Deploy from GitHub repo**.
2. Railway detects the `Dockerfile` automatically.
3. Add your environment variables under **Variables**, then generate a public domain under **Settings → Networking**. Set the healthcheck path to `/api/health` under **Settings → Deploy**.

---

## Option 3: Fly.io or Google Cloud Run

These run the Docker image and can scale to zero when there's no traffic. With several instances, set the `UPSTASH_*` variables and `DEMO_SIGNING_SECRET` so demo credits and share links are shared.

### Fly.io

```bash
fly launch --no-deploy
```

```bash
fly secrets set ANTHROPIC_API_KEY=sk-ant-...
```

```bash
fly deploy
```

`fly launch` detects the `Dockerfile` and writes a `fly.toml`. Make sure `internal_port = 3000`. Add an HTTP check on `/api/health` under `[[http_service.checks]]` if you want Fly to monitor it.

### Google Cloud Run

```bash
gcloud run deploy codereview-ai \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --port 3000 \
  --set-env-vars ANTHROPIC_API_KEY=sk-ant-...
```

For production, store keys in Secret Manager and pass them with `--set-secrets` instead of `--set-env-vars`.

---

## Running the Docker image anywhere

```bash
docker build -t codereview-ai .
```

Zero-key simulated mode:

```bash
docker run -p 3000:3000 codereview-ai
```

With a real provider and shared store:

```bash
docker run -p 3000:3000 -e ANTHROPIC_API_KEY=sk-ant-... -e GITHUB_TOKEN=github_pat_... -e UPSTASH_REDIS_REST_URL=https://... -e UPSTASH_REDIS_REST_TOKEN=... -e DEMO_SIGNING_SECRET="$(openssl rand -base64 48)" codereview-ai
```

```bash
curl -s http://localhost:3000/api/health
```

The image uses Next.js [standalone output](https://nextjs.org/docs/app/api-reference/config/next-config-js/output), runs as a non-root user, and listens on `$PORT` (default `3000`). It contains no `docker` CLI, so [sandbox proofs](#sandbox-proofs) on Docker are off in it (`/api/health` shows `"sandbox": { "available": false, "kind": null }`); for Docker proofs run the app on a dedicated host instead ([Self-hosted Docker](#self-hosted-docker)), or pass `-e SANDBOX_PROVIDER=vercel` and the three `VERCEL_*` credentials for Vercel Sandbox. The image serves the web app, the GitHub App webhook and `/api/mcp`; it does not contain the `codereview` and `codereview-mcp` bins (build those from a clone: [docs/CLI.md](CLI.md), [docs/MCP.md](MCP.md)).

---

## Production checklist

- [ ] **Check `/api/health` after every deploy.** `provider`, `simulated` and `store` should be what you expect. `"simulated": true` means no provider key reached the server; `"status": "degraded"` names the variable to fix.
- [ ] **Set `GITHUB_TOKEN`** (read-only) so GitHub PR reviews don't run into the anonymous 60 requests/hour limit, then run the [stream check](#check-the-stream): the last event must be `event: done`.
- [ ] **Set spend limits** in the [Anthropic Console](https://console.anthropic.com/settings/limits) and/or the [OpenAI dashboard](https://platform.openai.com/settings/organization/limits). This is your real safety net against unexpected bills.
- [ ] **Tune the demo credits.** `RATE_LIMIT_PER_DAY` (default 3 free live runs per visitor per day, 3x per IP) and `DEMO_DAILY_LIMIT` (default 30 across all visitors) bound what the public demo spends on your key; visitors with their own key (BYOK) are not capped.
- [ ] **Share credits and share links across instances.** Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` ([see above](#shared-store-with-upstash)) so every instance uses the same counts, they survive cold starts, and share links open everywhere for `SHARE_TTL_DAYS`. Without them each instance counts and stores on its own, which only deters casual abuse. Credit checks increment atomically, so concurrent requests are never allowed past a cap.
- [ ] **Set `DEMO_SIGNING_SECRET`** (`openssl rand -base64 48`) so visitor cookies verify on every instance and after restarts; `/api/health` should show `"signingSecret": "configured"`.
- [ ] **Decide on sandbox proofs.** Leave them off (the default on Vercel and wherever Docker is not ready), or enable them deliberately: Docker only on a dedicated host or with rootless Docker, Vercel Sandbox only with `SANDBOX_PROVIDER=vercel` and a look at its billing. Run `npm run sandbox:check -- --smoke` where they will run, then check `/api/health` → `sandbox` ([Sandbox proofs](#sandbox-proofs)).
- [ ] **Know what share links expose.** Anyone with a `/r/<id>` link can view that run, with its diff, until `SHARE_TTL_DAYS` pass.
- [ ] **When you upgrade an older deployment.** The website and `/api/mcp` now refuse private repositories; use the CLI, the local MCP server or the GitHub App for them. Runs of private repositories that were saved before stay open to anyone with the link until they expire. If the deployment was public and ran a version before commit `30b522e`, replace its provider keys and `GITHUB_TOKEN` after the upgrade: [redaction](#what-is-redacted) hid parts of configured secrets then, and a visitor could find a key step by step. The other configured secrets could be found the same way. Pages of the app can no longer be shown in a frame on another site.
- [ ] **GitHub App (if used).** Set the three `GITHUB_APP_*` credentials and Upstash, check `/api/health` → `"githubApp": { "configured": true }`, redeliver the `ping` (expect `200`), and pick `GITHUB_APP_DAILY_LIMIT` with your AI spend in mind ([GitHub App webhook](#github-app-webhook-apigithubwebhook)).
- [ ] **Accounts (if used).** Set the three variables, `PUBLIC_BASE_URL` and Upstash, check `/api/health` → `"accounts": { "enabled": true }`, decide [who can sign in](GITHUB_APP.md#who-can-sign-in) before you make the App public, and run the [first tests](GITHUB_APP.md#first-tests) on a test repository. On a self-hosted server, have the proxy set `X-Forwarded-For` itself ([Accounts](#accounts-sign-in-with-github)).
- [ ] **Decide how `/api/mcp` is exposed.** Open (review calls use demo credits) or token-protected with `MCP_AUTH_TOKEN` (at least 32 characters); `/api/health` → `mcp.auth` shows which (`misconfigured` means every request is refused). Set `PUBLIC_BASE_URL` so returned share links use your public URL ([MCP endpoint](#mcp-endpoint-apimcp)).
- [ ] **Never expose keys client-side.** Don't rename them to `NEXT_PUBLIC_*`; they're only read on the server.
- [ ] **Watch the logs.** Configuration errors, provider errors and AI output that fails validation are logged with `console.error` (never with key values) and appear in your platform's log viewer.
