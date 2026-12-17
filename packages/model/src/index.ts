/**
 * The one place the app reaches a model. Nebius Token Factory when NEBIUS_API_KEY is set; otherwise OpenRouter
 * running the same open model. Both speak the OpenAI chat API, so nothing else changes.
 *
 * A live call cannot wait on a stuck request. Every request gives up after TIMEOUT_MS; when both keys are set, a
 * request Nebius does not answer in time goes once to the same model on OpenRouter.
 */
import OpenAI from "openai";

export interface Provider {
  name: "nebius" | "openrouter";
  client: OpenAI;
  /** Writes screens. */
  screenModel: string;
  /** Makes quick decisions on the call (which key, is this a person). */
  decisionModel: string;
}

export interface ModelConfig extends Provider {
  provider: Provider["name"];
  /** Tried once when the main provider fails or times out. */
  fallback?: Provider;
  log?: (msg: string) => void;
}

const TIMEOUT_MS = Number(process.env.MB_MODEL_TIMEOUT_MS ?? 8_000);
const NEBIUS_DEFAULT = "deepseek-ai/DeepSeek-V4.1-Flash-1017";
const OPENROUTER_DEFAULT = "deepseek/deepseek-v4.1-flash-1017";

function nebius(env: NodeJS.ProcessEnv, retries: number): Provider {
  return {
    name: "nebius",
    client: new OpenAI({ baseURL: "https://api.tokenfactory.nebius.com/v1/", apiKey: env.NEBIUS_API_KEY, timeout: TIMEOUT_MS, maxRetries: retries }),
    screenModel: env.SCREEN_MODEL || NEBIUS_DEFAULT,
    decisionModel: env.DECISION_MODEL || env.SCREEN_MODEL || NEBIUS_DEFAULT,
  };
}

function openrouter(env: NodeJS.ProcessEnv): Provider {
  return {
    name: "openrouter",
    client: new OpenAI({ baseURL: "https://openrouter.ai/api/v1", apiKey: env.OPENROUTER_API_KEY, timeout: TIMEOUT_MS, maxRetries: 1 }),
    screenModel: env.OPENROUTER_SCREEN_MODEL || OPENROUTER_DEFAULT,
    decisionModel: env.OPENROUTER_DECISION_MODEL || env.OPENROUTER_SCREEN_MODEL || OPENROUTER_DEFAULT,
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

/** Runs a request on the main provider, then once on the fallback if the first failed. */
export async function withFallback<T>(m: ModelConfig, run: (p: Provider) => Promise<T>): Promise<T> {
  try {
    return await run(m);
  } catch (e) {
    if (!m.fallback) throw e;
    m.log?.(`${m.provider} failed (${String(e).slice(0, 80)}); trying ${m.fallback.name}`);
    return run(m.fallback);
  }
}
