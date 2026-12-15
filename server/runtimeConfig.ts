import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";
import OpenAI from "openai";
import type { ReasoningEffort } from "./config.js";
import { DEFAULT_CLOUD_BASE_URL, fetchCloudBalance, formatTokenCount } from "./providers/cloudProvider.js";

export type ProviderName = "cloud" | "openai" | "codex" | "deepseek" | "sjtu" | "custom";

export type ConnectionSettings = {
  activeProvider: ProviderName;
  /**
   * 知交订阅 — the hosted gateway. Only an activation code is needed; the API
   * key and model live on the server side, so there is nothing else to
   * configure (and nothing secret stored on the user's machine).
   */
  cloud: {
    activationCode: string;
    baseUrl: string;
  };
  codex: {
    bin: string;
    model: string;
    reasoningEffort: ReasoningEffort;
  };
  deepseek: {
    apiKey: string;
    model: string;
    baseUrl: string;
    thinkingMode: "enabled" | "disabled";
  };
  sjtu: {
    apiKey: string;
    model: string;
    baseUrl: string;
  };
  openai: {
    apiKey: string;
    model: string;
    baseUrl: string;
    reasoningEffort: ReasoningEffort;
  };
  custom: {
    label: string;
    apiKey: string;
    model: string;
    baseUrl: string;
  };
  notes: {
    enabled: boolean;
    vaultPath: string;
    subdir: string;
    includeTimestamp: boolean;
  };
  preferences: {
    /**
     * "selection" — left-click drag-select auto-translates (default, original UX).
     * "menu"      — selection alone does nothing; user must right-click → 翻译.
     *               Useful when the user mainly relies on right-click for the
     *               Obsidian notes flow and doesn't want every drag to fire an
     *               API call.
     */
    translationTrigger: "selection" | "menu";
    autoGuide?: boolean;
  };
  annotations: {
    /**
     * Author name stamped onto highlight / comment annotations written into
     * the PDF (the /T field) and shown on the in-app comment card. Defaults
     * to the OS account name; the user can override it in Settings.
     */
    author: string;
  };
};

type PartialConnectionSettings = Partial<ConnectionSettings> & {
  cloud?: Partial<ConnectionSettings["cloud"]>;
  codex?: Partial<ConnectionSettings["codex"]>;
  deepseek?: Partial<ConnectionSettings["deepseek"]>;
  sjtu?: Partial<ConnectionSettings["sjtu"]>;
  openai?: Partial<ConnectionSettings["openai"]>;
  custom?: Partial<ConnectionSettings["custom"]>;
  notes?: Partial<ConnectionSettings["notes"]>;
  preferences?: Partial<ConnectionSettings["preferences"]>;
  annotations?: Partial<ConnectionSettings["annotations"]>;
};

export type ConnectionTestInput = {
  provider: ProviderName;
  cloud?: Partial<ConnectionSettings["cloud"]>;
  codex?: Partial<ConnectionSettings["codex"]>;
  deepseek?: Partial<ConnectionSettings["deepseek"]>;
  sjtu?: Partial<ConnectionSettings["sjtu"]>;
  openai?: Partial<ConnectionSettings["openai"]>;
  custom?: Partial<ConnectionSettings["custom"]>;
};

export type ConnectionTestResult = {
  ok: boolean;
  message: string;
};

type CodexRunner = (binary: string, args: string[], options: { cwd: string; encoding: "utf8" }) => {
  status: number | null;
  stdout: string | Buffer | null | undefined;
  stderr: string | Buffer | null | undefined;
  error?: Error;
};

const DEFAULT_CONNECTION_FILE = process.env.ZHIJIAO_USER_DATA
  ? join(process.env.ZHIJIAO_USER_DATA, "providers.json")
  : join(process.cwd(), "config", "providers.local.json");

