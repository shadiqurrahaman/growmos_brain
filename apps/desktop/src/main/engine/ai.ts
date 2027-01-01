import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import type { LanguageModel } from "ai";
import type { AiModel, AiProvider, AiProviderStatus, AiStatus, ProviderModelChoices, RecommendedModel } from "@growmos/shared";
import type { Db } from "./db";
import { createFakeModel } from "./fakeModel";
import { UserError } from "./knowledge";
import type { SecretStore } from "./secrets";

const OPENROUTER_MODELS = "https://openrouter.ai/api/v1/models";
const OPENROUTER_AUTH = "https://openrouter.ai/api/v1/auth/key";
const GOOGLE_BASE = "https://generativelanguage.googleapis.com/v1beta";
const ANTHROPIC_BASE = "https://api.anthropic.com/v1";
const OPENAI_BASE = "https://api.openai.com/v1";
const MODELS_TTL_MS = 60 * 60 * 1000;
const HTTP_TIMEOUT_MS = 15_000;
const ENSURE_WAIT_MS = 4_000;

/** Model ids of every provider except OpenRouter carry a prefix; OpenRouter ids stay as they are (older cards keep working). */
const PREFIX: Record<AiProvider, string> = { anthropic: "anthropic:", openai: "openai:", google: "google:", openrouter: "openrouter:" };
export const GOOGLE_PREFIX = PREFIX.google;
export function providerOf(modelId: string): AiProvider {
  for (const p of ["anthropic", "openai", "google", "openrouter"] as const) if (modelId.startsWith(PREFIX[p])) return p;
  return "openrouter";
}
/** The id the provider's own API expects. */
const apiId = (modelId: string) => modelId.slice(modelId.startsWith(PREFIX[providerOf(modelId)]) ? PREFIX[providerOf(modelId)].length : 0);

/** Order matters: the automatic default comes from the first provider in this list that has a key. */
const PROVIDER_IDS: AiProvider[] = ["anthropic", "openai", "google", "openrouter"];
const PROVIDER_NAME: Record<AiProvider, string> = { anthropic: "Claude", openai: "OpenAI", google: "Google Gemini", openrouter: "OpenRouter" };
// The OpenRouter name is the one used before there were several providers, so a saved key still works.
const SECRET: Record<AiProvider, string> = {
  anthropic: "anthropic-key",
  openai: "openai-key",
  google: "google-key",
  openrouter: "openrouter-key",
};
const CACHE_META: Record<AiProvider, string> = {
  anthropic: "ai_models_cache_anthropic",
  openai: "ai_models_cache_openai",
  google: "ai_models_cache_google",
  openrouter: "ai_models_cache_v2",
};

const FAKE_MODELS: AiModel[] = [
  { id: "fake/echo", name: "Test AI (no network)", contextLength: 8000, promptPrice: 0, completionPrice: 0 },
];

type ModelFactory = (modelId: string) => LanguageModel;

/** Guesses the provider from how a key looks; OpenRouter when unsure. */
export function detectProvider(key: string): AiProvider {
  const k = key.trim();
  if (k.startsWith("sk-ant-")) return "anthropic";
  if (k.startsWith("sk-or-")) return "openrouter";
  if (k.startsWith("AIza")) return "google";
  if (k.startsWith("sk-")) return "openai";
  return "openrouter";
}

/**
 * The AI side of the engine: one encrypted key per provider (several can be saved at once), ONE global default
 * model, model lists, and a model object for the Vercel AI SDK routed by the model id's prefix.
 * With `fake` there is no network and no key.
 */
export class AiService {
  private modelsCache: Partial<Record<AiProvider, { at: number; models: AiModel[] }>> = {};
  private ensuring: Promise<void> | null = null;
  private ensureAgain = false;

  constructor(
    private db: Db,
    private secrets: SecretStore,
    private opts: { fake?: boolean; fetch?: typeof fetch; modelFactory?: ModelFactory } = {},
  ) {}

  get fake() {
    return Boolean(this.opts.fake);
  }

