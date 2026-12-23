# FOLLOWUPS (for a human, later)
Each entry: `[ID] what → exact steps`

[P0-F01] Vercel deploy (VERCEL_TOKEN was not available to the build, so nothing was deployed and no live URL exists) → deploys run through `.github/workflows/deploy.yml` once its secrets exist (details: docs/DEPLOYMENT.md, "Option 1C"). The workflow must be on `master` (merge this branch first). Steps:
  1. Create and link the project from the repo root: `npx vercel@latest login` then `npx vercel@latest link --yes` (writes git-ignored `.vercel/project.json`).
  2. (Optional, for real reviews) add app env vars to Production: `npx vercel@latest env add ANTHROPIC_API_KEY production` (and/or `OPENAI_API_KEY`; optional `AI_PROVIDER`, `ANTHROPIC_MODEL`, `OPENAI_MODEL`, `RATE_LIMIT_PER_DAY`). Without keys the deploy runs in simulated mode.
  3. Create a token at https://vercel.com/account/tokens, read ids with `cat .vercel/project.json`, then add the three GitHub secrets: `gh secret set VERCEL_TOKEN` (paste token), `gh secret set VERCEL_ORG_ID --body "<orgId>"`, `gh secret set VERCEL_PROJECT_ID --body "<projectId>"`.
  4. Point the health check at the public domain (per-deployment URLs may sit behind Deployment Protection): `gh variable set PRODUCTION_URL --body "https://<project>.vercel.app"`.
  5. If the Vercel project is connected to the Git repo, disable automatic Git deployments (Project → Settings → Git) so pushes deploy once.
  6. Run and watch: `gh workflow run deploy.yml --ref master` then `gh run watch`; the "Health check" step must print `"status":"ok"`.
  7. Verify: `curl -s https://<project>.vercel.app/api/health`, then record the URL in `.orchestrator/STATE.md` (`deployed_url:`) and in the README.

[P0-F02] Upstash shared store (no UPSTASH_* env vars here; rate limits fall back to per-instance memory) → Steps:
  1. Vercel dashboard → project → Storage → Create Database → "Upstash for Redis" (Marketplace) → connect it to the project's Production environment. (Or create a database at https://console.upstash.com and copy its REST URL and REST token.)
  2. Check the names: `npx vercel@latest env ls production`. The app reads only `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`; if the integration created other names (e.g. `KV_REST_API_URL` / `KV_REST_API_TOKEN`), add both with the same values: `npx vercel@latest env add UPSTASH_REDIS_REST_URL production` and `npx vercel@latest env add UPSTASH_REDIS_REST_TOKEN production`.
  3. Redeploy: `gh workflow run deploy.yml --ref master` (or `npx vercel@latest --prod`).
  4. Verify: `curl -s https://<project>.vercel.app/api/health | jq -r .store` prints `upstash` (and `.status` is `ok`).
  5. Optional limit check (default RATE_LIMIT_PER_DAY=3, only successful reviews count): `for i in 1 2 3 4; do curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<project>.vercel.app/api/analyze -H 'content-type: application/json' -d '{"language":"javascript","code":"var x = 1"}'; done` → `200 200 200 429` (fewer 200s if this IP already reviewed today).
  Local alternative: `UPSTASH_REDIS_REST_URL=https://... UPSTASH_REDIS_REST_TOKEN=... npm run dev`, then `curl -s localhost:3000/api/health`.

[P0-F03] Live provider smoke test (no ANTHROPIC_API_KEY / OPENAI_API_KEY here: the Anthropic and OpenAI adapters, incl. `output_config.format` / Responses `text.format`, are verified only against mocked SDK responses) → costs a few cents per review. Steps, from the repo root:
  1. Start with a key and a roomy limit: `npm ci && npm run build && ANTHROPIC_API_KEY=sk-ant-... RATE_LIMIT_PER_DAY=20 npm start` (other terminal: `BASE=http://localhost:3000`; or use the deployed URL as BASE).
  2. `curl -s $BASE/api/health` → `"provider":"anthropic","model":"claude-opus-5-5","simulated":false,"status":"ok"`.
  3. `curl -s -o /tmp/review.json -w '%{http_code}\n' -X POST $BASE/api/analyze -H 'content-type: application/json' -d '{"language":"javascript","code":"function avg(a) {\n  let s = 0;\n  for (let i = 0; i <= a.length; i++) s += a[i];\n  return s / a.length;\n}"}'` → `200`.
  4. Validate: `node --input-type=module -e "import { readFileSync } from 'node:fs'; const { ReviewResultSchema } = await import('./src/core/review/schema.ts'); const body = JSON.parse(readFileSync('/tmp/review.json', 'utf8')); const r = ReviewResultSchema.safeParse(body); console.log({ schemaValid: r.success, simulated: body.simulated, provider: body.provider, model: body.model, findings: body.findings?.length }); if (r.success === false || body.simulated !== false) process.exit(1);"` → `schemaValid: true, simulated: false` (an off-by-one finding is expected).
  5. OpenAI: restart with `AI_PROVIDER=openai OPENAI_API_KEY=sk-... RATE_LIMIT_PER_DAY=20 npm start` (optionally `OPENAI_MODEL=...`; default `gpt-5`) and repeat steps 2-4 expecting `"provider":"openai"`.
  6. If either fails, check the server log (`AI provider error (...)` / `AI output failed validation ...`) and fix the adapter in `src/core/llm/{anthropic,openai}.ts`; record the outcome in `.orchestrator/STATE.md` (`live_provider:`).
