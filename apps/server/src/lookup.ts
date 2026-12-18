/**
 * Finds a company's customer-service number before the call: a Google search through Monid, then the model picks
 * the number that fits the caller's goal. A number is only returned if it appears, digit for digit, in the search
 * result it is credited to, so the model can never invent one. Results are cached on disk: each company is searched
 * once a week at most.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { withFallback, type ModelConfig } from "@mb/model";

export interface Found {
  company: string;
  /** E.164, ready to dial. */
  number: string;
  /** As people write it, e.g. 800-221-1212. */
  display: string;
  /** What this number is for, in a few words. */
  label: string;
  hours: string | null;
  source: { title: string; url: string };
  others: { label: string; display: string }[];
  /** The search cost in dollars, as Monid reported it; 0 when it came from the cache. */
  costUsd: number;
  cached: boolean;
}

export interface SearchResult {
  title: string;
  link: string;
  snippet: string;
}

const MONID_RUN = "https://api.monid.ai/v1/run";
/** A Google search costs $0.002 through this endpoint today; the cap stops a price change from surprising anyone. */
const MAX_COST = 0.01;
const WEEK_MS = 7 * 86_400_000;
const CACHE_DIR = fileURLToPath(new URL("../.cache/", import.meta.url));
const CACHE_FILE = `${CACHE_DIR}lookup.json`;

type Cache = Record<string, { found: Found; at: number }>;
let cache: Cache | null = null;

function loadCache(): Cache {
  if (cache) return cache;
  try {
    cache = existsSync(CACHE_FILE) ? (JSON.parse(readFileSync(CACHE_FILE, "utf8")) as Cache) : {};
  } catch {
    cache = {};
  }
  return cache;
}

function saveCache() {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 1));
  } catch {
    // A cache that cannot be written only costs another search next time.
  }
}

export function lookupAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.MONID_API_KEY);
}

/** Runs one Google search through Monid. */
export async function searchGoogle(
  apiKey: string,
  query: string,
  signal?: AbortSignal,
): Promise<{ results: SearchResult[]; costUsd: number }> {
  const res = await fetch(MONID_RUN, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      provider: "cloro",
      endpoint: "/google/search",
      input: { body: { query, country: "US", pages: 1 } },
      maxCost: MAX_COST,
    }),
    signal: signal ?? AbortSignal.timeout(30_000),
  });
  if (res.status === 402) throw new Error("The lookup service is out of credit.");
  if (res.status === 429) throw new Error("The lookup service is busy. Try again in a minute.");
  const body = (await res.json().catch(() => ({}))) as {
    status?: string;
    errorCode?: string;
    billing?: { reportedCost?: { value?: number; unit?: string } };
    output?: { result?: { organicResults?: (Partial<SearchResult> & { displayedLink?: string; redirectLink?: string })[] } };
  };
  if (!res.ok || body.status !== "COMPLETED") throw new Error(`The search failed (${body.errorCode ?? body.status ?? res.status}).`);
  const cost = body.billing?.reportedCost;
  const costUsd = cost?.unit === "MICRO_DOLLAR" ? (cost.value ?? 0) / 1e6 : 0;
  const results = (body.output?.result?.organicResults ?? []).slice(0, 8).map((r) => ({
    title: String(r.title ?? ""),
    // Some results carry only the address Google displays ("https://www.delta.com > ... > Help") and a redirect.
    link: String(r.link ?? r.displayedLink?.split(" > ")[0] ?? r.redirectLink ?? ""),
    snippet: String(r.snippet ?? ""),
  }));
  return { results, costUsd };
}

const PICK_SYSTEM = `You find the customer-service phone number a caller should dial. You are given Google results.
Answer only JSON:
{"company":"<official name>","number":"<the number exactly as written in a result>","label":"<what it is for, at most five words>","hours":"<opening hours as stated in the results, or null>","source":<index of the result it came from>,"others":[{"label":"<at most five words>","number":"<as written>"}]}
Rules:
- Use only numbers written in the results. Never complete, guess or reformat a number.
- Prefer the company's own website over directories and review sites.
- Pick the line that best serves the caller's goal; put up to three other useful lines in "others".
- Each label comes from the words written next to that number in its result, never from guesswork.
- If no result has a customer-service number, answer {"number":null}.`;