  /** Every outbound request gets a 15 s timeout, so a stuck connection can't hang Save or Test. */
  private http(): typeof fetch {
    const base = this.opts.fetch ?? fetch;
    return ((input, init) => base(input, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) })) as typeof fetch;
  }

  /** Waits for the automatic default for at most a few seconds, so saving a key returns promptly. */
  private async ensureSoon() {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.ensureDefaultModel(), new Promise<void>((r) => (timer = setTimeout(r, ENSURE_WAIT_MS)))]);
    clearTimeout(timer);
  }

  private meta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  private setMeta(key: string, value: string | null) {
    if (value === null) this.db.prepare("DELETE FROM meta WHERE key = ?").run(key);
    else this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  private checkProvider(provider: unknown): AiProvider {
    if (PROVIDER_IDS.includes(provider as AiProvider)) return provider as AiProvider;
    throw new UserError("Choose Claude, OpenAI, Google Gemini or OpenRouter.");
  }

  // ── Keys ────────────────────────────────────────────────────────────────

  private providerStatus(p: AiProvider): AiProviderStatus {
    const has = this.secrets.has(SECRET[p]);
    const key = has ? this.secrets.get(SECRET[p]) : null;
    return {
      id: p,
      name: PROVIDER_NAME[p],
      hasKey: key !== null,
      keyUnreadable: has && key === null,
      // Only the last 4 characters ever leave the main process.
      keyHint: key ? `\u2022\u2022\u2022\u2022${key.slice(-4)}` : null,
    };
  }

  status(): AiStatus {
    const providers = PROVIDER_IDS.map((p) => this.providerStatus(p));
    return {
      providers,
      hasKey: this.fake || providers.some((p) => p.hasKey),
      keyUnreadable: this.fake ? false : providers.some((p) => p.keyUnreadable),
      fake: this.fake,
      canStoreKey: this.secrets.canStore(),
      defaultModel: this.defaultModel(),
      defaultModelAuto: this.defaultModelAuto(),
    };
  }

  /** Format check and store, without asking the provider. `setKey` is what the screens call. */
  async saveKey(key: string, provider: AiProvider = detectProvider(key)) {
    const trimmed = typeof key === "string" ? key.trim() : "";
    this.checkProvider(provider);
    if (trimmed.length < 8 || trimmed.length > 400 || /\s/.test(trimmed)) {
      throw new UserError(`That doesn't look like an AI key. Copy it again from ${PROVIDER_NAME[provider]}.`);
    }
    await this.secrets.set(SECRET[provider], trimmed);
  }

  /** Checks the key with the provider and saves it only if it works. Other providers' keys are untouched. */
  async setKey(key: string, provider?: AiProvider) {
    const trimmed = typeof key === "string" ? key.trim() : "";
    const p = this.checkProvider(provider ?? detectProvider(trimmed));
    if (trimmed.length < 8 || trimmed.length > 400 || /\s/.test(trimmed)) {
      throw new UserError(`That doesn't look like an AI key. Copy it again from ${PROVIDER_NAME[p]}.`);
    }
    if (!this.fake) {
      const probe = await this.probe(p, trimmed);
      if (!probe.valid) throw new UserError(`That key didn't work with ${PROVIDER_NAME[p]}.`);
    }
    await this.saveKey(trimmed, p);
    delete this.modelsCache[p];
    await this.ensureSoon();
  }

  clearKey(provider: AiProvider = "openrouter") {
    this.secrets.delete(SECRET[this.checkProvider(provider)]);
    delete this.modelsCache[provider];
  }

  /** Asks the provider whether a key works (no AI call, no cost). Throws only for offline or provider trouble. */
  private async probe(provider: AiProvider, key: string): Promise<{ valid: boolean; limitRemaining: number | null }> {
    const requests: Record<AiProvider, [string, Record<string, string>]> = {
      anthropic: [`${ANTHROPIC_BASE}/models?limit=1`, { "x-api-key": key, "anthropic-version": "2023-06-01" }],
      openai: [`${OPENAI_BASE}/models`, { Authorization: `Bearer ${key}` }],
      google: [`${GOOGLE_BASE}/models?pageSize=1`, { "x-goog-api-key": key }],
      openrouter: [OPENROUTER_AUTH, { Authorization: `Bearer ${key}` }],
    };
    let res: Response;
    try {
      const [url, headers] = requests[provider];
      res = await this.http()(url, { headers });
    } catch {
      throw offline();
    }
    if ([400, 401, 403].includes(res.status)) return { valid: false, limitRemaining: null };
    if (!res.ok) throw new UserError("The AI service had a problem. Please try again.");
    if (provider !== "openrouter") return { valid: true, limitRemaining: null };
    const body = (await res.json().catch(() => null)) as { data?: { limit_remaining?: number | null } } | null;
    const left = body?.data?.limit_remaining;
    return { valid: true, limitRemaining: typeof left === "number" ? left : null };
  }

  /** The saved key of a provider, or a plain error when missing or unreadable. */
  private keyFor(provider: AiProvider): string {
    const key = this.secrets.get(SECRET[provider]);
    if (key) return key;
    throw this.secrets.has(SECRET[provider]) ? unreadableKey() : noKey(provider);
  }

  /** The provider of the default model, else the first provider with a key, else OpenRouter. */
  private primaryProvider(): AiProvider {
    const d = this.defaultModel();
    if (d) return providerOf(d);
    return PROVIDER_IDS.find((p) => this.secrets.has(SECRET[p])) ?? "openrouter";
  }

  /** Checks the saved key of a provider. Never writes the key anywhere. */
  async testConnection(provider?: AiProvider): Promise<{ limitRemaining: number | null }> {
    if (this.fake) return { limitRemaining: null };
    const p = this.checkProvider(provider ?? this.primaryProvider());
    const probe = await this.probe(p, this.keyFor(p));
    if (!probe.valid) throw badKey(p);
    await this.ensureSoon();
    return { limitRemaining: probe.limitRemaining };
  }

  // ── Default model ───────────────────────────────────────────────────────

  defaultModel(): string | null {
    if (this.fake) return "fake/echo";
    return this.meta("ai_default_model") || null;
  }

  /** True while the default was picked by GrowMos and the owner has not chosen one. */
  defaultModelAuto(): boolean {
    if (this.fake || !this.defaultModel()) return false;
    return this.meta("ai_default_auto") !== null;
  }

  /** The owner chose (or cleared) the one global default: it is no longer automatic. */
  setDefaultModel(modelId: string | null) {
    this.setMeta("ai_default_auto", null);
    const id = typeof modelId === "string" ? modelId.trim() : "";
    if (id.length > 200) throw new UserError("That model name is too long.");
    this.setMeta("ai_default_model", id || null);
  }

  /**
   * With no default model yet, sets it to the balanced pick (else best, else budget) of the first provider
   * that has a working key (order: Claude, OpenAI, Google Gemini, OpenRouter). Never overrides an existing
   * default. Quietly does nothing when offline.
   */
  ensureDefaultModel(): Promise<void> {
    if (this.fake || this.defaultModel()) return Promise.resolve();
    if (this.ensuring) {
      // A key was saved while a run is going: run once more afterwards instead of dropping the request.
      this.ensureAgain = true;
      return this.ensuring;
    }
    this.ensuring = (async () => {
      await null; // let `this.ensuring` be assigned before the `finally` below can clear it
      try {
        do {
          this.ensureAgain = false;
          await this.ensureOnce();
        } while (this.ensureAgain && !this.defaultModel());
      } finally {
        this.ensuring = null;
      }
    })();
    return this.ensuring;
  }

  private async ensureOnce() {
    for (const p of PROVIDER_IDS) {
      if (this.defaultModel()) return;
      if (!this.providerStatus(p).hasKey) continue;
      try {
        const picks = pickFor(p, await this.listModels({ provider: p }));
        const pick = (["balanced", "best", "budget"] as const).map((t) => picks.find((x) => x.tag === t)).find(Boolean);
        if (!pick) continue;
        if (this.defaultModel()) return; // someone set one while we were waiting: never override
        this.setDefaultModel(pick.id);
        this.setMeta("ai_default_auto", "1");
        return;
      } catch {
        // This provider's list failed (offline, bad key): try the next one; we retry next start.
      }
    }
  }

  /** The suggested models of every provider that has a working key. */
  async modelChoices(opts: { refresh?: boolean } = {}): Promise<ProviderModelChoices[]> {
    if (this.fake) {
      return [{ provider: "openrouter", providerName: "Test AI", picks: [{ id: "fake/echo", name: FAKE_MODELS[0].name, tag: "balanced", promptPrice: 0, completionPrice: 0 }] }];
    }
    const out: ProviderModelChoices[] = [];
    for (const p of PROVIDER_IDS) {
      if (!this.providerStatus(p).hasKey) continue;
      try {
        const picks = pickFor(p, await this.listModels({ provider: p, refresh: opts.refresh }));
        if (picks.length) out.push({ provider: p, providerName: PROVIDER_NAME[p], picks });
      } catch {
        // A provider whose list can't be read right now (bad key, offline) is left out.
      }
    }
    return out;
  }

  /** All picks, flattened (older screens). Optionally only one provider's. */
  async recommendedModels(opts: { provider?: AiProvider } = {}): Promise<RecommendedModel[]> {
    const choices = await this.modelChoices();
    return choices.filter((c) => !opts.provider || c.provider === opts.provider).flatMap((c) => c.picks);
  }

  /** The model id an agent will use: its own choice, else the global default. Throws when there is none. */
  resolveModelId(agentModel: string | null): string {
    const id = this.fake ? "fake/echo" : agentModel || this.defaultModel();
    if (!id) throw new UserError("Choose an AI model in Settings first.");
    return id;
  }

  /** Throws a plain sentence unless at least one provider key is usable. The model's own key is checked in getModel. */
  assertReady() {
    if (this.fake) return;
    const st = this.status();
    if (st.hasKey) return;
    throw st.keyUnreadable ? unreadableKey() : new UserError("Add your AI key in Settings.");
  }

  /** A model for the AI SDK, routed by id prefix. The key goes nowhere except the request to that provider. */
  getModel(modelId: string): LanguageModel {
    if (this.opts.modelFactory) return this.opts.modelFactory(modelId);
    if (this.fake) return createFakeModel();
    const provider = providerOf(modelId);
    const key = this.keyFor(provider);
    const id = apiId(modelId);
    const fetchFn = this.opts.fetch as never;
    switch (provider) {
      case "anthropic":
        return createAnthropic({ apiKey: key, fetch: fetchFn }).languageModel(id);
      case "openai":
        return createOpenAI({ apiKey: key, fetch: fetchFn }).languageModel(id);
      case "google":
        return createGoogleGenerativeAI({ apiKey: key, fetch: fetchFn }).languageModel(id);
      default:
        return createOpenRouter({ apiKey: key, fetch: this.opts.fetch }).chat(id);
    }
  }

  // ── Model lists (internal; the screens use modelChoices) ────────────────

  /** Text models of a provider, live, cached for an hour (and kept for offline use). Needs that provider's key. */
  async listModels(opts: { refresh?: boolean; provider?: AiProvider } = {}): Promise<AiModel[]> {
    if (this.fake) return FAKE_MODELS;
    const provider = this.checkProvider(opts.provider ?? "openrouter");
    const cached = this.modelsCache[provider];
    if (cached && Date.now() - cached.at < MODELS_TTL_MS && !opts.refresh) return cached.models;
    // OpenRouter's catalog is public; the others need their key.
    const key = provider === "openrouter" ? null : this.keyFor(provider);
    try {
      const models = await this.fetchModels(provider, key);
      this.modelsCache[provider] = { at: Date.now(), models };
      this.setMeta(CACHE_META[provider], JSON.stringify(models));
      return models;
    } catch (err) {
      if (err instanceof UserError && /wasn't accepted/.test(err.message)) throw err;
      const row = this.meta(CACHE_META[provider]);
      if (row) return JSON.parse(row) as AiModel[];
      if (err instanceof UserError) throw err;
      console.error("[ai] model list failed", err instanceof Error ? err.message : err);
      throw offline();
    }
  }

  private async getJson(provider: AiProvider, url: string, headers?: Record<string, string>): Promise<any> {
    const res = await this.http()(url, headers ? { headers } : undefined);
    if (headers && [400, 401, 403].includes(res.status)) throw badKey(provider);
    if (!res.ok) throw new Error(`models ${res.status}`);
    return res.json();
  }

  private async fetchModels(provider: AiProvider, key: string | null): Promise<AiModel[]> {
    switch (provider) {
      case "openrouter":
        return parseModels(await this.getJson(provider, OPENROUTER_MODELS));
      case "anthropic": {
        const headers = { "x-api-key": key!, "anthropic-version": "2023-06-01" };
        const data: unknown[] = [];
        let after = "";
        for (let page = 0; page < 5; page++) {
          const json = await this.getJson(provider, `${ANTHROPIC_BASE}/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ""}`, headers);
          data.push(...(json.data ?? []));
          if (!json.has_more || !json.last_id) break;
          after = json.last_id;
        }
        return parseAnthropicModels({ data });
      }
      case "openai":
        return parseOpenAiModels(await this.getJson(provider, `${OPENAI_BASE}/models`, { Authorization: `Bearer ${key}` }));
      default: {
        const raw: unknown[] = [];
        let token = "";
        for (let page = 0; page < 5; page++) {
          const url = `${GOOGLE_BASE}/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`;
          const json = await this.getJson(provider, url, { "x-goog-api-key": key! });
          raw.push(...(json.models ?? []));
          token = json.nextPageToken ?? "";
          if (!token) break;
        }
        return parseGoogleModels({ models: raw });
      }
    }
  }
}

function pickFor(provider: AiProvider, models: AiModel[]): RecommendedModel[] {
  switch (provider) {
    case "anthropic":
      return pickRecommendedAnthropic(models);
    case "openai":
      return pickRecommendedOpenAi(models);
    case "google":
      return pickRecommendedGoogle(models);
    default:
      return pickRecommended(models);
  }
}

/** Keeps text-in/text-out models, with prices per million tokens. */
export function parseModels(json: unknown): AiModel[] {
  const data = (json as { data?: unknown[] } | null)?.data;
  if (!Array.isArray(data)) return [];
  const price = (v: unknown) => {
    const n = typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000 * 1000) / 1000 : null;
  };
  const models: AiModel[] = [];
  for (const m of data as Record<string, any>[]) {
    if (typeof m?.id !== "string") continue;
    if (!m.architecture?.input_modalities?.includes("text") || !m.architecture?.output_modalities?.includes("text")) continue;
    // Models that also make images are still text models; image-only ones were dropped above.
    models.push({
      id: m.id,
      name: typeof m.name === "string" ? m.name : m.id,
      contextLength: typeof m.context_length === "number" ? m.context_length : null,
      promptPrice: price(m.pricing?.prompt),
      completionPrice: price(m.pricing?.completion),
      created: typeof m.created === "number" ? m.created : undefined,
      supportsStructuredOutput:
        Array.isArray(m.supported_parameters) &&
        (m.supported_parameters.includes("structured_outputs") || m.supported_parameters.includes("response_format")),
    });
  }
  return models.sort((a, b) => a.name.localeCompare(b.name));
}

