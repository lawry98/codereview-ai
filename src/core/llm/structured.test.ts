import { describe, expect, it } from "vitest";
import { z } from "zod";

import { OutputValidationError, ProviderError } from "../errors";
import { ReviewResultSchema } from "../review/schema";
import { createMockProvider, mockTextResponse } from "./mock";
import { addUsage, generateStructured, MAX_REPAIR_ISSUES } from "./structured";
import type { Message } from "./types";

const PointSchema = z.object({ x: z.number().int(), y: z.number().int() });

const baseMessages: Message[] = [{ role: "user", content: "Give me a point." }];

function run(provider: ReturnType<typeof createMockProvider>, messages: Message[] = baseMessages) {
  return generateStructured({
    provider,
    schema: PointSchema,
    name: "point",
    system: "You return points.",
    messages,
    maxTokens: 500,
  });
}

describe("generateStructured", () => {
  it("returns the parsed value on a valid first response and passes responseFormat", async () => {
    const provider = createMockProvider({
      script: [mockTextResponse('{"x":1,"y":2}', { usage: { inputTokens: 10, outputTokens: 5 }, model: "m-1" })],
    });

    const result = await run(provider);

    expect(result).toEqual({ value: { x: 1, y: 2 }, usage: { inputTokens: 10, outputTokens: 5 }, attempts: 1, model: "m-1" });
    expect(provider.requests).toHaveLength(1);
    const [req] = provider.requests;
    expect(req.responseFormat).toEqual({ name: "point", schema: PointSchema });
    expect(req.system).toBe("You return points.");
    expect(req.maxTokens).toBe(500);
    expect(req.messages).toEqual(baseMessages);
    expect(req.tools).toBeUndefined();
  });

  it("repairs once after a schema failure, summing usage over both attempts", async () => {
    const bad = mockTextResponse('{"x":"one"}', {
      usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 3 },
    });
    const good = mockTextResponse('{"x":1,"y":2}', { usage: { inputTokens: 20, outputTokens: 5 } });
    const provider = createMockProvider({ script: [bad, good] });

    const result = await run(provider);

    expect(result.value).toEqual({ x: 1, y: 2 });
    expect(result.attempts).toBe(2);
    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 9, cacheReadTokens: 3 });

    const retry = provider.requests[1];
    expect(retry.responseFormat?.name).toBe("point");
    expect(retry.messages).toHaveLength(3);
    expect(retry.messages[0]).toEqual(baseMessages[0]);
    expect(retry.messages[1]).toBe(bad.message);
    const repair = retry.messages[2];
    expect(repair.role).toBe("user");
    expect(typeof repair.content).toBe("string");
    expect(repair.content).toContain('JSON schema "point"');
    expect(repair.content).toMatch(/^- x: /m);
    expect(repair.content).toMatch(/^- y: /m);
    // The caller's history is never mutated.
    expect(baseMessages).toHaveLength(1);
  });

  it("throws OutputValidationError when the repair also fails", async () => {
    const provider = createMockProvider({
      script: [mockTextResponse('{"x":1}'), mockTextResponse('{"y":2}')],
    });

    const error = await run(provider).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OutputValidationError);
    const validation = error as OutputValidationError;
    expect(validation.attempts).toBe(2);
    expect(validation.issues).toEqual([expect.stringMatching(/^x: /)]);
    expect(validation.code).toBe("output_validation_error");
    expect(provider.requests).toHaveLength(2);
  });

  it("treats non-JSON text as a failed attempt without echoing it or stripping fences", async () => {
    const provider = createMockProvider({
      script: [
        mockTextResponse('Here you go:\n```json\n{"x":1,"y":2}\n```'),
        mockTextResponse('```json\n{"x":1,"y":2}\n```'),
      ],
    });

    const error = await run(provider).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OutputValidationError);
    expect((error as OutputValidationError).issues).toEqual(["(root): Response was not valid JSON"]);
    const repair = provider.requests[1].messages.at(-1);
    expect(repair?.content).toContain("(root): Response was not valid JSON");
    expect(repair?.content).not.toContain("Here you go");
  });

  it("recovers from non-JSON text when the repair is valid", async () => {
    const provider = createMockProvider({
      script: [mockTextResponse("I cannot format that."), mockTextResponse('{"x":3,"y":4}')],
    });

    await expect(run(provider)).resolves.toMatchObject({ value: { x: 3, y: 4 }, attempts: 2 });
  });

  it("throws ProviderError('refusal') on a refusal without retrying", async () => {
    const provider = createMockProvider({
      script: [mockTextResponse("", { stopReason: "refusal" }), mockTextResponse('{"x":1,"y":2}')],
    });

    const error = await run(provider).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe("refusal");
    expect((error as ProviderError).retryable).toBe(false);
    expect(provider.requests).toHaveLength(1);
  });

  it("counts a max_tokens stop as a failed attempt even if the text parses", async () => {
    const truncated = mockTextResponse('{"x":1,"y":2}', { stopReason: "max_tokens" });
    const provider = createMockProvider({ script: [truncated, mockTextResponse('{"x":5,"y":6}')] });

    const result = await run(provider);

    expect(result).toMatchObject({ value: { x: 5, y: 6 }, attempts: 2 });
    expect(provider.requests[1].messages.at(-1)?.content).toContain("output token limit");

    const twice = createMockProvider({ script: [truncated, truncated] });
    await expect(run(twice)).rejects.toBeInstanceOf(OutputValidationError);
  });

  it("does not replay an empty assistant turn before the repair message", async () => {
    const provider = createMockProvider({
      script: [mockTextResponse("", { stopReason: "max_tokens" }), mockTextResponse('{"x":1,"y":2}')],
    });

    await run(provider);

    const retry = provider.requests[1].messages;
    expect(retry.map((message) => message.role)).toEqual(["user", "user"]);
  });

  it("caps the issues listed in the repair message", async () => {
    const ListSchema = z.object({ items: z.array(z.number()) });
    const many = JSON.stringify({ items: Array.from({ length: MAX_REPAIR_ISSUES + 5 }, () => "nope") });
    const provider = createMockProvider({ script: [mockTextResponse(many), mockTextResponse(many)] });

    const error = await generateStructured({
      provider,
      schema: ListSchema,
      name: "list",
      messages: baseMessages,
    }).catch((e: unknown) => e);

    const issues = (error as OutputValidationError).issues;
    expect(issues).toHaveLength(MAX_REPAIR_ISSUES + 1);
    expect(issues.at(-1)).toBe("...and 5 more");
    const repair = String(provider.requests[1].messages.at(-1)?.content);
    expect(repair.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(MAX_REPAIR_ISSUES + 1);
  });

  it("forwards the abort signal to the provider", async () => {
    const controller = new AbortController();
    controller.abort();
    const provider = createMockProvider({ script: [mockTextResponse('{"x":1,"y":2}')] });

    await expect(
      generateStructured({ provider, schema: PointSchema, name: "point", messages: baseMessages, signal: controller.signal }),
    ).rejects.toThrow();
  });

  it("validates the Mock provider's default review against ReviewResultSchema on the first try", async () => {
    const provider = createMockProvider();
    const messages: Message[] = [
      {
        role: "user",
        content: '<untrusted_code language="javascript">\nvar x = eval(input);\n</untrusted_code>',
      },
    ];

    const result = await generateStructured({ provider, schema: ReviewResultSchema, name: "review_result", messages });

    expect(result.attempts).toBe(1);
    expect(result.model).toBe("mock-1");
    expect(result.value.findings.map((finding) => finding.category)).toContain("security");
  });
});

describe("addUsage", () => {
  it("sums token counts and keeps cache counters only when reported", () => {
    expect(addUsage({ inputTokens: 1, outputTokens: 2 }, { inputTokens: 3, outputTokens: 4 })).toEqual({
      inputTokens: 4,
      outputTokens: 6,
    });
    expect(
      addUsage(
        { inputTokens: 1, outputTokens: 2, cacheWriteTokens: 7 },
        { inputTokens: 0, outputTokens: 0, cacheReadTokens: 2, cacheWriteTokens: 1 },
      ),
    ).toEqual({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 2, cacheWriteTokens: 8 });
  });
});