export function buildDefaultConnectionSettings(env: NodeJS.ProcessEnv): ConnectionSettings {
  const activeProvider = normalizeProvider(env.AI_PROVIDER || (env.OPENAI_API_KEY ? "openai" : "cloud"));
  return {
    activeProvider,
    cloud: {
      activationCode: env.ZHIJIAO_CLOUD_CODE?.trim() || "",
      baseUrl: env.ZHIJIAO_CLOUD_BASE_URL?.trim() || DEFAULT_CLOUD_BASE_URL,
    },
    codex: {
      bin: env.CODEX_BIN?.trim() || "codex",
      model: env.CODEX_MODEL?.trim() || "gpt-5.4-mini",
      reasoningEffort: normalizeReasoningEffort(env.CODEX_REASONING_EFFORT),
    },
    deepseek: {
      apiKey: env.DEEPSEEK_API_KEY?.trim() || "",
      model: env.DEEPSEEK_MODEL?.trim() || "deepseek-v4-flash",
      baseUrl: env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com",
      thinkingMode: env.DEEPSEEK_THINKING_MODE === "enabled" ? "enabled" : "disabled",
    },
    sjtu: {
      apiKey: env.SJTU_API_KEY?.trim() || "",
      model: env.SJTU_MODEL?.trim() || "deepseek-chat",
      baseUrl: env.SJTU_BASE_URL?.trim() || "https://models.sjtu.edu.cn/api/v1",
    },
    openai: {
      apiKey: env.OPENAI_API_KEY?.trim() || "",
      model: env.OPENAI_MODEL?.trim() || "gpt-5.4-mini",
      baseUrl: env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1",
      reasoningEffort: normalizeOpenAIReasoningEffort(env.OPENAI_REASONING_EFFORT),
    },
    custom: {
      label: env.CUSTOM_PROVIDER_LABEL?.trim() || "Custom API",
      apiKey: env.CUSTOM_API_KEY?.trim() || "",
      model: env.CUSTOM_MODEL?.trim() || "custom-model",
      baseUrl: env.CUSTOM_BASE_URL?.trim() || "https://api.openai.com/v1",
    },
    notes: {
      enabled: env.OBSIDIAN_NOTES_ENABLED === "true",
      vaultPath: env.OBSIDIAN_VAULT_PATH?.trim() || "",
      subdir: env.OBSIDIAN_NOTES_SUBDIR?.trim() || "知交摘录",
      includeTimestamp: env.OBSIDIAN_INCLUDE_TIMESTAMP === "false" ? false : true,
    },
    preferences: {
      autoGuide: false,
      translationTrigger: env.ZHIJIAO_TRANSLATION_TRIGGER === "menu" ? "menu" : "selection",
    },
    annotations: {
      author: env.ZHIJIAO_ANNOTATION_AUTHOR?.trim() || osAccountName(),
    },
  };
}

// Best-effort OS account name, used as the default annotation author.
function osAccountName(): string {
  try {
    return userInfo().username?.trim() || "";
  } catch {
    return "";
  }
}