const NANP = /(?:\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/;

/** The ten digits of the first North American number written in the text ("1-800-XFINITY (1-800-934-6489)" too). */
export function nanpDigits(text: string): string | null {
  const m = NANP.exec(text);
  return m ? `${m[1]}${m[2]}${m[3]}` : null;
}

/** True when these ten digits appear in the text, however they were punctuated. */
export function writtenIn(digits: string, text: string): boolean {
  return text.replace(/\D/g, "").includes(digits);
}

const dashed = (d: string) => `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
/** Only toll-free lines can be called from the app, so only those are offered as alternatives. */
const tollFree = (d: string) => /^8(00|33|44|55|66|77|88)/.test(d);

/** Turns the model's pick into a Found, or null when its number is not in the result it names. */
export function pickFromResults(raw: string, results: SearchResult[], costUsd: number): Found | null {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  const digits = typeof j.number === "string" ? nanpDigits(j.number) : null;
  if (!digits) return null;
  const named = results[Number(j.source)];
  const src = named && writtenIn(digits, `${named.title} ${named.snippet}`) ? named : results.find((r) => writtenIn(digits, `${r.title} ${r.snippet}`));
  if (!src) return null;
  const all = results.map((r) => `${r.title} ${r.snippet}`).join(" ");
  const others = (Array.isArray(j.others) ? j.others : [])
    .map((o) => o as { label?: unknown; number?: unknown })
    .map((o) => ({ label: String(o.label ?? "").slice(0, 40), d: typeof o.number === "string" ? nanpDigits(o.number) : null }))
    .filter((o): o is { label: string; d: string } => !!o.d && o.d !== digits && tollFree(o.d) && writtenIn(o.d, all))
    .slice(0, 3)
    .map((o) => ({ label: o.label, display: dashed(o.d) }));
  return {
    company: String(j.company ?? "").slice(0, 60),
    number: `+1${digits}`,
    display: dashed(digits),
    label: String(j.label ?? "Customer service").slice(0, 40),
    hours: typeof j.hours === "string" && j.hours.trim() ? j.hours.slice(0, 80) : null,
    source: { title: src.title.slice(0, 120), url: src.link },
    others,
    costUsd,
    cached: false,
  };
}

export async function findCompany(
  model: ModelConfig,
  apiKey: string,
  input: { name: string; goal: string },
  log: (m: string) => void = () => {},
): Promise<Found | null> {
  const key = input.name.trim().toLowerCase();
  const hit = loadCache()[key];
  if (hit && Date.now() - hit.at < WEEK_MS) return { ...hit.found, cached: true, costUsd: 0 };

  const t0 = Date.now();
  let { results, costUsd } = await searchGoogle(apiKey, `${input.name} customer service phone number hours`);
  // The search now and then comes back empty (and unbilled); a second try usually fills it.
  if (!results.length) ({ results, costUsd } = await searchGoogle(apiKey, `${input.name} customer service phone number`));
  log(`lookup "${input.name}": ${results.length} results, $${costUsd.toFixed(4)}, ${Date.now() - t0}ms`);
  if (!results.length) return null;
  const listing = results.map((r, i) => `[${i}] ${r.title}\n${r.link}\n${r.snippet}`).join("\n\n");
  // Not on a live call, so the pick may take longer than the call's 8 s limit; the model reasons before answering,
  // usually for a few hundred tokens. Now and then it reasons past the limit and answers nothing: then it tries once more.
  const pick = () =>
    withFallback({ ...model, log }, (p) =>
      p.client.chat.completions.create({
        model: p.decisionModel,
        temperature: 0,
        max_tokens: 6000,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: PICK_SYSTEM },
          {
            role: "user",
            content: `Company: ${input.name}\nCaller's goal: ${input.goal || "general customer service"}\n\nResults:\n${listing}`,
          },
        ],
      }, { timeout: 40_000 }),
    );
  let found: Found | null = null;
  for (let attempt = 1; attempt <= 2 && !found; attempt++) {
    const res = await pick();
    const raw = res.choices[0]?.message?.content ?? "{}";
    found = pickFromResults(raw, results, costUsd);
    const reason = res.choices[0]?.finish_reason;
    if (!found) log(`lookup "${input.name}": no number kept (${reason}, try ${attempt}) from ${raw.slice(0, 300)}`);
    if (!found && reason !== "length") break;
  }
  if (found) {
    loadCache()[key] = { found, at: Date.now() };
    saveCache();
  }
  return found;
}
