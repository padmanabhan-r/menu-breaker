/**
 * The one place the app reaches a model. Nebius Token Factory when NEBIUS_API_KEY is set; otherwise OpenRouter
 * running the same open model. Both speak the OpenAI chat API, so nothing else changes.
 *
 * A live call cannot wait on a stuck request. Every request gives up after TIMEOUT_MS; when both keys are set, a
 * request Nebius does not answer in time goes once to the same model on OpenRouter.
 *
 * Reading the line is a quick decision, so it runs with the model's thinking turned off (`quick`) and a shorter
 * limit (READ_TIMEOUT_MS): about 1.5 s instead of 4 s or more, and no reply left empty because the thinking ran long.
 */
import OpenAI from "openai";

export interface Provider {
  name: "nebius" | "openrouter";
  client: OpenAI;
  /** Writes screens. */
  screenModel: string;
  /** Makes quick decisions on the call (which key, is this a person). */
  decisionModel: string;
  /** Extra request fields that turn the model's thinking off, for decisions that must come back in a second or two. */
  quick: Record<string, unknown>;
}

export interface ModelConfig extends Provider {
  provider: Provider["name"];
  /** Tried once when the main provider fails or times out. */
  fallback?: Provider;
  log?: (msg: string) => void;
}

const TIMEOUT_MS = Number(process.env.MB_MODEL_TIMEOUT_MS ?? 8_000);
/** The longest a read of the line may take before it is tried again. */
export const READ_TIMEOUT_MS = Number(process.env.MB_READ_TIMEOUT_MS ?? 5_000);
/** Set DECISION_THINKING=on to let the model think before each read: slower, for comparing. */
const thinking = (env: NodeJS.ProcessEnv) => env.DECISION_THINKING === "on";
const NEBIUS_DEFAULT = "deepseek-ai/DeepSeek-V4.1-Flash-1017";
const OPENROUTER_DEFAULT = "deepseek/deepseek-v4.1-flash-1017";

function nebius(env: NodeJS.ProcessEnv, retries: number): Provider {
  return {
    name: "nebius",
    client: new OpenAI({ baseURL: "https://api.tokenfactory.nebius.com/v1/", apiKey: env.NEBIUS_API_KEY, timeout: TIMEOUT_MS, maxRetries: retries }),
    screenModel: env.SCREEN_MODEL || NEBIUS_DEFAULT,
    decisionModel: env.DECISION_MODEL || env.SCREEN_MODEL || NEBIUS_DEFAULT,
    quick: thinking(env) ? {} : { chat_template_kwargs: { thinking: false } },
  };
}

function openrouter(env: NodeJS.ProcessEnv): Provider {
  return {
    name: "openrouter",
    client: new OpenAI({ baseURL: "https://openrouter.ai/api/v1", apiKey: env.OPENROUTER_API_KEY, timeout: TIMEOUT_MS, maxRetries: 1 }),
    screenModel: env.OPENROUTER_SCREEN_MODEL || OPENROUTER_DEFAULT,
    decisionModel: env.OPENROUTER_DECISION_MODEL || env.OPENROUTER_SCREEN_MODEL || OPENROUTER_DEFAULT,
    quick: thinking(env) ? {} : { reasoning: { enabled: false } },
  };
}

export function modelConfig(env: NodeJS.ProcessEnv = process.env): ModelConfig {
  if (env.NEBIUS_API_KEY) {
    const backup = env.OPENROUTER_API_KEY && env.MB_NO_FALLBACK !== "1" ? openrouter(env) : undefined;
    // With a backup, a stuck Nebius request goes straight to it instead of being retried on Nebius.
    const main = nebius(env, backup ? 0 : 1);
    return { ...main, provider: main.name, fallback: backup };
  }
  if (env.OPENROUTER_API_KEY) {
    const main = openrouter(env);
    return { ...main, provider: main.name };
  }
  throw new Error("Set NEBIUS_API_KEY (or OPENROUTER_API_KEY for development) in .env");
}

/**
 * Runs a request on the main provider, then once on the fallback if the first failed. With `retry`, a request that
 * has no fallback is tried once more on the main provider instead.
 */
export async function withFallback<T>(m: ModelConfig, run: (p: Provider) => Promise<T>, opts: { retry?: boolean } = {}): Promise<T> {
  try {
    return await run(m);
  } catch (e) {
    const next = m.fallback ?? (opts.retry ? m : undefined);
    if (!next) throw e;
    m.log?.(`${m.provider} failed (${String(e).slice(0, 80)}); trying ${next.name}${next === m ? " again" : ""}`);
    return run(next);
  }
}
