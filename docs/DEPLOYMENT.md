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
| `GITHUB_TOKEN` | Authenticates the GitHub API calls behind [GitHub PR reviews](#github-pr-reviews-apireview): 5,000 requests/hour and private repositories the token can read. Unset: anonymous requests, public repositories only, 60 requests/hour per outbound IP. Read access is enough: a fine-grained token with **Public repositories** (read-only) access, or, for private repos, **Contents** and **Pull requests** set to Read-only on the selected repositories. Create one at [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new). |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | When **both** are set, demo-credit counters and saved runs (share links) live in [Upstash Redis](https://upstash.com/) and are shared by every server instance. Otherwise each instance keeps its own in-memory store, which resets on restart. **Required in production** for credits and share links to hold across instances; see [Shared store with Upstash](#shared-store-with-upstash). |
| `RATE_LIMIT_PER_DAY` | Free live runs per visitor per UTC day on the server's AI key ([demo credits](#demo-credits-byok-and-share-links)), shared by `/api/review` (GitHub URLs and demo examples) and `/api/analyze` (snippets). Default `3`. Each client IP gets three times this. A credit is used when a run starts and is never refunded. Invalid or non-positive values fall back to the default. |
| `DEMO_DAILY_LIMIT` | Free live runs across all visitors per UTC day: the most the public demo can spend on your key in a day. Default `30`; invalid or non-positive values fall back to the default. |
| `DEMO_SIGNING_SECRET` | HMAC key that signs the visitor cookie (`cr_vid`) and hashes client IPs. At least 32 characters (shorter is a configuration error: `/api/health` reports `degraded`). Generate one with `openssl rand -base64 48`. Unset: a random secret per server process (`"signingSecret": "ephemeral"` in `/api/health`), so cookies stop verifying after a restart or on another instance and visitors get a new id (the IP and global caps still hold). **Set it in production.** |
| `SHARE_TTL_DAYS` | Days a finished run stays available at its share link `/r/<id>`. Integer 1-365, default `30`; invalid values fall back to the default. The in-memory store keeps runs for at most 24 hours whatever this says. |

The deploy workflow also uses three **GitHub Actions secrets**: `VERCEL_TOKEN`, `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`. They are not app variables; see [Option 1C](#c-through-the-github-actions-deploy-workflow).

### Zero-key simulated mode

With no provider key the app uses a deterministic **Mock** provider: the same code always gets the same review, built from simple pattern checks, with no network calls. Every mock result is marked `simulated: true` in the API response and carries a **Simulated** badge in the UI, so it is never mistaken for a real AI review. This is what CI, the tests and a fresh deploy without keys run on.

GitHub URL reviews work the same way: the Mock provider's default agent policy really fetches the pull request or repository from GitHub and drives the real agent tools (the diff or file list, up to 3 file reads, up to 5 pattern-based findings, then `finish`), so the live timeline shows a genuine event stream. Its findings come from simple heuristics, not an AI, and the run is labelled accordingly: the `done` event has `simulated: true` and its summary starts with "Simulated review".

Add `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` to switch to real reviews; no code change or rebuild is needed beyond restarting or redeploying so the new variables are picked up.

The bundled demo recordings (`demo/recordings/`, replayed by **Watch recorded run** and at `/r/demo-<slug>`) are separate from the server's mode: they are files committed with the app, and those made with the Mock provider stay labelled **Simulated** whatever key the server has. `/api/health` reports how many are simulated (`demo.simulatedRecordings`); re-record them with `npm run record -- --live` (see the README, "Recordings").

### Demo credits, BYOK and share links

- **Demo credits.** Every live run on the server's AI key (`/api/review` and `/api/analyze`) uses one credit from three daily caps: per visitor (`RATE_LIMIT_PER_DAY`, tracked by the signed, HttpOnly `cr_vid` cookie), per client IP (three times that; IPs are stored only as HMAC hashes) and across all visitors (`DEMO_DAILY_LIMIT`). Counters reset at UTC midnight. When a cap is reached the run is refused with `429` and `{ "code": "credits_exhausted", "scope": "visitor" | "ip" | "global", "resetAt": "...", "byokAccepted": true }`. Responses carry `X-Demo-Credits-Remaining` and `X-Demo-Credits-Limit`; `GET /api/credits` reports the same without using a credit. Replays of recorded or shared runs never use credits.
- **Bring your own key (BYOK).** A request may carry `"byok": { "provider": "anthropic" | "openai", "apiKey": "..." }`. That run uses the visitor's key for that request only and skips credits. The key is never logged, stored, written to run events or saved with a share link (BYOK streams and saved runs are redacted of it), and the browser keeps it in the tab's memory only.
- **Share links.** `/api/review` saves every run that is not cancelled, sanitized of keys and tokens, under a random 128-bit id sent up front in the `X-Share-Id` header; `/r/<id>` shows and replays it and `GET /api/runs/<id>` returns it as JSON, until `SHARE_TTL_DAYS` pass. **Anyone with a link can view that run, including runs of private repositories.** Share pages and run JSON are sent with `X-Robots-Tag: noindex` and rendered per request, never from a shared cache, but treat a link as public. Snippet reviews are not saved.
- **What production needs.** Without Upstash each instance counts credits on its own (serverless platforms run many instances, so the real caps multiply) and a share link only opens on the instance that ran it, for at most 24 hours. Without `DEMO_SIGNING_SECRET` each instance signs cookies with its own random secret. So on Vercel or any multi-instance host, set [Upstash](#shared-store-with-upstash) and `DEMO_SIGNING_SECRET` (for example `openssl rand -base64 48 | npx vercel@latest env add DEMO_SIGNING_SECRET production`), then check `/api/health` for `"store": "upstash"` and `"signingSecret": "configured"`.
- **Client IPs behind proxies.** The per-IP cap uses the first `X-Forwarded-For` entry (then `X-Real-IP`, then `CF-Connecting-IP`), hashed. Vercel overwrites `X-Forwarded-For` with the real client address, so it can't be spoofed there. Where clients reach the app directly, or through a proxy that appends to a client-sent `X-Forwarded-For` (nginx's `$proxy_add_x_forwarded_for`, Cloudflare), a client can choose that value and the per-IP cap no longer holds; the global cap (`DEMO_DAILY_LIMIT`) is still the hard ceiling on spend. On such hosts, have the proxy in front overwrite the header (nginx: `proxy_set_header X-Forwarded-For $remote_addr;`).

### Health check

`GET /api/health` reports which modes the running server uses. It never returns key, token or signing-secret values.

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
  "shareTtlDays": 30
}
```

| Field | Meaning |
| --- | --- |
| `status` | `ok`, or `degraded` when the configuration is invalid (for example `AI_PROVIDER=openai` without `OPENAI_API_KEY`, a `UPSTASH_REDIS_REST_URL` that isn't an http(s) URL, or a `DEMO_SIGNING_SECRET` shorter than 32 characters). A degraded response is still HTTP 200, sets `provider`, `model`, `simulated`, `store`, `demo`, `credits` and `shareTtlDays` to `null`, and adds an `error` message that names the variable to fix (never its value). |
| `provider` / `model` | The provider and model `/api/analyze` and `/api/review` will use. |
| `simulated` | `true` when the Mock provider is active (zero-key mode). |
| `store` | `upstash` (shared credits and share links) or `memory` (per instance). |
| `commit` | `VERCEL_GIT_COMMIT_SHA` on Vercel deployments linked to Git; `null` elsewhere (local, Docker, and CLI deploys where Vercel doesn't set it). |
| `demo` | The bundled demo catalog: `examples`, `recordings` (examples with a bundled recording) and `simulatedRecordings` (of those, how many were made with the Mock provider). |
| `credits` | The daily caps in force (`perVisitor`, `perIp`, `globalDaily`) and `signingSecret`: `configured` when `DEMO_SIGNING_SECRET` is set, `ephemeral` when each process uses a random one. Never the secret itself. |
| `shareTtlDays` | `SHARE_TTL_DAYS` as applied (at most 1 day of it is kept on the `memory` store). |

Responses are never cached (`Cache-Control: no-store`), so the endpoint is safe to use for uptime monitors. It does not report `GITHUB_TOKEN`; to check GitHub access, run the [stream check](#check-the-stream) below.

---

## GitHub PR reviews (`/api/review`)

`POST /api/review` takes `{ "url": "<GitHub pull request or repository URL>" }` and streams the review agent's run as Server-Sent Events: one `RunEvent` per frame (`id: <seq>`, `event: <type>`, `data: <json>`; `step_started`, `tool_call`, `tool_result` and `finding` events, schemas in `src/core/events.ts`), ending with `event: done` or, if the run fails, `event: error`. It also takes `{ "demo": "<slug>" }` for a bundled demo example, and an optional `byok` (see [Demo credits, BYOK and share links](#demo-credits-byok-and-share-links)). Invalid input (`400`, including any non-`github.com` URL), an oversized body (`413`), a body that isn't JSON (`415`), exhausted demo credits (`429`) and configuration errors (`500`) are answered with plain JSON `{ "error": string }` before anything streams. The server needs outbound HTTPS to `api.github.com`, and to the AI provider when a key is set.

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

---

## Option 1: Vercel (recommended)

Vercel is built by the Next.js team and needs no configuration for this project. Pick **one** of A, B or C to trigger production deploys; if you use C, turn off A's automatic Git deployments so each push isn't deployed twice.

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

### C. Through the GitHub Actions deploy workflow

`.github/workflows/deploy.yml` deploys to Vercel production on every push to `master` and on manual runs (**Actions → Deploy → Run workflow**). It only runs when the `VERCEL_TOKEN` secret exists: without it, the first step posts a "Deploy skipped" notice and the run succeeds, so forks and fresh clones stay green.

When enabled, it runs `vercel pull --yes --environment=production`, `vercel build --prod` and `vercel deploy --prebuilt --prod`, then calls `/api/health` on the new deployment. The run fails if the health check can't be reached or reports `degraded`, and the job summary shows the deployment URL and the health response.

Setup:

1. Create the Vercel project and link it locally (this writes `.vercel/project.json`, which is git-ignored):

   ```bash
   npx vercel@latest link
   ```

2. Add the app's environment variables to the project's **Production** environment (dashboard → Project → Settings → Environment Variables, or `npx vercel@latest env add <NAME> production`). `vercel pull` copies them into the build.
3. Create a token at [vercel.com/account/tokens](https://vercel.com/account/tokens), and read `orgId` and `projectId` from `.vercel/project.json`:

   ```bash
   cat .vercel/project.json
   ```

4. Add three repository secrets (GitHub → Settings → Secrets and variables → Actions → **New repository secret**), or with the GitHub CLI:

   ```bash
   gh secret set VERCEL_TOKEN
   ```

   ```bash
   gh secret set VERCEL_ORG_ID --body "<orgId>"
   ```

   ```bash
   gh secret set VERCEL_PROJECT_ID --body "<projectId>"
   ```

5. Recommended: set the production URL as a repository **variable** so the health check calls the public production domain. Vercel Deployment Protection can put each deployment's own URL behind a login, which would make the check fail with 401.

   ```bash
   gh variable set PRODUCTION_URL --body "https://<your-project>.vercel.app"
   ```

   Alternatively, enable **Protection Bypass for Automation** (Project → Settings → Deployment Protection) and store that value as the `VERCEL_AUTOMATION_BYPASS_SECRET` repository secret; the workflow then checks the per-deployment URL with the bypass header.
6. If the project is also connected to Git (option A), disable its automatic deployments (Project → Settings → Git) so pushes deploy only once.
7. Run it: **Actions → Deploy → Run workflow**, or:

   ```bash
   gh workflow run deploy.yml --ref master
   ```

   ```bash
   gh run watch
   ```

If `VERCEL_TOKEN` is set but `VERCEL_ORG_ID` or `VERCEL_PROJECT_ID` is missing, the first step fails with an error that says so.

### Shared store with Upstash

Without Upstash each serverless instance keeps its own in-memory store, which resets on cold starts: demo credits are counted per instance and a share link only opens on the instance that ran it, for at most 24 hours. To share them:

1. In the Vercel dashboard open the project → **Storage** → **Create Database**, and pick **Upstash for Redis** from the Marketplace (or create a database at [console.upstash.com](https://console.upstash.com)).
2. Make sure the project has `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (the database's REST URL and REST token). If the integration created them under other names (for example `KV_REST_API_URL` / `KV_REST_API_TOKEN`), add the two `UPSTASH_*` variables with the same values; the app only reads the `UPSTASH_*` names.
3. Redeploy, then check that `/api/health` shows `"store": "upstash"`.

### Nice extras on Vercel

- **Custom domain:** Project → Settings → Domains.
- **Rename the URL:** Project → Settings → General → Project Name controls the `*.vercel.app` subdomain.
- **Analytics:** enable Web Analytics in the project dashboard for page-view stats.
- **Function duration:** `/api/analyze` sets `maxDuration = 60` seconds, which every plan allows. If reviews of very large files time out (`504` in the logs), raise it in `src/app/api/analyze/route.ts` to whatever your plan permits; with Fluid compute that's up to 300 seconds. `/api/review` already sets `maxDuration = 300` and needs Fluid compute (see [GitHub PR reviews](#github-pr-reviews-apireview)).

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

The image uses Next.js [standalone output](https://nextjs.org/docs/app/api-reference/config/next-config-js/output), runs as a non-root user, and listens on `$PORT` (default `3000`).

---

## Production checklist

- [ ] **Check `/api/health` after every deploy.** `provider`, `simulated` and `store` should be what you expect. `"simulated": true` means no provider key reached the server; `"status": "degraded"` names the variable to fix.
- [ ] **Set `GITHUB_TOKEN`** (read-only) so GitHub PR reviews don't run into the anonymous 60 requests/hour limit, then run the [stream check](#check-the-stream): the last event must be `event: done`.
- [ ] **Set spend limits** in the [Anthropic Console](https://console.anthropic.com/settings/limits) and/or the [OpenAI dashboard](https://platform.openai.com/settings/organization/limits). This is your real safety net against unexpected bills.
- [ ] **Tune the demo credits.** `RATE_LIMIT_PER_DAY` (default 3 free live runs per visitor per day, 3x per IP) and `DEMO_DAILY_LIMIT` (default 30 across all visitors) bound what the public demo spends on your key; visitors with their own key (BYOK) are not capped.
- [ ] **Share credits and share links across instances.** Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` ([see above](#shared-store-with-upstash)) so every instance uses the same counts, they survive cold starts, and share links open everywhere for `SHARE_TTL_DAYS`. Without them each instance counts and stores on its own, which only deters casual abuse. Credit checks increment atomically, so concurrent requests are never allowed past a cap.
- [ ] **Set `DEMO_SIGNING_SECRET`** (`openssl rand -base64 48`) so visitor cookies verify on every instance and after restarts; `/api/health` should show `"signingSecret": "configured"`.
- [ ] **Know what share links expose.** Anyone with a `/r/<id>` link can view that run, private-repository runs included, until `SHARE_TTL_DAYS` pass.
- [ ] **Never expose keys client-side.** Don't rename them to `NEXT_PUBLIC_*`; they're only read on the server.
- [ ] **Watch the logs.** Configuration errors, provider errors and AI output that fails validation are logged with `console.error` (never with key values) and appear in your platform's log viewer.