export function mergeConnectionSettings(
  defaults: ConnectionSettings,
  overrides: PartialConnectionSettings | null | undefined,
): ConnectionSettings {
  return {
    activeProvider: normalizeProvider(overrides?.activeProvider || defaults.activeProvider),
    cloud: {
      activationCode: overrides?.cloud?.activationCode?.trim() ?? defaults.cloud.activationCode,
      baseUrl: overrides?.cloud?.baseUrl?.trim() || defaults.cloud.baseUrl,
    },
    codex: {
      bin: overrides?.codex?.bin?.trim() || defaults.codex.bin,
      model: overrides?.codex?.model?.trim() || defaults.codex.model,
      reasoningEffort: normalizeReasoningEffort(overrides?.codex?.reasoningEffort || defaults.codex.reasoningEffort),
    },
    deepseek: {
      apiKey: overrides?.deepseek?.apiKey?.trim() || defaults.deepseek.apiKey,
      model: overrides?.deepseek?.model?.trim() || defaults.deepseek.model,
      baseUrl: overrides?.deepseek?.baseUrl?.trim() || defaults.deepseek.baseUrl,
      thinkingMode:
        overrides?.deepseek?.thinkingMode === "enabled" || overrides?.deepseek?.thinkingMode === "disabled"
          ? overrides.deepseek.thinkingMode
          : defaults.deepseek.thinkingMode,
    },
    sjtu: {
      apiKey: overrides?.sjtu?.apiKey?.trim() || defaults.sjtu.apiKey,
      model: overrides?.sjtu?.model?.trim() || defaults.sjtu.model,
      baseUrl: overrides?.sjtu?.baseUrl?.trim() || defaults.sjtu.baseUrl,
    },
    openai: {
      apiKey: overrides?.openai?.apiKey?.trim() || defaults.openai.apiKey,
      model: overrides?.openai?.model?.trim() || defaults.openai.model,
      baseUrl: overrides?.openai?.baseUrl?.trim() || defaults.openai.baseUrl,
      reasoningEffort: normalizeOpenAIReasoningEffort(
        overrides?.openai?.reasoningEffort || defaults.openai.reasoningEffort,
      ),
    },
    custom: {
      label: overrides?.custom?.label?.trim() || defaults.custom.label,
      apiKey: overrides?.custom?.apiKey?.trim() || defaults.custom.apiKey,
      model: overrides?.custom?.model?.trim() || defaults.custom.model,
      baseUrl: overrides?.custom?.baseUrl?.trim() || defaults.custom.baseUrl,
    },
    notes: {
      enabled:
        typeof overrides?.notes?.enabled === "boolean"
          ? overrides.notes.enabled
          : defaults.notes.enabled,
      vaultPath: overrides?.notes?.vaultPath?.trim() ?? defaults.notes.vaultPath,
      subdir: overrides?.notes?.subdir?.trim() || defaults.notes.subdir,
      includeTimestamp:
        typeof overrides?.notes?.includeTimestamp === "boolean"
          ? overrides.notes.includeTimestamp
          : defaults.notes.includeTimestamp,
    },
    preferences: {
      autoGuide: overrides?.preferences?.autoGuide === true,
      translationTrigger:
        overrides?.preferences?.translationTrigger === "menu" ||
        overrides?.preferences?.translationTrigger === "selection"
          ? overrides.preferences.translationTrigger
          : defaults.preferences.translationTrigger,
    },
    annotations: {
      author:
        typeof overrides?.annotations?.author === "string"
          ? overrides.annotations.author.trim()
          : defaults.annotations.author,
    },
  };
}

export async function loadConnectionSettings(
  env: NodeJS.ProcessEnv,
  filePath = DEFAULT_CONNECTION_FILE,
): Promise<{ settings: ConnectionSettings; fileExists: boolean }> {
  const defaults = buildDefaultConnectionSettings(env);
  if (!existsSync(filePath)) {
    return { settings: defaults, fileExists: false };
  }

  const content = await readFile(filePath, "utf8");
  const parsed = JSON.parse(content) as PartialConnectionSettings;
  return {
    settings: mergeConnectionSettings(defaults, parsed),
    fileExists: true,
  };
}

export async function saveConnectionSettings(settings: ConnectionSettings, filePath = DEFAULT_CONNECTION_FILE) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

export async function testConnectionSettings(input: ConnectionTestInput): Promise<ConnectionTestResult> {
  if (input.provider === "cloud") {
    const activationCode = input.cloud?.activationCode?.trim() || "";
    if (!activationCode) {
      return { ok: false, message: "请填写订阅码。" };
    }
    try {
      const balance = await fetchCloudBalance(activationCode, input.cloud?.baseUrl);
      const owner = balance.label ? `${balance.label} · ` : "";
      return {
        ok: true,
        message: `连接成功：${owner}本月剩余 ${formatTokenCount(balance.remainingTokens)} tokens（共 ${formatTokenCount(balance.quotaTokens)}）`,
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "无法连接知交订阅。" };
    }
  }

  if (input.provider === "codex") {
    const binary = input.codex?.bin?.trim() || "codex";
    return testCodexBinary(binary);
  }

  const config = getRemoteConfig(input);
  if (!config.apiKey) {
    return { ok: false, message: "API key is required." };
  }
  if (!config.model) {
    return { ok: false, message: "Model name is required." };
  }
  if (!config.baseUrl) {
    return { ok: false, message: "Base URL is required." };
  }

  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
  });

  // Reasoning models (gpt-5*, o-series) and DeepSeek's reasoner reject
  // temperature; everyone else needs it. Keep this check identical to the
  // runtime call shape so the smoke test surfaces the same failures.
  const skipTemperature =
    config.model === "deepseek-reasoner" ||
    (input.provider === "openai" && openAIModelSupportsReasoning(config.model));

  await client.chat.completions.create({
    model: config.model,
    stream: false,
    temperature: skipTemperature ? undefined : 0,
    messages: [{ role: "user", content: "Reply with OK." }],
    max_tokens: 8,
  });

  return { ok: true, message: "Connection succeeded." };
}

