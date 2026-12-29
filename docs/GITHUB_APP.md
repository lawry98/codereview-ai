# GitHub App

The codereview-ai GitHub App reviews pull requests in the repositories it is installed on and posts the result as a
pull request review. It runs on your deployment of this app (webhook `POST /api/github/webhook`) and uses the same
review engine as the web app, the CLI and the MCP server.

> **Status.** In this build the App has only been exercised with the Mock provider (simulated reviews) and recorded or
> hand-written GitHub API fixtures. It has never been registered on GitHub, has received no real webhook delivery and
> has posted no real review. Registering it and the first live run are manual steps ([FOLLOWUPS](../.orchestrator/FOLLOWUPS.md)
> P5-F01, then P5-F02 with a real AI key).

## What it does

- **One review per pull request head commit.** When a pull request is opened or gets new commits (`pull_request` events
  with action `opened` or `synchronize`), the App reviews the head commit and posts **one** review with event `COMMENT`.
  It never approves, never requests changes and never blocks a merge. Each new head commit gets its own review. Draft
  pull requests are reviewed like any other; `reopened`, `ready_for_review`, `edited`, `closed` and every other event
  are acknowledged and ignored.
- **Inline where GitHub allows it, the rest in the body.** A finding becomes an inline comment when its line is on the
  new side of the diff (an added or context line inside a hunk of a changed file); a line range becomes a multi-line
  comment when both ends sit in the same hunk. At most 30 findings are inline. Everything else (findings on lines
  outside the diff, in other files, or beyond the 30) is listed in the review body. If GitHub rejects the inline comments
  (HTTP 422), the App retries once with every finding in the body. Each finding starts with its severity, category and
  title in bold (`**Critical - security: <title>**`), then the issue, the suggestion and the fixed code.
- **Simulated without an AI key.** With no `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` the Mock provider reviews the pull
  request. The review then starts with the banner "**Simulated review** (Mock provider: pattern heuristics, not an AI
  review)" and every inline comment starts with `[Simulated]`.