const PROVIDERS = ["anthropic", "openai", "google"] as const;
const UNSTABLE = /preview|beta|free|experimental|:/i;
const cost = (m: AiModel) => (m.promptPrice ?? Infinity) + (m.completionPrice ?? Infinity);
const newest = (list: AiModel[]) => [...list].sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id))[0];
const cheapest = (list: AiModel[]) => [...list].sort((a, b) => cost(a) - cost(b) || a.id.localeCompare(b.id))[0];

/**
 * Picks a few models by rule, with no hard-coded ids. Only text models that support structured output,
 * from anthropic, openai or google, and not preview / beta / free / experimental / ":" variants.
 *  - best: newest anthropic claude sonnet; else newest openai gpt (not mini/nano); else newest google gemini pro.
 *  - balanced: newest openai gpt (not mini/nano) cheaper than best; else newest google gemini pro cheaper than best;
 *    else newest anthropic sonnet; never the same model as best.
 *  - budget: the cheapest of the newest mini (openai gpt), flash (google gemini) and haiku (anthropic claude).
 * Slots that find nothing are left out.
 */
export function pickRecommended(models: AiModel[]): RecommendedModel[] {
  const ok = models.filter(
    (m) => m.supportsStructuredOutput && PROVIDERS.some((p) => m.id.startsWith(`${p}/`)) && !UNSTABLE.test(m.id) && !UNSTABLE.test(m.name),
  );
  const pool = (provider: string, include: RegExp, exclude?: RegExp) =>
    ok.filter((m) => m.id.startsWith(`${provider}/`) && include.test(m.id) && !(exclude && exclude.test(m.id)));
  const sonnet = newest(pool("anthropic", /claude-.*sonnet|claude-sonnet/));
  const gpt = newest(pool("openai", /^openai\/gpt-/, /mini|nano|audio|image|realtime|search|oss|codex/));
  const gemini = newest(pool("google", /^google\/gemini-.*pro/));

  const best = sonnet ?? gpt ?? gemini;
  const cheaperThanBest = (m: AiModel | undefined) => (m && best && m.id !== best.id && cost(m) < cost(best) ? m : undefined);
  const balanced =
    cheaperThanBest(gpt) ?? cheaperThanBest(gemini) ?? [sonnet, gpt, gemini].find((m) => m && m.id !== best?.id);
  const small = [
    newest(pool("openai", /^openai\/gpt-.*mini/)),
    newest(pool("google", /^google\/gemini-.*flash/)),
    newest(pool("anthropic", /claude-.*haiku/)),
  ].filter((m): m is AiModel => Boolean(m) && m !== best && m !== balanced);
  const budget = small.length ? cheapest(small) : undefined;

  const out: RecommendedModel[] = [];
  for (const [tag, m] of [["best", best], ["balanced", balanced], ["budget", budget]] as const) {
    if (m) out.push({ id: m.id, name: m.name, tag, promptPrice: m.promptPrice, completionPrice: m.completionPrice });
  }
  return out;
}

