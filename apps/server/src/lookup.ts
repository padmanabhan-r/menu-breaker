/**
 * Finds a company's customer-service number before the call: a Google search through Monid, then the model picks
 * the number that fits the caller's goal. A number is only returned if it appears, digit for digit, in the search
 * result it is credited to, so the model can never invent one. Results are cached on disk: each company is searched
 * once a week at most.
 *
 * The company's own site comes first, its contact and help pages before anything else. Directories, complaint sites
 * and the company's investor, careers and press pages are used only when nothing better has a number, and then the
 * label says where the number came from.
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
  /** The number came from the company's own site, not a directory or another company's page. */
  ownSite: boolean;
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
// Numbers found before results were ranked by site are not reused.
const CACHE_FILE = `${CACHE_DIR}lookup-v2.json`;
/** Monid's search takes 5 to 40 s; a shorter limit turned slow searches into errors. */
const SEARCH_TIMEOUT_MS = 60_000;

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
    signal: signal ?? AbortSignal.timeout(SEARCH_TIMEOUT_MS),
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
- Each result says whose site it is on. Prefer the company's own site, its contact or help pages first.
- Pick the line that best serves the caller's goal; put up to three other useful lines in "others".
- Each label comes from the words written next to that number in its result, never from guesswork.
- If no result has a customer-service number, answer {"number":null}.`;

const NANP = /(?:\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/;

/** The ten digits of the first North American number written in the text ("1-800-XFINITY (1-800-934-6489)" too). */
export function nanpDigits(text: string): string | null {
  const m = NANP.exec(text);
  return m ? `${m[1]}${m[2]}${m[3]}` : null;
}

const KEYPAD: Record<string, string> = Object.fromEntries(
  ["ABC2", "DEF3", "GHI4", "JKL5", "MNO6", "PQRS7", "TUV8", "WXYZ9"].flatMap((g) => [...g.slice(0, -1)].map((c) => [c, g.at(-1)!])),
);
/** A toll-free number spelled with letters, e.g. 1-800-HILTONS or 1-800-UNITED-1: its first seven characters count. */
const VANITY = /(?:\+?1[\s.-]?)?\(?(8(?:00|33|44|55|66|77|88))\)?[\s.-]?((?:[A-Z0-9][\s.-]?){7})/;

/** The ten digits of a toll-free number written with letters, or null. */
export function vanityDigits(text: string): string | null {
  const m = VANITY.exec(text);
  if (!m || !/[A-Z]/.test(m[2]!)) return null;
  const rest = m[2]!.replace(/[^A-Z0-9]/g, "").slice(0, 7).replace(/[A-Z]/g, (c) => KEYPAD[c] ?? c);
  return rest.length === 7 ? `${m[1]}${rest}` : null;
}

/** The digits of a number as the model wrote it: plain digits first, letters if that is how it is written. */
const digitsOf = (n: unknown) => (typeof n === "string" ? nanpDigits(n) ?? vanityDigits(n) : null);

/** True when the number appears in the text, as digits however punctuated, or spelled the way the model wrote it. */
function writtenAs(digits: string, asWritten: unknown, text: string): boolean {
  if (writtenIn(digits, text)) return true;
  const spelled = typeof asWritten === "string" ? asWritten.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^1/, "") : "";
  return /[A-Z]/.test(spelled) && text.toUpperCase().replace(/[^A-Z0-9]/g, "").includes(spelled);
}

/** True when these ten digits appear in the text, however they were punctuated. */
export function writtenIn(digits: string, text: string): boolean {
  return text.replace(/\D/g, "").includes(digits);
}

const dashed = (d: string) => `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
/** Only toll-free lines can be called from the app, so only those are offered as alternatives. */
const tollFree = (d: string) => /^8(00|33|44|55|66|77|88)/.test(d);

/** Words in company names that say nothing about the web address. */
const GENERIC = new Set(["the", "inc", "llc", "ltd", "co", "corp", "corporation", "company", "group", "customer", "service", "services", "support", "reservations", "member", "of", "and"]);
/** Sites that list other companies' numbers, or what people say about them: last of all. */
const DIRECTORY = /complaint|review|forum|reddit\.|quora\.|wikipedia|contact|phone|number|customerservice|customercare|tollfree|hotline|directory|helpline|human/i;
/** Pages on a company's own site that are not for its customers. */
const OFF_TOPIC = /investor|shareowner|shareholder|careers?\b|jobs\.|\/jobs\b|press|newsroom|media-?cent|\bir\./i;
const CONTACT = /contact|help|support|customer|service|call-us|phone/i;

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** True when the web address belongs to the company: att.com for AT&T, aa.com for American Airlines, fedex.com for FedEx. */
export function ownSite(url: string, company: string): boolean {
  const labels = hostOf(url).split(".");
  if (labels.length < 2) return false;
  // The name part of the address: "united" in help.united.com, "bbc" in bbc.co.uk.
  const main = labels.length >= 3 && labels.at(-2)!.length <= 3 && labels.at(-1)!.length === 2 ? labels.at(-3)! : labels.at(-2)!;
  const words = company.toLowerCase().replace(/&/g, "").split(/[^a-z0-9]+/).filter((w) => w && !GENERIC.has(w));
  if (!words.length) return false;
  const whole = words.join("");
  const initials = words.map((w) => w[0]).join("");
  return main === whole || main === initials || (whole.length >= 4 && main.includes(whole)) || (main.length >= 4 && whole.includes(main)) || words.some((w) => w.length >= 4 && main === w);
}

