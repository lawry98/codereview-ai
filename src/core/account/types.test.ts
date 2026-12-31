import { describe, expect, it } from "vitest";

import type { PullRequestReviewPayload } from "../github/review-comments";
import {
  AccountSettingsSchema,
  CommentFieldSchema,
  DEFAULT_ACCOUNT_SETTINGS,
  HistoryEntrySchema,
  parseRecord,
  parseRecords,
  PostedFieldSchema,
  PostPreviewRecordSchema,
  SessionRecordSchema,
  StatusFieldSchema,
  TallyFieldSchema,
  UserTokensSchema,
  type HistoryEntry,
  type PostPreviewRecord,
} from "./types";

const AT = "2026-12-29T10:00:00.000Z";
const RUN = "AbCdEfGhIjKlMnOpQrStU_";
const ID = "abcdefghijklmnopqrst-_";
const SHA = "0123456789".repeat(4);

const ENTRY: HistoryEntry = {
  v: 1,
  runId: RUN,
  createdAt: AT,
  expiresAt: "2027-01-28T10:00:00.000Z",
  target: { kind: "github_pr", owner: "acme", repo: "projects-api", number: 418 },
  label: "acme/projects-api#418",
  title: "Rotate refresh tokens on every use",
  status: "done",
  simulated: false,
  provider: "anthropic",
  model: "claude-test-model",
  mode: "multi-agent",
  score: 4,
  critical: 1,
  warning: 2,
  info: 0,
  findingIds: ["f1", "f2", "f7"],
  durationMs: 41_250,
  costUsd: 0.0512,
  headSha: SHA,
};

const PAYLOAD: PullRequestReviewPayload = {
  commit_id: SHA,
  event: "COMMENT",
  body: "## Findings",
  comments: [
    { path: "a.ts", line: 4, side: "RIGHT", body: "One line" },
    { path: "a.ts", line: 9, side: "RIGHT", start_line: 6, start_side: "RIGHT", body: "Four lines" },
  ],
};

const PREVIEW: PostPreviewRecord = {
  v: 1,
  previewId: ID,
  runId: RUN,
  owner: "acme",
  repo: "projects-api",
  number: 418,
  headSha: SHA,
  findingIds: ["f1"],
  postId: ID,
  payload: PAYLOAD,
  contentHash: "ab".repeat(32),
};

/** Through JSON, as the store does. */
const stored = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("account records", () => {
  it.each([
    ["session", SessionRecordSchema, { v: 1, accountId: "583231", login: "octocat", createdAt: AT, expiresAt: AT, epoch: "initial" }],
    ["tokens", UserTokensSchema, { accessToken: "a", accessExpiresAt: AT, refreshToken: "r", refreshExpiresAt: AT }],
    ["tokens without an end", UserTokensSchema, { accessToken: "a", accessExpiresAt: null, refreshToken: null, refreshExpiresAt: null }],
    ["history entry", HistoryEntrySchema, ENTRY],
    [
      "history entry of a failed demo run",
      HistoryEntrySchema,
      { ...ENTRY, target: { kind: "demo", slug: "fastapi-orders" }, title: null, status: "error", score: null, critical: 0, warning: 0, findingIds: [], durationMs: null, costUsd: null, headSha: null },
    ],
    ["tally", TallyFieldSchema, { resolved: 2, dismissed: 0 }],
    ["status", StatusFieldSchema, { v: 1, status: "resolved", at: AT }],
    ["comment", CommentFieldSchema, { v: 1, id: ID, text: "Ask Mira", at: AT }],
    ["posted", PostedFieldSchema, { v: 1, state: "posted", postId: ID, at: AT, url: "https://github.com/acme/projects-api/pull/418#pullrequestreview-1" }],
    ["unconfirmed post", PostedFieldSchema, { v: 1, state: "unconfirmed", postId: ID, at: AT, url: null }],
    ["settings", AccountSettingsSchema, DEFAULT_ACCOUNT_SETTINGS],
    ["preview", PostPreviewRecordSchema, PREVIEW],
  ] as const)("keep a %s as it is", (_name, schema, record) => {
    expect(parseRecord<unknown>(schema, stored(record))).toEqual(record);
  });

  it("keep the payload in the order it was hashed in", () => {
    const read = parseRecord(PostPreviewRecordSchema, stored(PREVIEW));
    expect(JSON.stringify(read?.payload)).toBe(JSON.stringify(PAYLOAD));
  });

  it("drop what no record has a place for", () => {
    expect(parseRecord(HistoryEntrySchema, { ...ENTRY, byok: { apiKey: "x" } })).toEqual(ENTRY);
  });

  it.each([
    ["another version", HistoryEntrySchema, { ...ENTRY, v: 2 }],
    ["the id of a demo recording", HistoryEntrySchema, { ...ENTRY, runId: "demo-fastapi-orders" }],
    ["a finding id that is none", HistoryEntrySchema, { ...ENTRY, findingIds: ["f1:c"] }],
    ["too many findings", HistoryEntrySchema, { ...ENTRY, findingIds: Array.from({ length: 101 }, (_, i) => `f${i}`) }],
    ["a long title", HistoryEntrySchema, { ...ENTRY, title: "x".repeat(201) }],
    ["a repository name with a path in it", HistoryEntrySchema, { ...ENTRY, target: { ...ENTRY.target, repo: "../x" } }],
    ["a negative cost", HistoryEntrySchema, { ...ENTRY, costUsd: -1 }],
    ["an account id that is a name", SessionRecordSchema, { v: 1, accountId: "octocat", login: "octocat", createdAt: AT, expiresAt: AT, epoch: "x" }],
    ["a login with markup", SessionRecordSchema, { v: 1, accountId: "1", login: "<b>", createdAt: AT, expiresAt: AT, epoch: "x" }],
    ["the status open", StatusFieldSchema, { v: 1, status: "open", at: AT }],
    ["an empty comment", CommentFieldSchema, { v: 1, id: ID, text: "", at: AT }],
    ["a long comment", CommentFieldSchema, { v: 1, id: ID, text: "x".repeat(2_001), at: AT }],
    ["a link to somewhere else", PostedFieldSchema, { v: 1, state: "posted", postId: ID, at: AT, url: "https://github.com.evil.example/x" }],
    ["a link with a user name in it", PostedFieldSchema, { v: 1, state: "posted", postId: ID, at: AT, url: "https://github.com@evil.example/" }],
    ["a script link", PostedFieldSchema, { v: 1, state: "posted", postId: ID, at: AT, url: "javascript:alert(1)" }],
    ["an unknown mode", AccountSettingsSchema, { v: 1, reviewMode: "fast" }],
    ["a review that approves", PostPreviewRecordSchema, { ...PREVIEW, payload: { ...PAYLOAD, event: "APPROVE" } }],
    ["more findings than one post takes", PostPreviewRecordSchema, { ...PREVIEW, findingIds: Array.from({ length: 31 }, (_, i) => `f${i}`) }],
    ["nothing", HistoryEntrySchema, null],
    ["text", HistoryEntrySchema, "{}"],
  ] as const)("count %s as missing", (_name, schema, value) => {
    expect(parseRecord<unknown>(schema, value)).toBeNull();
  });

  it("leaves unusable fields of a hash out", () => {
    const fields = new Map<string, unknown>([
      [RUN, { resolved: 1, dismissed: 2 }],
      ["old", { resolved: -1 }],
      ["raw", "text"],
    ]);
    expect([...parseRecords(TallyFieldSchema, fields)]).toEqual([[RUN, { resolved: 1, dismissed: 2 }]]);
  });
});
