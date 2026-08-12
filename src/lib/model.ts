/**
 * Resolves the `SANDBOX_COPILOT_MODEL` setting to a concrete AI SDK model.
 *
 * Spec format is `provider/model`, matching CopilotKit's own convention:
 *
 *   anthropic/claude-opus-5
 *   xai/grok-4.6
 *
 * A bare id (`claude-opus-5`) is accepted and assumed to be Anthropic, so the setting
 * stays backwards compatible.
 */

import { anthropic } from "@ai-sdk/anthropic";
import { xai } from "@ai-sdk/xai";
import type { LanguageModel } from "ai";

export const MODEL_PROVIDERS = {
  anthropic: { envVar: "ANTHROPIC_API_KEY", create: (id: string) => anthropic(id) },
  xai: { envVar: "XAI_API_KEY", create: (id: string) => xai(id) },
} as const;

export type ModelProvider = keyof typeof MODEL_PROVIDERS;

export const DEFAULT_MODEL_SPEC = "anthropic/claude-opus-5";

export class ModelConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelConfigError";
  }
}

export interface ParsedModelSpec {
  provider: ModelProvider;
  modelId: string;
  /** `provider/modelId`, for display and logging. */
  label: string;
}

/** Split and validate a spec without touching credentials or constructing a model. */
export function parseModelSpec(spec: string): ParsedModelSpec {
  const trimmed = (spec ?? "").trim();
  if (!trimmed) throw new ModelConfigError("SANDBOX_COPILOT_MODEL is empty.");

  // A provider prefix with nothing after it is a typo, not a bare model id — catch it
  // before the fallback below silently treats "xai/" as an Anthropic model.
  if (/^[A-Za-z][\w-]*[/:]\s*$/.test(trimmed)) {
    throw new ModelConfigError(`No model id in "${spec}".`);
  }

  // Accept `provider:model` too — CopilotKit normalizes both separators.
  const match = /^([A-Za-z][\w-]*)[/:](.+)$/.exec(trimmed);

  if (!match) {
    // No provider segment: assume Anthropic so existing configs keep working.
    return { provider: "anthropic", modelId: trimmed, label: `anthropic/${trimmed}` };
  }

  const provider = match[1].toLowerCase();
  const modelId = match[2].trim();

  if (!modelId) throw new ModelConfigError(`No model id in "${spec}".`);

  if (!(provider in MODEL_PROVIDERS)) {
    throw new ModelConfigError(
      `Unknown model provider "${provider}" in "${spec}". ` +
        `Supported: ${Object.keys(MODEL_PROVIDERS).join(", ")}.`,
    );
  }

  return { provider: provider as ModelProvider, modelId, label: `${provider}/${modelId}` };
}

/**
 * Build the model, failing loudly when its credential is absent.
 *
 * Without this check a missing key surfaces as an opaque 401 on the user's first message,
 * which reads like a broken app rather than a missing environment variable.
 */
export function resolveModel(spec: string = DEFAULT_MODEL_SPEC): ParsedModelSpec & {
  model: LanguageModel;
} {
  const parsed = parseModelSpec(spec);
  const { envVar, create } = MODEL_PROVIDERS[parsed.provider];

  if (!process.env[envVar]?.trim()) {
    throw new ModelConfigError(
      `${parsed.label} needs ${envVar}, which is not set. ` +
        `Add it to .env.local and restart the dev server.`,
    );
  }

  return { ...parsed, model: create(parsed.modelId) };
}
