# Deployment Guide

CodeReview AI is a standard Next.js app with a single server-side API route, and its only secret is `ANTHROPIC_API_KEY`. That means it runs anywhere Node.js or Docker runs. Below are the recommended options, easiest first.

| Option | Best for | Cost | Effort |
| --- | --- | --- | --- |
| [Vercel](#option-1-vercel-recommended) | Portfolio / personal projects, PR previews | Free (Hobby) | ~5 min |
| [Render / Railway](#option-2-render-or-railway) | Long-running server, simple dashboard | Free tier / usage-based | ~10 min |
| [Fly.io / Google Cloud Run](#option-3-flyio-or-google-cloud-run) | Containers, scale-to-zero, more control | Usage-based | ~15 min |

---

## Option 1: Vercel (recommended)

Vercel is built by the Next.js team and needs no configuration for this project.

### A. Through the dashboard (Git integration)

1. Push this repository to GitHub (already done if you're reading this there).
2. Go to [vercel.com/new](https://vercel.com/new) and **Import** `codereview-ai`.
3. Vercel detects Next.js automatically. Leave the build settings as they are.
4. Under **Environment Variables**, add:
   - `ANTHROPIC_API_KEY` = your key from the [Anthropic Console](https://console.anthropic.com/settings/keys)
   - *(optional)* `RATE_LIMIT_PER_DAY` = e.g. `5`
5. Click **Deploy**. You'll get a URL like `https://codereview-ai-<you>.vercel.app`.

From then on:

- Every push to `master` triggers a **production** deployment.
- Every other branch or pull request gets its own **preview** URL, so you can test changes before merging.

Or use the one-click button, which clones the repo and prompts for the key:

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

### Nice extras on Vercel

- **Custom domain:** Project → Settings → Domains.
- **Rename the URL:** Project → Settings → General → Project Name controls the `*.vercel.app` subdomain.
- **Analytics:** enable Web Analytics in the project dashboard for page-view stats.
- **Function duration:** `/api/analyze` sets `maxDuration = 60` seconds, which every plan allows. If reviews of very large files time out (`504` in the logs), raise it in `src/app/api/analyze/route.ts` to whatever your plan permits; with Fluid compute that's up to 300 seconds.

> **Note:** Vercel's Hobby plan is for non-commercial use. For a portfolio project that's fine; move to Pro if you monetize it.

---

## Option 2: Render or Railway

Both platforms deploy straight from GitHub using the included `Dockerfile`.

### Render

1. [dashboard.render.com](https://dashboard.render.com) → **New → Web Service** → connect the repo.
2. Pick **Docker** as the runtime. Render builds the included `Dockerfile` and no build or start commands are needed.
3. Add the `ANTHROPIC_API_KEY` environment variable.
4. Deploy. Note that free instances sleep when idle, so the first request after a while is slow.

### Railway

1. [railway.com/new](https://railway.com/new) → **Deploy from GitHub repo**.
2. Railway detects the `Dockerfile` automatically.
3. Add `ANTHROPIC_API_KEY` under **Variables**, then generate a public domain under **Settings → Networking**.

---

## Option 3: Fly.io or Google Cloud Run

These run the Docker image and can scale to zero when there's no traffic.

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

`fly launch` detects the `Dockerfile` and writes a `fly.toml`. Make sure `internal_port = 3000`.

### Google Cloud Run

```bash
gcloud run deploy codereview-ai \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --port 3000 \
  --set-env-vars ANTHROPIC_API_KEY=sk-ant-...
```

For production, store the key in Secret Manager and pass it with `--set-secrets` instead of `--set-env-vars`.

---

## Running the Docker image anywhere

```bash
docker build -t codereview-ai .
```

```bash
docker run -p 3000:3000 -e ANTHROPIC_API_KEY=sk-ant-... codereview-ai
```

The image uses Next.js [standalone output](https://nextjs.org/docs/app/api-reference/config/next-config-js/output), runs as a non-root user, and listens on `$PORT` (default `3000`).

---

## Production checklist

- [ ] **Set a spend limit** in the [Anthropic Console](https://console.anthropic.com/settings/limits). This is your real safety net against unexpected bills.
- [ ] **Tune `RATE_LIMIT_PER_DAY`.** The default is 3 reviews per IP per day.
- [ ] **Know the rate limiter's scope.** It keeps counts in memory, so on serverless platforms each instance has its own counter, and counts reset on cold starts. That's fine for deterring casual abuse. For strict limits, back `src/lib/rate-limit.ts` with a shared store such as [Upstash Redis](https://upstash.com/) (available in the Vercel Marketplace).
- [ ] **Never expose the key client-side.** Don't rename it to `NEXT_PUBLIC_*`; it's only read inside the API route.
- [ ] **Watch the logs.** Errors from Claude and JSON-parsing failures are logged with `console.error` and appear in your platform's log viewer.
