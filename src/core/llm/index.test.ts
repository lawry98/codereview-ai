import { afterEach, describe, expect, it, vi } from "vitest";

import { getConfig } from "../config";
import { ConfigError } from "../errors";
import { createProvider } from "./index";

const ANTHROPIC_KEY = "sk-ant-test-key-not-real";
const OPENAI_KEY = "sk-openai-test-key-not-real";
const BYOK_KEY = "sk-ant-byok-test-key-not-real";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createProvider", () => {
  it("picks the Mock provider when no keys are configured", () => {
    const provider = createProvider({ config: getConfig({}) });

    expect(provider).toMatchObject({ id: "mock", model: "mock-1", simulated: true });
  });

  it("picks Anthropic with the default model when its key is configured, without any network call", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const provider = createProvider({ config: getConfig({ ANTHROPIC_API_KEY: ANTHROPIC_KEY }) });

    expect(provider).toMatchObject({ id: "anthropic", model: "claude-opus-5-5", simulated: false });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("uses the configured provider and model env vars", () => {
    expect(createProvider({ config: getConfig({ OPENAI_API_KEY: OPENAI_KEY, OPENAI_MODEL: "gpt-x" }) })).toMatchObject(
      { id: "openai", model: "gpt-x", simulated: false },
    );
    expect(
      createProvider({
        config: getConfig({ ANTHROPIC_API_KEY: ANTHROPIC_KEY, ANTHROPIC_MODEL: "claude-custom" }),
      }),
    ).toMatchObject({ id: "anthropic", model: "claude-custom" });
    expect(
      createProvider({ config: getConfig({ AI_PROVIDER: "mock", ANTHROPIC_API_KEY: ANTHROPIC_KEY }) }),
    ).toMatchObject({ id: "mock", simulated: true });
  });

  it("reads process.env when no config is given", () => {
    vi.stubEnv("AI_PROVIDER", "mock");
    expect(createProvider()).toMatchObject({ id: "mock" });

    vi.stubEnv("AI_PROVIDER", "openai");
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(() => createProvider()).toThrow(ConfigError);
  });

  it("lets callers pick the provider and model explicitly", () => {
    const config = getConfig({ ANTHROPIC_API_KEY: ANTHROPIC_KEY, OPENAI_API_KEY: OPENAI_KEY });

    expect(createProvider({ config, provider: "openai" })).toMatchObject({ id: "openai", model: "gpt-5" });
    expect(createProvider({ config, provider: "mock" })).toMatchObject({ id: "mock", simulated: true });
    expect(createProvider({ config, model: "claude-other" })).toMatchObject({ id: "anthropic", model: "claude-other" });
    expect(createProvider({ config, model: "  " })).toMatchObject({ model: "claude-opus-5-5" });
  });

  it("throws ConfigError when the selected provider has no key", () => {
    const config = getConfig({});

    expect(() => createProvider({ config, provider: "anthropic" })).toThrow(ConfigError);
    expect(() => createProvider({ config, provider: "openai" })).toThrow(ConfigError);
  });

  it("uses a per-request apiKey override (BYOK) in memory only", () => {
    const config = getConfig({});
    const snapshot = JSON.stringify(config);

    const anthropic = createProvider({ config, provider: "anthropic", apiKey: ` ${BYOK_KEY} ` });
    const openai = createProvider({ config, provider: "openai", apiKey: BYOK_KEY });

    expect(anthropic).toMatchObject({ id: "anthropic", simulated: false });
    expect(openai).toMatchObject({ id: "openai", simulated: false });
    // The key is neither written back to the config nor exposed on the provider object.
    expect(JSON.stringify(config)).toBe(snapshot);
    for (const provider of [anthropic, openai]) {
      expect(JSON.stringify(provider)).not.toContain(BYOK_KEY);
      expect(Object.values(provider)).not.toContain(BYOK_KEY);
    }
  });

  it("rejects an empty apiKey and an apiKey for the Mock provider", () => {
    const config = getConfig({ ANTHROPIC_API_KEY: ANTHROPIC_KEY });

    expect(() => createProvider({ config, apiKey: "   " })).toThrow(/empty/);
    expect(() => createProvider({ config, provider: "mock", apiKey: BYOK_KEY })).toThrow(ConfigError);
    expect(() => createProvider({ config: getConfig({}), apiKey: BYOK_KEY })).toThrow(ConfigError);
  });

  it("never echoes key values in configuration errors", () => {
    try {
      createProvider({ config: getConfig({}), provider: "mock", apiKey: BYOK_KEY });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).not.toContain(BYOK_KEY);
    }
  });
});