- **Single-agent by default.** `GITHUB_APP_REVIEW_MODE=multi-agent` switches to the four specialists, the merge and the
  verifier ([WEB_APP.md](WEB_APP.md#multi-agent-review-and-verification)). The body names the mode.
- **Never runs code.** App reviews never use a sandbox: pull request code and model-written tests are never executed.
- **Not saved as share links.** Installed repositories can be private and share links are public to anyone holding one,
  so the review on GitHub is the only output.
- **Daily cap per installation.** At most `GITHUB_APP_DAILY_LIMIT` (default 20) review attempts per installation per UTC
  day. Every attempt that gets past the duplicate check counts, including failed ones. Over the cap nothing is posted.
- **Failures stay off the pull request.** A failed review, a duplicate or a reached cap posts nothing; the outcome is
  one log line on the server (see [Logs](#logs)).
- **Untrusted text is sanitised.** Pull request and model text is sanitised before it is posted (@-mentions cannot ping
  anyone, HTML and images are removed, and Markdown in a title is escaped). Suggested fixes are shown in a plain code
  block, never as a one-click GitHub suggestion. The body and every comment are capped at 60,000 characters.
- The body ends with a hidden marker, `<!-- codereview-ai:review commit=<sha> -->`, used to avoid posting twice.

## How a delivery is handled

1. GitHub sends `POST https://<deployment>/api/github/webhook`.
2. The route refuses bodies over 1 MiB (`413`), answers `503` when the App is not configured, and verifies the
   `X-Hub-Signature-256` HMAC over the raw body **before** parsing it (`401` on any mismatch).
3. It answers within milliseconds: `200` for `ping`, `202 {"status":"accepted"}` for a pull request to review,
   `202 {"status":"ignored", ...}` for anything else. The review itself runs after the response (Next.js `after()`,
   inside the route's 300-second duration).
4. The review: duplicate claim → daily cap → installation token for this one repository → the App's bot login
   (`GET /app`) → review of the head commit → review payload → redaction → post (skipped if the App already reviewed
   this commit).

The first delivery after a cold start makes two App-JWT requests (the installation token and `GET /app`); both results
are cached in the server process.

## Set up

You need a deployment that GitHub can reach over public HTTPS ([DEPLOYMENT.md](DEPLOYMENT.md)).
For real reviews add an AI key; in production also add Upstash so the duplicate claim and the daily cap are shared by
every instance ([DEPLOYMENT.md, GitHub App webhook](DEPLOYMENT.md#github-app-webhook-apigithubwebhook)).

### 1. Register the App

[`app.yml`](../app.yml) holds the App's settings. It has no `redirect_url`, so GitHub's one-click manifest flow is not
wired up: register the App by hand with the same values. Go to GitHub → **Settings** → **Developer settings** →
**GitHub Apps** → **New GitHub App** (for an organization: the organization's **Settings** → **Developer settings** →
**GitHub Apps**).

| Field | Value |
| --- | --- |
| GitHub App name | `codereview-ai`. Names are unique on GitHub and at most 34 characters; pick another if it is taken. |
| Homepage URL | `https://github.com/lawry98/codereview-ai` (or your fork). |
| Callback URL, Setup URL, "Request user authorization (OAuth) during installation" | Leave empty / unchecked. |
| Webhook → Active | Checked. |
| Webhook URL | `https://<your-deployment>/api/github/webhook` |
| Webhook secret | A new random value: `openssl rand -hex 32`. Keep it for `GITHUB_APP_WEBHOOK_SECRET`. |
| Repository permissions | **Contents: Read-only**, **Metadata: Read-only**, **Pull requests: Read and write**. Nothing else. |
| Organization and account permissions | None. |
| Subscribe to events | **Pull request** only. |
| Where can this GitHub App be installed? | **Only on this account** (`public: false` in `app.yml`). |

Click **Create GitHub App**, then:

1. Note the **App ID** (the App's **General** page, "About").
2. Under **Private keys**, click **Generate a private key**. Your browser downloads a `.pem` file. Store it like a
   password and never commit it.

GitHub sends a `ping` delivery as soon as the App exists. Until the deployment has the variables below it gets `503`;
that is expected, and you redeliver it in step 4.

### 2. Configure the deployment

| Variable | Value |
| --- | --- |
| `GITHUB_APP_ID` | The App ID (digits only). |
| `GITHUB_APP_PRIVATE_KEY` | The `.pem` file's contents: multi-line as downloaded, or on one line with `\n` escapes. |
| `GITHUB_APP_WEBHOOK_SECRET` | The webhook secret from step 1. Leading and trailing whitespace is trimmed. |
| `GITHUB_APP_REVIEW_MODE` | Optional: `single-agent` (default) or `multi-agent`. Any other value means the default. |
| `GITHUB_APP_DAILY_LIMIT` | Optional: review attempts per installation per UTC day, a positive integer (default `20`). |

The App is on only when the first three are all set and valid; otherwise the webhook answers `503` and the rest of the
app is unaffected.

On Vercel, from the linked project directory:

```bash
npx vercel@latest env add GITHUB_APP_ID production               # paste the App ID
npx vercel@latest env add GITHUB_APP_WEBHOOK_SECRET production   # paste the webhook secret
npx vercel@latest env add GITHUB_APP_PRIVATE_KEY production < /path/to/<app-name>.<date>.private-key.pem
```

Where a value must fit on one line (some dashboards, `.env` files), convert the key to `\n` escapes; the app turns the
literal `\n` sequences back into newlines:

```bash
awk '{printf "%s\\n", $0}' /path/to/<app-name>.<date>.private-key.pem
```

**Key format.** Use the RSA key GitHub generates (`-----BEGIN RSA PRIVATE KEY-----`; PKCS#8 `-----BEGIN PRIVATE
KEY-----` works too). The configuration check accepts any `-----BEGIN ... PRIVATE KEY-----` block, so an EC or encrypted
key shows as configured but fails on the first delivery with `source_auth`: the App JWT needs RS256, that is, an RSA key.

Redeploy, then check:

```bash
curl -s https://<your-deployment>/api/health | jq .githubApp
```

It must print `{ "configured": true }`. `false` means one of the three variables is missing or invalid (an ID that is
not all digits, a key without a PEM block, an empty secret); the server log names the variables (never their values)
when the next delivery arrives.

### 3. Install the App

On the App's settings page, open **Install App**, choose your account, select **Only select repositories**, pick the
repositories to review and click **Install**. While the App is private (`public: false`) it can only be installed on the
account that owns it.

### 4. Verify

1. App settings → **Advanced** → **Recent Deliveries** → the first `ping` → **Redeliver**. The response must be `200`
   with `{"ok":true}`.
2. Open a pull request (or push a commit to one) in an installed repository. A `pull_request` delivery appears with
   `202` and `{"status":"accepted"}`, and once the run finishes (it can take a few minutes) a review by
   `<your-app-name>[bot]` with state "Commented" appears on the pull request. Without an AI key it carries the
   Simulated banner.
3. The server log shows `GitHub webhook accepted (delivery <id>): pull_request opened` followed by
   `GitHub App review posted (installation <id>, <owner>/<repo>#<n>).`

To test only the signature check, send a signed `ping` yourself (`read -rs` keeps the secret out of your shell
history):

```bash
read -rs SECRET    # paste the webhook secret, then Enter
BODY='{"zen":"manual ping"}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')
curl -s -X POST https://<your-deployment>/api/github/webhook -H 'content-type: application/json' \
  -H 'X-GitHub-Event: ping' -H "X-Hub-Signature-256: sha256=$SIG" -d "$BODY"
```

It prints `{"ok":true}`; with a wrong secret, `{"error":"Invalid signature."}` (`401`).

## Responses

| Status | Body | When |
| --- | --- | --- |
| `200` | `{"ok":true}` | A signed `ping`. |
| `202` | `{"status":"accepted"}` | A signed `pull_request` `opened` / `synchronize`: the review runs after the response. |
| `202` | `{"status":"ignored","reason":"..."}` | Any other event (`event`) or action (`action`), a delivery without an installation (`no_installation`), or a payload that fails validation (`invalid_payload`). |
| `400` | `{"error":"Request body must be valid JSON."}` | Correctly signed, but not UTF-8 JSON. |
| `401` | `{"error":"Invalid signature."}` | Missing or wrong `X-Hub-Signature-256`. |
| `405` | `{"error":"Method not allowed."}` | `GET` (`Allow: POST`). |
| `413` | `{"error":"Request body is too large."}` | Body over 1 MiB. |
| `500` | `{"error":"Service configuration error. Please contact support."}` | Another variable is invalid (for example `AI_PROVIDER` without its key); `/api/health` reports `degraded` and names it. |
| `503` | `{"error":"The GitHub App is not configured."}` | `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` or `GITHUB_APP_WEBHOOK_SECRET` is missing or invalid. |

A `202` only means the delivery was accepted. Whether a review was posted is in the log.

## Health check

`GET /api/health` reports `"githubApp": { "configured": true }` when `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and
`GITHUB_APP_WEBHOOK_SECRET` are all set and valid, and `false` otherwise. It never says which variable is missing and
never returns a value; the webhook's `not_configured` log line names the missing variables. `configured: true` does not
prove that GitHub accepts the key: the first delivery does (a wrong App ID or a non-RSA key then logs `source_auth`).
Field reference: [DEPLOYMENT.md, Health check](DEPLOYMENT.md#health-check).

## Logs

The route logs one fixed line per delivery, tagged with GitHub's delivery id (` (delivery <id>)`, the
`X-GitHub-Delivery` header, so you can match it with **Recent Deliveries**):

- `GitHub webhook ping (delivery <id>).` / `GitHub webhook accepted (delivery <id>): pull_request opened|synchronize` /
  `GitHub webhook ignored (delivery <id>): <reason>`
- `GitHub webhook refused (delivery <id>): invalid_signature | invalid_json | body_too_large`
- `GitHub webhook refused (delivery <id>): not_configured (missing GITHUB_APP_ID, ...)` (names only)

Each accepted review then logs exactly one outcome line:

| Level | Line | Meaning |
| --- | --- | --- |
| info | `GitHub App review posted (installation <id>, <owner>/<repo>#<n>).` | The review is on the pull request. |
| info | `GitHub App review skipped (installation <id>, <owner>/<repo>#<n>): duplicate` | This head commit was already claimed or reviewed. |
| warn | `... skipped (...): daily_limit` | `GITHUB_APP_DAILY_LIMIT` reached for this installation today (UTC). |
| warn | `... skipped (...): not_configured` | The App variables are missing (normally caught by the route's `503`). |
| error | `GitHub App review failed (installation <id>, <owner>/<repo>#<n>): <code>` | Nothing was posted; see the codes below. |

Failure codes: `source_auth` (GitHub rejected the App: wrong App ID, revoked or non-RSA key, or the `GET /app` lookup
failed), `source_not_found` (the App is not installed on that repository, the pull request is gone, or GitHub rejected
the review even after the folded retry), `source_rate_limit`, `source_unavailable` (GitHub unreachable or an unexpected
response), `provider_auth` / `provider_rate_limit` / `provider_overloaded` / `provider_refusal` / `provider_unknown`
(the AI provider), `config_error`, `input_error`, `internal_error` (for example the store failed). Logs never contain a
token, the private key, the webhook secret, the payload, pull request text or model output.

## Redelivery and duplicates

GitHub does not retry failed deliveries on its own; redeliver from **Recent Deliveries** (or through GitHub's REST API).
Two layers keep a redelivery, or GitHub sending the same event twice, from producing a second review:

1. **Store claim.** Before any model call the App claims `ghapp:pr:<installation>:<owner>/<repo>#<n>:<head sha>` in the
   store for 7 days. A second delivery for the same head commit is skipped as `duplicate` without a model call. The
   claim is released when the attempt fails or hits the daily cap, so a later redelivery can retry.
2. **Marker check.** Right before posting, the App lists the pull request's reviews and skips if a review by its own bot
   account (`<app-slug>[bot]`, looked up with `GET /app`) already carries this head commit's marker. People, other Apps
   and forged markers in other reviews never count.

Known limits:

- Without Upstash the claim lives in each server instance's memory, so only the marker check works across instances,
  and two deliveries handled at the same moment on different instances could both post. Set Upstash in production.
- The marker check reads the oldest 300 reviews of a pull request (three pages). On a pull request with more than 300
  reviews it can miss an earlier App review when the claim is not held.
- If posting fails after GitHub has already created the review (a timeout or a 5xx), the claim is released; a
  redelivery then runs the model again (cost) before the marker check stops the second post.

## Security model

- **Verified before parsed.** `X-Hub-Signature-256` is an HMAC-SHA256 of the raw body bytes, checked with WebCrypto
  `subtle.verify` (constant time) before the JSON is parsed. Unsigned or mismatched deliveries get `401`. Without the
  App variables the route answers `503`; it never accepts unverified deliveries. Bodies over 1 MiB are refused before
  verification.
- **Minimal permissions.** Contents read, Metadata read, Pull requests write, and only the `pull_request` event. The
  App reads the pull request and its files and posts one `COMMENT` review per head commit; it writes nothing else.
- **Narrow tokens.** For each delivery the App signs a short-lived JWT (RS256, `node:crypto`, at most 10 minutes) and
  requests an installation token limited to the event's single repository and those three permissions. Tokens are kept
  in server memory until 5 minutes before they expire and are only sent to GitHub.
- **Never echoes secrets.** Responses are fixed texts. Logs carry fixed lines with codes, installation ids and
  repository / pull request numbers only. The posted review is redacted of the installation token and the configured
  secrets ([rules](DEPLOYMENT.md#what-is-redacted)). `/api/health` reports only `githubApp.configured`, never which
  variable is missing.
- **Untrusted input.** Payload fields are validated before use; pull request text, code and model output are treated as
  untrusted: code reaches the model only inside fenced blocks marked untrusted, posted text is sanitised, and the App
  never executes pull request code.
- **Abuse bound.** The App is private (`public: false`) until a Marketplace listing (FOLLOWUPS P5-F05), and the daily cap
  bounds what one installation can spend on your AI key.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Deliveries get `401` | The secret in the App settings and `GITHUB_APP_WEBHOOK_SECRET` differ. Set a new secret in both, redeploy, redeliver. (The app trims the variable, so a secret with leading or trailing spaces can never match.) |
| Deliveries get `503` | The App variables are missing or invalid: `/api/health` → `githubApp.configured`, and the log line names the variables. Redeploy after changing variables. |
| Deliveries get `500` | Another variable is invalid; `/api/health` shows `degraded` with the variable to fix. |
| `202` but no review | Find the outcome line for that pull request: `duplicate` (this head commit was already reviewed; push a new commit), `daily_limit` (raise `GITHUB_APP_DAILY_LIMIT` or wait for UTC midnight) or `failed: <code>` (see [Logs](#logs)). No outcome line at all: the function may have been stopped before the review finished; on Vercel enable Fluid compute so the route gets its 300 seconds. |
| `failed: source_auth` right after setup | Wrong App ID, a revoked key, or a key that is not RSA (EC or encrypted). Generate a new private key and set it again. |
| `failed: source_not_found` | The App is not installed on that repository (or no longer has access); check **Install App**. |
| No delivery at all | The webhook is not Active, the URL is wrong, the **Pull request** event is not subscribed, or the App is not installed on the repository. |
