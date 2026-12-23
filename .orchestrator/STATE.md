live_provider: no
live_spend_usd: 0
deployed_url: none
current_phase: 0
env: GITHUB_TOKEN yes; VERCEL_TOKEN no; UPSTASH no; docker CLI yes, daemon not running; ffmpeg 6.1.1 yes

# Tasks
ID | status | attempts | commit | note
P0-plan | done | 1 | b397ca1 | 9 tasks, 12 decisions
P0-T01 | done | 1 | 316a9c7 | deps, vitest, CI; babel override in package.json (keep)
P0-T02 | done | 1 | 2a4eec5 | core contracts; PROVIDER_IDS in config.ts
P0-T03 | in-progress | 0 | - | mock provider + structured helper
P0-T04 | in-progress | 0 | - | anthropic adapter
P0-T05 | in-progress | 0 | - | openai adapter
P0-T06 | todo | 0 | - | stores + rate limit
P0-T07 | todo | 0 | - | provider factory + reviewCode
P0-T08 | todo | 0 | - | wire analyze route/UI, delete regex
P0-T09 | todo | 0 | - | health, deploy workflow, docs