export function getConnectionSettingsFilePath() {
  return DEFAULT_CONNECTION_FILE;
}

export function testCodexBinary(binary: string, runner: CodexRunner = spawnSync as unknown as CodexRunner): ConnectionTestResult {
  const result = runner(binary, ["--version"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  const stdout = normalizeProcessOutput(result.stdout);
  const stderr = normalizeProcessOutput(result.stderr);
  const errorMessage = result.error?.message?.trim() || "";

  if (result.status === 0) {
    return { ok: true, message: stdout || "Codex CLI is available." };
  }

  return {
    ok: false,
    message: stderr || errorMessage || `Failed to execute ${binary}.`,
  };
}

export function buildConnectionLabel(settings: ConnectionSettings) {
  if (settings.activeProvider === "cloud") {
    return "知交订阅 · deepseek-v4-flash";
  }
  if (settings.activeProvider === "codex") {
    return `Local Codex · ${settings.codex.model} · ${settings.codex.reasoningEffort}`;
  }
  if (settings.activeProvider === "deepseek") {
    return `DeepSeek · ${settings.deepseek.model}`;
  }
  if (settings.activeProvider === "sjtu") {
    return `SJTU API · ${settings.sjtu.model}`;
  }
  if (settings.activeProvider === "custom") {
    return `${settings.custom.label} · ${settings.custom.model}`;
  }
  if (openAIModelSupportsReasoning(settings.openai.model)) {
    return `OpenAI · ${settings.openai.model} · ${settings.openai.reasoningEffort}`;
  }
  return `OpenAI · ${settings.openai.model}`;
}

function normalizeProvider(provider: string | undefined | null): ProviderName {
  if (
    provider === "cloud" ||
    provider === "codex" ||
    provider === "deepseek" ||
    provider === "sjtu" ||
    provider === "custom"
  ) {
    return provider;
  }
  return "openai";
}

function normalizeReasoningEffort(raw: string | undefined | null): ReasoningEffort {
  if (raw === "medium" || raw === "high") {
    return raw;
  }
  return "low";
}

// OpenAI's Responses API defaults reasoning models to medium effort. We mirror
// that as the fallback so an existing config without an explicit value behaves
// the same as the platform default.
function normalizeOpenAIReasoningEffort(raw: string | undefined | null): ReasoningEffort {
  if (raw === "low" || raw === "high") {
    return raw;
  }
  return "medium";
}

// gpt-5* and the o-series reject `temperature` and accept `reasoning.effort`.
// Older chat models (gpt-4o etc.) need temperature and don't understand
// reasoning. We pivot on the model name to stay compatible with both.
export function openAIModelSupportsReasoning(model: string): boolean {
  const lower = model.toLowerCase();
  return (
    lower.startsWith("gpt-5") ||
    lower.startsWith("o1") ||
    lower.startsWith("o3") ||
    lower.startsWith("o4")
  );
}

function normalizeProcessOutput(output: string | Buffer | null | undefined) {
  if (typeof output === "string") {
    return output.trim();
  }
  if (Buffer.isBuffer(output)) {
    return output.toString("utf8").trim();
  }
  return "";
}

function getRemoteConfig(input: ConnectionTestInput) {
  if (input.provider === "deepseek") {
    return {
      apiKey: input.deepseek?.apiKey?.trim() || "",
      model: input.deepseek?.model?.trim() || "",
      baseUrl: input.deepseek?.baseUrl?.trim() || "",
    };
  }
  if (input.provider === "sjtu") {
    return {
      apiKey: input.sjtu?.apiKey?.trim() || "",
      model: input.sjtu?.model?.trim() || "",
      baseUrl: input.sjtu?.baseUrl?.trim() || "",
    };
  }
  if (input.provider === "custom") {
    return {
      apiKey: input.custom?.apiKey?.trim() || "",
      model: input.custom?.model?.trim() || "",
      baseUrl: input.custom?.baseUrl?.trim() || "",
    };
  }
  return {
    apiKey: input.openai?.apiKey?.trim() || "",
    model: input.openai?.model?.trim() || "",
    baseUrl: input.openai?.baseUrl?.trim() || "",
  };
}