/**
 * Gemini API model list: text models that can generateContent. Skips embeddings, speech, image, live/audio,
 * robotics/computer-use, previews and experiments (they are only used when nothing stable is left).
 */
export function parseGoogleModels(json: unknown): AiModel[] {
  const list = (json as { models?: Record<string, any>[] } | null)?.models;
  if (!Array.isArray(list)) return [];
  const base = list.filter(
    (m) =>
      typeof m?.name === "string" &&
      /^models\/gemini-/.test(m.name) &&
      Array.isArray(m.supportedGenerationMethods) &&
      m.supportedGenerationMethods.includes("generateContent") &&
      !/embed|tts|image|live|audio|native|robotics|computer|vision|aqa|learnlm/i.test(m.name),
  );
  const stable = base.filter((m) => !/preview|exp|thinking|-latest|-\d{3}$/i.test(m.name));
  return (stable.length ? stable : base)
    .map<AiModel>((m) => ({
      id: GOOGLE_PREFIX + String(m.name).replace(/^models\//, ""),
      name: typeof m.displayName === "string" ? m.displayName : String(m.name).replace(/^models\//, ""),
      contextLength: typeof m.inputTokenLimit === "number" ? m.inputTokenLimit : null,
      promptPrice: null,
      completionPrice: null,
      supportsStructuredOutput: true,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const geminiVersion = (id: string) => Number(/gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? 0);
const newestGemini = (list: AiModel[]) =>
  [...list].sort((a, b) => geminiVersion(b.id) - geminiVersion(a.id) || a.id.length - b.id.length || a.id.localeCompare(b.id))[0];

/**
 * Google picks, no hard-coded ids; "newest" is the highest version number in the id.
 *  - best: newest gemini-*-pro; balanced: newest gemini-*-flash (not lite); budget: newest gemini-*-flash-lite.
 * Slots that find nothing are left out.
 */
export function pickRecommendedGoogle(models: AiModel[]): RecommendedModel[] {
  const ids = models.filter((m) => m.id.startsWith(GOOGLE_PREFIX));
  const named = (re: RegExp) => ids.filter((m) => re.test(m.id.slice(GOOGLE_PREFIX.length)));
  const picks: [RecommendedModel["tag"], AiModel | undefined][] = [
    ["best", newestGemini(named(/^gemini-[\d.]+-pro(?!\w)/))],
    ["balanced", newestGemini(named(/^gemini-[\d.]+-flash(?!-lite)(?!\w)/))],
    ["budget", newestGemini(named(/^gemini-[\d.]+-flash-lite(?!\w)/))],
  ];
  return picks.flatMap(([tag, m]) =>
    m ? [{ id: m.id, name: m.name, tag, promptPrice: m.promptPrice, completionPrice: m.completionPrice }] : [],
  );
}

/** Claude models from GET /v1/models: { data: [{ id, display_name, created_at }] }. */
export function parseAnthropicModels(json: unknown): AiModel[] {
  const data = (json as { data?: Record<string, any>[] } | null)?.data;
  if (!Array.isArray(data)) return [];
  return data
    .filter((m) => typeof m?.id === "string" && /^claude-/.test(m.id))
    .map<AiModel>((m) => ({
      id: PREFIX.anthropic + m.id,
      name: typeof m.display_name === "string" ? m.display_name : m.id,
      contextLength: null,
      promptPrice: null,
      completionPrice: null,
      supportsStructuredOutput: true,
      created: Number.isFinite(Date.parse(m.created_at)) ? Math.floor(Date.parse(m.created_at) / 1000) : undefined,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** OpenAI models from GET /v1/models: { data: [{ id, created }] }; only chat-style gpt models. */
export function parseOpenAiModels(json: unknown): AiModel[] {
  const data = (json as { data?: Record<string, any>[] } | null)?.data;
  if (!Array.isArray(data)) return [];
  return data
    .filter((m) => typeof m?.id === "string" && /^gpt-\d/.test(m.id))
    .map<AiModel>((m) => ({
      id: PREFIX.openai + m.id,
      name: m.id,
      contextLength: null,
      promptPrice: null,
      completionPrice: null,
      supportsStructuredOutput: true,
      created: typeof m.created === "number" ? m.created : undefined,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const newestBy = (list: AiModel[]) => [...list].sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.length - b.id.length || a.id.localeCompare(b.id))[0];
const asPicks = (picks: [RecommendedModel["tag"], AiModel | undefined][]): RecommendedModel[] =>
  picks.flatMap(([tag, m]) => (m ? [{ id: m.id, name: m.name, tag, promptPrice: m.promptPrice, completionPrice: m.completionPrice }] : []));

/** Claude: best = newest opus, balanced = newest sonnet, budget = newest haiku (by creation date). */
export function pickRecommendedAnthropic(models: AiModel[]): RecommendedModel[] {
  const family = (re: RegExp) => newestBy(models.filter((m) => m.id.startsWith(PREFIX.anthropic) && re.test(m.id)));
  return asPicks([["best", family(/opus/)], ["balanced", family(/sonnet/)], ["budget", family(/haiku/)]]);
}

/**
 * OpenAI: best = newest gpt-N, balanced = newest gpt-N-mini, budget = newest gpt-N-nano.
 * Skips audio/realtime/image/search/transcribe/tts/codex/preview variants and dated snapshots (unless nothing else).
 * With no nano model there is no budget pick (it would only repeat balanced).
 */
export function pickRecommendedOpenAi(models: AiModel[]): RecommendedModel[] {
  const odd = /audio|realtime|image|search|transcribe|tts|codex|preview|chat-latest|instruct|oss|deep-research/;
  const base = models.filter((m) => m.id.startsWith(PREFIX.openai) && !odd.test(m.id));
  const undated = base.filter((m) => !/-\d{4}-\d{2}-\d{2}$|-\d{4}$/.test(m.id));
  const pool = (re: RegExp) => {
    const strict = undated.filter((m) => re.test(m.id));
    return newestBy(strict.length ? strict : base.filter((m) => re.test(m.id)));
  };
  return asPicks([
    ["best", pool(/^openai:gpt-\d+(\.\d+)?(o)?$/)], // no -pro: very expensive and not for plain chat
    ["balanced", pool(/^openai:gpt-\d+(\.\d+)?(o)?-mini$/)],
    ["budget", pool(/^openai:gpt-\d+(\.\d+)?(o)?-nano$/)],
  ]);
}

const offline = () => new UserError("Can't reach the AI service. Check your internet connection and try again.");
const unreadableKey = () => new UserError("Your saved AI key can't be read on this PC. Add it again.");
const noKey = (p: AiProvider) =>
  new UserError(p === "openrouter" ? "Add your AI key in Settings." : `Add your ${PROVIDER_NAME[p]} key in Settings.`);
const badKey = (p: AiProvider = "openrouter") =>
  new UserError(p === "openrouter" ? "Your AI key wasn't accepted. Check it in Settings." : `Your ${PROVIDER_NAME[p]} key wasn't accepted. Check it in Settings.`);

/** Like toUserError, for calls that need structured output (drafting agents, feedback suggestions). */
export function toStructuredError(
  err: unknown,
  provider: AiProvider = "openrouter",
  unreadable = "This model can't draft agents. Choose another default model.",
): UserError {
  if (err instanceof UserError) return err;
  let text = "";
  for (let e: any = err, depth = 0; e && depth < 5; e = e.lastError ?? e.cause, depth++) {
    text += ` ${e.name ?? ""} ${e.message ?? ""} ${e.responseBody ?? ""}`;
  }
  if (/NoObjectGenerated|No (object|output) generated|response_format|json_schema|structured|could not parse|JSON/i.test(text)) {
    return new UserError(unreadable);
  }
  return toUserError(err, provider);
}

/** Turns anything the AI SDK or network throws into one plain sentence for the owner. */
export function toUserError(err: unknown, provider: AiProvider = "openrouter"): UserError {
  if (err instanceof UserError) return err;
  // Walk RetryError.lastError / cause chains to find the HTTP status.
  let status: number | undefined;
  let message = "";
  for (let e: any = err, depth = 0; e && depth < 5; e = e.lastError ?? e.cause, depth++) {
    if (typeof e.statusCode === "number") status = e.statusCode;
    if (typeof e.message === "string") message += ` ${e.message}`;
    if (typeof e.responseBody === "string") message += ` ${e.responseBody}`;
  }
  if (status === 401 || status === 403 || /API key not valid|API_KEY_INVALID|API key expired/i.test(message)) return badKey(provider);
  if (status === 402 || /credit balance/i.test(message)) {
    return new UserError(
      provider === "openrouter"
        ? "Your AI credit has run out. Add credit to your OpenRouter account (openrouter.ai) and try again."
        : `Your AI credit has run out. Add credit to your ${PROVIDER_NAME[provider]} account and try again.`,
    );
  }
  if (/context length|maximum context|too many tokens|prompt is too long|exceeds the maximum number of tokens|input token count/i.test(message)) {
    return new UserError("This chat is too long for the model. Start a new chat.");
  }
  if (status === 404 || (status === 400 && /model|endpoint|provider|not found|not supported/i.test(message))) {
    return new UserError("That AI model isn't available. Pick another one.");
  }
  if (status === 429) {
    if (provider === "openrouter") return new UserError("The AI service is busy. Try again in a moment.");
    return new UserError(
      provider === "google"
        ? "Your Google AI quota is used up. Try again later or check your plan."
        : `Your ${PROVIDER_NAME[provider]} quota is used up or the service is busy. Try again later.`,
    );
  }
  if (status === undefined && /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network|offline/i.test(message)) {
    return offline();
  }
  console.error("[ai] call failed, status", status ?? "none");
  return new UserError("The AI service had a problem. Please try again.");
}

export function statusOf(err: unknown): number | undefined {
  for (let e: any = err, depth = 0; e && depth < 5; e = e.lastError ?? e.cause, depth++) {
    if (e.statusCode) return e.statusCode;
  }
}

/** A bad or missing key, or no credit: the owner has to fix it, trying again doesn't help. */
export function needsOwner(err: unknown): boolean {
  let message = "";
  for (let e: any = err, depth = 0; e && depth < 5; e = e.lastError ?? e.cause, depth++) {
    if (e.statusCode === 401 || e.statusCode === 402) return true;
    message += ` ${e.message ?? ""} ${e.responseBody ?? ""}`;
  }
  return /API key not valid|API_KEY_INVALID|API key expired|credit balance|insufficient_quota/i.test(message);
}
