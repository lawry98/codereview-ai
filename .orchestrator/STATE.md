live_provider: no
live_spend_usd: 0
deployed_url: none
current_phase: 6
env: GITHUB_TOKEN yes; VERCEL_TOKEN no; UPSTASH no; docker CLI yes, daemon not running; ffmpeg 6.1.1 yes

# Tasks
ID | status | attempts | commit | note
P0-plan | done | 1 | b397ca1 | 9 tasks, 12 decisions
P0-T01 | done | 1 | 316a9c7 | deps, vitest, CI; babel override in package.json (keep)
P0-T02 | done | 1 | 2a4eec5 | core contracts; PROVIDER_IDS in config.ts
P0-T03 | done | 1 | c5cb61f | mock provider + structured helper
P0-T04 | done | 1 | 1f74932 | anthropic adapter
P0-T05 | done | 1 | 3a2304c | openai adapter
P0-T06 | done | 1 | 8616f1a | stores + rate limit
P0-T07 | done | 1 | 4ea9a8d | provider factory + reviewCode
P0-T08 | done | 1 | 57b9490 | wire analyze route/UI, delete regex
P0-T09 | done | 1 | e742b9b | health, deploy workflow, docs
P0-gate | done | 1 | c7ac14e | green, pushed
P1-plan | done | 1 | a743e74 | 14 tasks; fixtures from lawry98/codereview-ai PR #1 (proxy limit)
P1-T01 | done | 1 | cad792b | deps octokit+tsx, SourceError, done.stopReason
P1-T02 | done | 1 | ee78f6c | source/agent types + path guard
P1-T03 | done | 1 | d85de4e | github url+client
P1-T04 | done | 1 | 8762229 | github source + real fixtures
P1-T05 | done | 1 | ae88686 | memory source, cache, search
P1-T06 | done | 1 | dcba76e | untrusted fencing + agent prompt
P1-T07 | done | 1 | 957f15f | agent findings + tools
P1-T08 | done | 1 | 3df9bab | runAgentLoop/runAgentReview
P1-T09 | done | 1 | 83f3e3e | mock default agent + integration test
P1-T10 | done | 1 | 1dc77e2 | resolve + reviewTarget + barrel; repo fixture +3 files
P1-T11 | done | 1 | 14e1cc1 | SSE helper + POST /api/review; live smoke ok
P1-T12 | done | 1 | c80ec7a | RunTimeline component
P1-T13 | done | 1 | f4b9cd1 | hook + form + page; labels in src/lib/categories.ts
P1-T14 | done | 1 | 703e9ce | docs + P1-F01/F02
P1-gate | partial | 1 | c00fb78 | round 1: added P1-FIX-01; net guard in vitest.setup
P1-FIX-01 | done | 1 | daa6579 | per-run maxFileReads budget
P1-gate2 | done | 1 | daa6579 | green, pushed
P2-plan | done | 1 | f7e9cdc | 19 tasks
P2-T01 | done | 1 | 7ac6041 | diff dep, demo target, config demo/share, secretValues
P2-T02 | done | 1 | b8a16d0 | RunRecording + redaction
P2-T03 | done | 1 | e13aa6c | demo schema/builder/catalog + ts-sql-injection; demo/ excluded from tsc+eslint
P2-T04 | done | 1 | 6f3754d | demo source; slug kept out of model prompt
P2-T05 | done | 1 | 0d5ffbf | py-pagination + go-path-traversal examples
P2-T06 | done | 1 | f53307a | jwt, react-interval, java-n+1 examples (6 total)
P2-T07 | done | 1 | 8801553 | credits + BYOK core; base64url helper
P2-T08 | done | 1 | 5f0bfda | share + replay core
P2-T09 | done | 1 | aa0c88f | run-protocol, run-guard, sse headers, /api/credits, barrel
P2-T10 | done | 1 | 740c313 | review route: credits, BYOK, share save
P2-T11 | done | 1 | 6b49685 | analyze on credits+BYOK; old limiter removed
P2-T12 | done | 1 | 5354627 | /api/demo/examples + /api/runs/[id]
P2-T13 | done | 1 | 9f5c688 | useReviewRun demo/BYOK/credits/share/replay
P2-T14 | done | 1 | e453186 | DemoExamples gallery
P2-T15 | done | 1 | fd149ef | ByokPanel + CreditsNotice
P2-T16 | done | 1 | 551699d | /r/[id] + RunReplay + ShareLinkButton; X-Robots-Tag
P2-T17 | done | 1 | 6b223c2 | home page: gallery, replay, BYOK, credits, share
P2-T18 | done | 1 | ca70f60 | recordRun + npm run record + 6 mock recordings (simulated)
P2-T19 | done | 1 | 380615d | health demo/credits, docs, P2-F01..F03
P2-gate | done | 1 | 5448871 | pushed; fixed store/secret on globalThis (per-bundle copies)
P3-plan | done | 1 | 3549e2e | 17 tasks, 13 decisions
P3-T01 | done | 1 | 648e510 | rules + neutral zones
P3-T02 | done | 1 | 8ee6817 | price table
P3-BV1 | done | 1 | 20aaab9 | no fixes
P3-T03 | done | 1 | 0bb438b | results schemas; T14 truncate issue after redaction; T04 truncate by JS length
P3-T05 | done | 1 | 4129ed8 | case loader + createExampleSource
P3-T06 | done | 1 | a69c2ee | budget guard; T13: wrap once per suite, budget_exceeded → skip rest complete:false
P3-BV2 | done | 1 | 777868b | SuiteSummary swap
P3-T04 | done | 1 | c5b2c78 | matching + scoring
P3-T07 | done | 1 | 357f821 | 6 TS cases
P3-T08 | done | 1 | f844c73 | 5 JS cases
P3-BV3 | done | 1 | 81c1b6f | fixed ESM type:module + 2 explanations
P3-T09 | done | 1 | 9a72733 | 6 py cases
P3-T10 | done | 1 | 1896d83 | 5 go cases (+neutral zones flag-refresh)
P3-T11 | done | 1 | 57ecf27 | 6 java/cs cases; C# uncompiled (no dotnet)
P3-BV4 | done | 1 | f5bcda5 | suite 34 cases/36 bugs
P3-T12 | done | 1 | 270ab85 | 6 ctx cases; suite 40/12/41/10; kotlin read-only
P3-T13 | done | 1 | 14737d0 | runner + bias guard; T15: exit 2 from stoppedReason!==null (subset always complete:false)
P3-BV5 | done | 1 | b0c3160 | gallery title in bias guard; PHP PR text fix
P3-T14 | done | 1 | 80bd6d2 | results fs + published index (results: [])
P3-T15 | done | 1 | 949d16f | eval CLI + barrel; P3-F01: do not commit 0-case early-Ctrl-C file
P3-T16 | done | 1 | e1ea1f5 | /evals page
P3-BV6 | done | 1 | a986aeb | role=article a11y fix
P3-T17 | done | 1 | 76167f1 | README evals (pending), evals/README, P3-F01
P3-gate | done | 1 | ea4d7f8 | pushed; budget holds worst case of aborted calls
P4-plan | done | 1 | dbe7a8b | 20 tasks, 7 waves, 16 decisions
P4-T01 | done | 1 | 25a1a3f | events + loop attribution
P4-T04 | done | 1 | 8fb0d83 | verifier protocol + Mock verifier
P4-T07 | done | 1 | dd2a3bb | sandbox contracts; T11: check token pool before each prover call; T11/T12: catch sandbox errors via sandboxErrorMessage
P4-BV1 | done | 1 | 1107949 | reason cap single source; prover text cap 2000
P4-T02 | done | 1 | fba158f | T05/T06/T11: check run remaining tokens (actual usage) before each verifier/prover call
P4-T03 | done | 1 | 5b56909 | scoped collector, strictest budget, merge
P4-T08 | done | 1 | 570da4f | docker adapter (mocked); P4-F01 cmds in handoff
P4-BV2 | done | 1 | 046c667 | comment fix + -Infinity test
P4-T05 | done | 1 | 14fe290 | verifier runner (+retry pool check)
P4-T09 | done | 1 | 3e63429 | vercel adapter, @vercel/sandbox 5.4.1; T13 re-check build when route imports adapter; P4-F02 in handoff
P4-T11 | done | 1 | f8dda76 | proof flow + Mock prover declines
P4-BV3 | done | 1 | fcf64d0 | verifier retry pool check; shared TokenPool type; exitCode??0 risk
P4-T14 | done | 1 | 076cc21 | timeline lanes/verdicts/badges; T12: no agent on merge/verify/sandbox steps
P4-T06 | done | 1 | 8db289a | multi-agent orchestrator (+focused Mock unique callIds)
P4-T10 | done | 1 | ba9933f | sandbox config/detect/check + vercel marker
P4-BV4 | done | 1 | 15391d4 | Mock callId fix
P4-T15 | done | 1 | 708b3ab | sandbox proof cards
P4-T12 | done | 1 | 2cf39bb | sandbox stage + modes + barrel; T13: resolveSandbox only for multi-agent; T18: recordRun does not forward mode yet
P4-T16 | done | 1 | 9cc02f0 | evals multi-agent + verification stats (+barrel names)
P4-BV5 | done | 1 | 8c0f4a9 | no fixes; barrel Node-only adapters ok (no client import)
P4-T13 | done | 1 | 82279b4 | /api/review mode + sandbox; health; BYOK multi-agent redaction test
P4-T18 | done | 1 | 3431773 | multi-agent Mock recordings + gallery mode
P4-T17 | done | 1 | 47177f6 | --mode CLI + side-by-side /evals
P4-BV6 | done | 1 | b9707ef | BYOK test; P4-BV6-02 truncation-before-redaction
P4-T19 | done | 1 | c7e3f3e | home switch + gallery badge
P4-FIX-01 | done | 1 | da65fa8 | cut-prefix redaction + recap after redaction
P4-BV7 | done | 1 | 93abf28 | barrel consts; model field recap leftover (P4-BV7-03)
P4-T20 | done | 1 | 7dfead6 | docs + P4-F01..F05
P4-gate | done | 1 | 4509819 | pushed; vitest.setup forces SANDBOX_PROVIDER=off
P5-plan | done | 1 | bff4cb8 | 15 tasks, 4 waves, 20 decisions
P5-T01 | done | 1 | 74e7981 | config + lint guard; T08 must export githubAppStatus + new types
P5-T02 | done | 1 | f359402 | reviewSource + RunReport; share id key must differ from runId (e.g. shareId)
P5-T03 | done | 1 | fe5373f | local source; T13: use (await source.info()).label
P5-BV1 | done | 1 | 3a394f9 | resolve.ts comment fix
P5-T04 | done | 1 | a5ba2fd | webhook verify + parse; T09: raw bytes, 413 first
P5-T05 | done | 1 | f32af2f | app tokens; T08: one provider per process, add installation token to redaction, repo name w/o owner
P5-T06 | done | 1 | f0f5bb6 | review builder; T08: builder only for done reports inside never-throw wrapper
P5-BV2 | done | 1 | 82a5553 | no fixes; T07: count only bot reviews
P5-T07 | done | 1 | b9c927e | review poster (+botLogin)
P5-T10 | done | 1 | b40578e | MCP server tools, SDK 1.32.3, shareId; T11: serverExternalPackages check
P5-T13 | done | 1 | 930d935 | CLI + secret-file skips; T14: shebang via tsup banner
P5-BV3 | done | 1 | 3e457bf | botLogin option
P5-T08 | done | 1 | 5ceb80c | app orchestrator + barrel (+double-post test); T09: after(() => handleAppReview(event,{config,store}))
P5-T11 | done | 1 | 5bb6d60 | /api/mcp (+MCP-accurate credits text)
P5-T12 | done | 1 | aa85428 | MCP stdio (+keepConsoleRouted); T14 check-bins stdio recipe in handoff
P5-BV4 | done | 1 | 7220ee1 | credits text, header-strip test, console routing
P5-T09 | done | 1 | 6fb164b | webhook route + app.yml + health fields
P5-T14 | done | 1 | 0582393 | tsup bins + check-bins in build
P5-BV5 | done | 1 | a71d5f9 | no fixes
P5-T15 | done | 1 | f8edcaf | docs GITHUB_APP/MCP/CLI + P5-F01..F09
P5-gate | done | 1 | 62548c8 | pushed; no fixes; npm audit next@16.1.6 critical → P5-FIX-01
P5-FIX-01 | done | 1 | c81eebb | next 16.4.5 (no Next advisory left); pushed; useCredits fetch-in-effect refactor
P5-FIX-02 | done | 1 | ab50d18 | npm audit --omit=dev 0 (lockfile-only audit fix); pushed; 5 dev-only left (shadcn 3.x)
P6-plan | done | 1 | ba2c6d5 | 5 tasks, 3 waves, 12 decisions
P6-T01 | done | 1 | 5d9ab3a | recorder + GIF 6.24MB + clips 5.35MB
P6-T02 | done | 1 | 6673207 | WRITEUP + RESUME_BULLETS (placeholders)
P6-BV1 | done | 1 | 1ff6799 | no fixes
P6-FIX-01 | done | 1 | 90b6027 | gallery wrap + noscript apostrophe (#418); assets re-recorded; clip marks in handoff
P6-T03 | done | 1 | 8657154 | VIDEO_SCRIPT 284 words 1:59
P6-T04 | done | 1 | a6a6d33 | README front page + WEB_APP.md; Mermaid renders (v10/v13); DEPLOYMENT sandbox fact fixed
P6-BV2 | done | 1 | 55d03ab | Mermaid render-checked
P6-T05 | done | 1 | dc1431c | repo-docs guard test (22 tests) + P6-F01/F02
P6-gate | done | 1 | 0b8b703 | pushed; console.error spy restore fix
FINAL | in-progress | 0 | - | final verifier
