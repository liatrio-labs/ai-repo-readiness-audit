import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { cache } from "promptfoo";

const USD_PER_MTOK = {
  "claude-sonnet-5-5": { input: 2, output: 10 },
};

function toRequest(prompt, { model, max_tokens }) {
  const messages = JSON.parse(prompt);
  return {
    model,
    max_tokens,
    system: messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n"),
    messages: messages.filter((m) => m.role !== "system"),
  };
}

function costOf(model, usage) {
  const price = USD_PER_MTOK[model];
  if (!price) return undefined;
  return (
    (usage.input_tokens * price.input + usage.output_tokens * price.output) /
    1_000_000
  );
}

function responseFrom(message) {
  const output = message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  const { input_tokens, output_tokens } = message.usage;
  return {
    output,
    tokenUsage: {
      prompt: input_tokens,
      completion: output_tokens,
      total: input_tokens + output_tokens,
      numRequests: 1,
    },
    cost: costOf(message.model, message.usage),
  };
}

export default class AnthropicSdkProvider {
  constructor(options = {}) {
    this.config = {
      model: "claude-sonnet-5-5",
      max_tokens: 16000,
      ...options.config,
    };
    this.label = options.label;
    this.providerId = options.id ?? `anthropic-sdk:${this.config.model}`;
  }

  id() {
    return this.providerId;
  }

  get client() {
    this._client ??= new Anthropic();
    return this._client;
  }

  async callApi(prompt) {
    const request = toRequest(prompt, this.config);
    const key = `anthropic-sdk:${createHash("sha256").update(JSON.stringify(request)).digest("hex")}`;
    const store = cache.isCacheEnabled() ? cache.getCache() : null;
    const hit = await store?.get(key);
    if (hit) return { ...hit, cached: true };

    let message;
    try {
      message = await this.client.messages.create(request);
    } catch (error) {
      if (error instanceof Anthropic.APIError)
        return { error: `Anthropic API ${error.status}: ${error.message}` };
      throw error;
    }
    if (message.stop_reason === "refusal")
      return {
        error: `refusal (${message.stop_details?.category ?? "no category"})`,
      };
    if (message.stop_reason === "max_tokens")
      return { error: `hit max_tokens (${this.config.max_tokens})` };

    const response = responseFrom(message);
    await store?.set(key, response);
    return response;
  }
}