/** 0 the company's own contact or help page, 1 its other pages, 2 its investor, careers or press pages, 3 anyone else's. */
export function siteTier(r: SearchResult, company: string): 0 | 1 | 2 | 3 {
  if (!ownSite(r.link, company)) return 3;
  if (OFF_TOPIC.test(r.link)) return 2;
  return CONTACT.test(`${r.link} ${r.title}`) ? 0 : 1;
}

/**
 * The results the pick chooses from, best first: the company's own customer pages that carry a number, or, when none
 * does, every result in order of preference, directories last.
 */
export function rankResults(results: SearchResult[], company: string): (SearchResult & { tier: 0 | 1 | 2 | 3 })[] {
  const ranked = results.map((r) => ({ ...r, tier: siteTier(r, company) })).sort((a, b) => a.tier - b.tier);
  const own = ranked.filter((r) => r.tier <= 1 && nanpDigits(`${r.title} ${r.snippet}`));
  if (own.length) return own;
  const directory = (r: { tier: number; link: string }) => r.tier === 3 && DIRECTORY.test(hostOf(r.link));
  return [...ranked.filter((r) => !directory(r)), ...ranked.filter(directory)];
}

/** Pulls the JSON object out of a reply that may carry words or fences around it. */
function jsonIn(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Turns the model's pick into a Found, or null when its number is not in the result it names. */
export function pickFromResults(raw: string, results: SearchResult[], costUsd: number, company = ""): Found | null {
  const j = jsonIn(raw);
  if (!j) return null;
  const digits = digitsOf(j.number);
  if (!digits) return null;
  const inResult = (r: SearchResult) => writtenAs(digits, j.number, `${r.title} ${r.snippet}`);
  const named = results[Number(j.source)];
  const src = named && inResult(named) ? named : results.find(inResult);
  if (!src) return null;
  const all = results.map((r) => `${r.title} ${r.snippet}`).join(" ");
  const others = (Array.isArray(j.others) ? j.others : [])
    .map((o) => o as { label?: unknown; number?: unknown })
    .map((o) => ({ label: String(o.label ?? "").slice(0, 40), d: digitsOf(o.number), n: o.number }))
    .filter((o): o is { label: string; d: string; n: unknown } => !!o.d && o.d !== digits && tollFree(o.d) && writtenAs(o.d, o.n, all))
    .slice(0, 3)
    .map((o) => ({ label: o.label, display: dashed(o.d) }));
  const tier = company ? siteTier(src, company) : 0;
  const label = String(j.label ?? "Customer service").slice(0, 40);
  return {
    company: String(j.company ?? "").slice(0, 60),
    number: `+1${digits}`,
    display: dashed(digits),
    // Said plainly when the number is not from the company's own customer pages.
    label: tier === 3 ? `${label}, from a third-party page` : tier === 2 ? `${label}, not from a support page` : label,
    ownSite: tier < 3,
    hours: typeof j.hours === "string" && j.hours.trim() ? j.hours.slice(0, 80) : null,
    source: { title: src.title.slice(0, 120), url: src.link },
    others,
    costUsd,
    cached: false,
  };
}

/** When the pick gives nothing usable: the first toll-free number written in the best result, if any. */
export function firstTollFree(results: SearchResult[], costUsd: number, company: string): Found | null {
  for (const [i, r] of results.entries()) {
    const text = `${r.title} ${r.snippet}`;
    const d = [...text.matchAll(new RegExp(NANP.source, "g"))].map((m) => `${m[1]}${m[2]}${m[3]}`).find(tollFree);
    if (d) return pickFromResults(JSON.stringify({ company, number: d, label: "Number on this page", source: i }), results, costUsd, company);
  }
  return null;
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
  const pool = rankResults(results, input.name);
  const whose = ["the company's own contact or help page", "the company's own site", "the company's own site, not a customer page", "another site"];
  const listing = pool.map((r, i) => `[${i}] ${r.title}\n${r.link} (${whose[r.tier]})\n${r.snippet}`).join("\n\n");
  // With thinking off the pick answers in a second or two; a slow or empty answer is tried once more.
  const pick = () =>
    withFallback(
      { ...model, log },
      (p) =>
        p.client.chat.completions.create(
          {
            model: p.decisionModel,
            temperature: 0,
            max_tokens: 1500,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: PICK_SYSTEM },
              {
                role: "user",
                content: `Company: ${input.name}\nCaller's goal: ${input.goal || "general customer service"}\n\nResults:\n${listing}`,
              },
            ],
            ...p.quick,
          },
          { timeout: 20_000, maxRetries: 0 },
        ),
      { retry: true },
    );
  let found: Found | null = null;
  for (let attempt = 1; attempt <= 2 && !found; attempt++) {
    try {
      const res = await pick();
      const raw = res.choices[0]?.message?.content ?? "{}";
      found = pickFromResults(raw, pool, costUsd, input.name);
      if (!found) log(`lookup "${input.name}": no number kept (${res.choices[0]?.finish_reason}, try ${attempt}) from ${raw.slice(0, 300)}`);
      if (!found && res.choices[0]?.finish_reason !== "length") break;
    } catch (e) {
      log(`lookup "${input.name}": the pick failed (${String(e).slice(0, 120)})`);
      break;
    }
  }
  // A number really written on the best page beats no number at all.
  found ??= firstTollFree(pool, costUsd, input.name);
  if (found) {
    loadCache()[key] = { found, at: Date.now() };
    saveCache();
  }
  return found;
}
