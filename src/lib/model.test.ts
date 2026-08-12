import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_MODEL_SPEC,
  ModelConfigError,
  parseModelSpec,
  resolveModel,
} from "./model";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("parseModelSpec", () => {
  it("parses provider/model", () => {
    expect(parseModelSpec("xai/grok-4.6")).toEqual({
      provider: "xai",
      modelId: "grok-4.6",
      label: "xai/grok-4.6",
    });
  });

  it("accepts a colon separator", () => {
    expect(parseModelSpec("anthropic:claude-opus-5").provider).toBe("anthropic");
  });

  it("is case-insensitive on the provider segment", () => {
    expect(parseModelSpec("XAI/grok-4.6").provider).toBe("xai");
  });

  it("assumes anthropic for a bare model id, so old configs keep working", () => {
    expect(parseModelSpec("claude-opus-5")).toEqual({
      provider: "anthropic",
      modelId: "claude-opus-5",
      label: "anthropic/claude-opus-5",
    });
  });

  it("keeps dots and dashes in the model id intact", () => {
    // grok-4.20-0309-non-reasoning must survive verbatim.
    expect(parseModelSpec("xai/grok-4.20-0309-non-reasoning").modelId).toBe(
      "grok-4.20-0309-non-reasoning",
    );
  });

  it("rejects an unknown provider by name", () => {
    expect(() => parseModelSpec("openai/gpt-5")).toThrow(/Unknown model provider "openai"/);
  });

  it("rejects empty input", () => {
    expect(() => parseModelSpec("")).toThrow(ModelConfigError);
    expect(() => parseModelSpec("   ")).toThrow(/empty/);
  });

  it("rejects a provider prefix with no model id", () => {
    // Must not silently degrade to the bare-id path and become anthropic/"xai/".
    for (const bad of ["xai/", "anthropic:", "xai/  "]) {
      expect(() => parseModelSpec(bad), bad).toThrow(/No model id/);
    }
  });

  it("defaults to an anthropic spec", () => {
    expect(parseModelSpec(DEFAULT_MODEL_SPEC).provider).toBe("anthropic");
  });
});

describe("resolveModel", () => {
  it("names the missing env var instead of failing later with a 401", () => {
    vi.stubEnv("XAI_API_KEY", "");
    expect(() => resolveModel("xai/grok-4.6")).toThrow(/needs XAI_API_KEY/);
  });

  it("builds a model when the credential is present", () => {
    vi.stubEnv("XAI_API_KEY", "test-key");
    const resolved = resolveModel("xai/grok-4.6");

    expect(resolved.label).toBe("xai/grok-4.6");
    expect(resolved.model).toBeDefined();
  });

  it("checks the provider-specific variable, not a shared one", () => {
    // An Anthropic key must not satisfy an xAI spec.
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
    vi.stubEnv("XAI_API_KEY", "");
    expect(() => resolveModel("xai/grok-4.6")).toThrow(/XAI_API_KEY/);

    expect(resolveModel("anthropic/claude-opus-5").label).toBe("anthropic/claude-opus-5");
  });
});
