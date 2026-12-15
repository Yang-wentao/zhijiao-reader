import "dotenv/config";
import cors from "cors";
import express from "express";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type ReasoningEffort } from "./config.js";
import { CloudProvider, DEFAULT_CLOUD_MODEL } from "./providers/cloudProvider.js";
import { CodexProvider } from "./providers/codexProvider.js";
import { CustomProvider } from "./providers/customProvider.js";
import { DeepSeekProvider } from "./providers/deepseekProvider.js";
import { OpenAIProvider } from "./providers/openaiProvider.js";
import { SjtuProvider } from "./providers/sjtuProvider.js";
import type { AIProvider } from "./providers/types.js";
import { createAIRouter } from "./routes/ai.js";
import { createAnnotationsRouter } from "./routes/annotations.js";
import { createNotesRouter } from "./routes/notes.js";
import {
  buildConnectionLabel,
  buildDefaultConnectionSettings,
  loadConnectionSettings,
  saveConnectionSettings as persistConnectionSettings,
  testConnectionSettings,
  type ConnectionSettings,
  type ProviderName,
} from "./runtimeConfig.js";

type ProviderRuntime = {
  provider: AIProvider;
  isReady: boolean;
  model: string;
  modelOptions: string[];
  canSwitchModels: boolean;
  reasoningEffort: ReasoningEffort | null;
  reasoningEffortOptions: ReasoningEffort[];
  canSwitchReasoningEffort: boolean;
  setModel?: (model: string) => void;
  setReasoningEffort?: (reasoningEffort: ReasoningEffort) => void;
};

type RuntimeState = {
  settings: ConnectionSettings;
  setupRequired: boolean;
  runtimes: Record<ProviderName, ProviderRuntime>;
  activeProviderName: ProviderName;
};

type StartServerOptions = {
  port?: number;
  staticDir?: string | null;
};

export type StartedServer = {
  app: express.Express;
  server: Server;
  port: number;
  close: () => Promise<void>;
};

export async function startServer(options: StartServerOptions = {}): Promise<StartedServer> {
  const app = express();
  const state = await initializeRuntimeState();
  const port = options.port ?? Number(process.env.PORT ?? 8787);
  const allowedAppOrigins = createAllowedAppOrigins(port, process.env.ZHIJIAO_ALLOWED_ORIGINS);

  app.use(
    cors({
      origin(origin, callback) {
        callback(null, isAllowedAppOrigin(origin, allowedAppOrigins));
      },
    }),
  );
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use(
    "/api",
    createAIRouter({
      getProvider: () => getActiveRuntime(state).provider,
      getProviderName: () => state.activeProviderName,
      getProviderOptions: () => ["cloud", "sjtu", "deepseek", "custom", "openai", "codex"],
      getCanSwitchProviders: () => true,
      getIsReady: () => getActiveRuntime(state).isReady,
      getModel: () => getActiveRuntime(state).model,
      getModelOptions: () => getActiveRuntime(state).modelOptions,
      getCanSwitchModels: () => getActiveRuntime(state).canSwitchModels,
      getReasoningEffort: () => getActiveRuntime(state).reasoningEffort,
      getReasoningEffortOptions: () => getActiveRuntime(state).reasoningEffortOptions,
      getCanSwitchReasoningEffort: () => getActiveRuntime(state).canSwitchReasoningEffort,
      getSetupRequired: () => buildAppConfig(state).setupRequired,
      getConnectionLabel: () => buildConnectionLabel(state.settings),
      getConnectionSettings: () => state.settings,
      saveConnectionSettings: async (settings) => {
        const runtimes = createProviderRuntimeMap(settings);
        await persistConnectionSettings(settings);
        state.settings = settings;
        state.runtimes = runtimes;
        state.activeProviderName = settings.activeProvider;
        state.setupRequired = false;
      },
      testConnectionSettings,
      setProvider: (providerName) => {
        state.activeProviderName = providerName;
        state.settings.activeProvider = providerName;
      },
      setModel: (model) => {
        const runtime = getActiveRuntime(state);
        runtime.setModel?.(model);
        if (state.activeProviderName === "codex") {
          state.settings.codex.model = model;
        } else if (state.activeProviderName === "deepseek") {
          state.settings.deepseek.model = model;
        } else if (state.activeProviderName === "sjtu") {
          state.settings.sjtu.model = model;
        } else if (state.activeProviderName === "custom") {
          state.settings.custom.model = model;
        } else {
          state.settings.openai.model = model;
        }
      },
      setReasoningEffort: (reasoningEffort) => {
        getActiveRuntime(state).setReasoningEffort?.(reasoningEffort);
        if (state.activeProviderName === "codex") {
          state.settings.codex.reasoningEffort = reasoningEffort;
        } else if (state.activeProviderName === "openai") {
          state.settings.openai.reasoningEffort = reasoningEffort;
        }
      },
      getNotesReady: () => state.settings.notes.enabled && state.settings.notes.vaultPath.trim().length > 0,
      getTranslationTrigger: () => state.settings.preferences.translationTrigger,
      getAnnotationAuthor: () => state.settings.annotations.author,
    }),
  );

  app.use(
    "/api/notes",
    createNotesRouter({
      getNotesSettings: () => state.settings.notes,
      isRequestOriginAllowed: (origin) => isAllowedAppOrigin(origin, allowedAppOrigins),
    }),
  );

  app.use(
    "/api/annotations",
    createAnnotationsRouter({
      isRequestOriginAllowed: (origin) => isAllowedAppOrigin(origin, allowedAppOrigins),
    }),
  );

  if (options.staticDir) {
    const resolvedStaticDir = resolve(options.staticDir);
    if (existsSync(resolvedStaticDir)) {
      app.use(express.static(resolvedStaticDir));
      // SPA fallback — served for any non-/api GET that didn't match a static file.
      // Uses app.use() rather than app.get("*", ...) because Express 5 / path-to-regexp v8
      // no longer accepts a bare "*" as a route pattern.
      app.use((req, res, next) => {
        if (req.method !== "GET" || req.path.startsWith("/api")) {
          next();
          return;
        }
        res.sendFile(resolve(resolvedStaticDir, "index.html"));
      });
    }
  }

  const server = createServer(app);
  await new Promise<void>((resolvePromise) => {
    server.listen(port, "127.0.0.1", () => {
      resolvePromise();
    });
  });

  return {
    app,
    server,
    port,
    close: () =>
      new Promise<void>((resolvePromise, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolvePromise();
        });
      }),
  };
}

function createUnavailableProvider(message: string): AIProvider {
  return {
    async streamGuide() {
      throw new Error(message);
    },
    async streamTranslation() {
      throw new Error(message);
    },
    async streamAnswer() {
      throw new Error(message);
    },
  };
}

// Curated model lists stay short, but the user's saved model must always be
// selectable — otherwise Settings shows the wrong model and /api/model rejects
// switching back to it.
function withSavedModel(savedModel: string, curated: string[]): string[] {
  return !savedModel || curated.includes(savedModel) ? curated : [savedModel, ...curated];
}

function createProviderRuntimeMap(settings: ConnectionSettings): Record<ProviderName, ProviderRuntime> {
  const codexProvider = new CodexProvider({
    codexBin: settings.codex.bin,
    cwd: process.cwd(),
    model: settings.codex.model,
    reasoningEffort: settings.codex.reasoningEffort,
  });

  const cloudReady = settings.cloud.activationCode.trim().length > 0;
  const codexReady = testCodexBinary(settings.codex.bin);
  const openaiReady = settings.openai.apiKey.length > 0;
  const deepseekReady = settings.deepseek.apiKey.length > 0;
  const sjtuReady = settings.sjtu.apiKey.length > 0 && settings.sjtu.baseUrl.length > 0 && settings.sjtu.model.length > 0;
  const customReady =
    settings.custom.apiKey.length > 0 && settings.custom.baseUrl.length > 0 && settings.custom.model.length > 0;

  return {
    // 知交订阅：the gateway picks the model, so there is nothing to switch here.
    cloud: {
      provider: cloudReady
        ? new CloudProvider({
            activationCode: settings.cloud.activationCode,
            baseUrl: settings.cloud.baseUrl,
          })
        : createUnavailableProvider("还没有填写知交订阅订阅码，请在设置中填写。"),
      isReady: cloudReady,
      model: DEFAULT_CLOUD_MODEL,
      modelOptions: [DEFAULT_CLOUD_MODEL],
      canSwitchModels: false,
      reasoningEffort: null,
      reasoningEffortOptions: [],
      canSwitchReasoningEffort: false,
    },
    codex: {
      provider: codexReady
        ? codexProvider
        : createUnavailableProvider(`无法执行 ${settings.codex.bin}，请确认本地 Codex CLI 已安装。`),
      isReady: codexReady,
      model: settings.codex.model,
      modelOptions: ["gpt-5.4-mini", "gpt-5.4", "gpt-5.3-codex-spark"],
      canSwitchModels: true,
      reasoningEffort: settings.codex.reasoningEffort,
      reasoningEffortOptions: ["low", "medium", "high"],
      canSwitchReasoningEffort: true,
      setModel(nextModel: string) {
        codexProvider.setModel(nextModel);
        this.model = nextModel;
      },
      setReasoningEffort(nextEffort: ReasoningEffort) {
        codexProvider.setReasoningEffort(nextEffort);
        this.reasoningEffort = nextEffort;
      },
    },
    openai: (() => {
      const openaiProvider = openaiReady
        ? new OpenAIProvider({
            apiKey: settings.openai.apiKey,
            model: settings.openai.model,
            baseURL: settings.openai.baseUrl,
            reasoningEffort: settings.openai.reasoningEffort,
          })
        : null;
      // gpt-5.3-codex-spark is the curated "fast" option in place of
      // gpt-5.4-mini, which has been observed to be sluggish on chaoye.xyz.
      const modelOptions = withSavedModel(settings.openai.model, [
        "gpt-5.5",
        "gpt-5.4",
        "gpt-5.3-codex-spark",
      ]);
      return {
        provider: openaiProvider ?? createUnavailableProvider("还没有配置 OpenAI API key，请在设置中填写。"),
        isReady: openaiReady,
        model: settings.openai.model,
        modelOptions,
        canSwitchModels: true,
        reasoningEffort: settings.openai.reasoningEffort,
        reasoningEffortOptions: ["low", "medium", "high"] as ReasoningEffort[],
        canSwitchReasoningEffort: true,
        setModel(nextModel: string) {
          openaiProvider?.setModel(nextModel);
          this.model = nextModel;
        },
        setReasoningEffort(nextEffort: ReasoningEffort) {
          openaiProvider?.setReasoningEffort(nextEffort);
          this.reasoningEffort = nextEffort;
        },
      };
    })(),
    deepseek: {
      provider: deepseekReady
        ? new DeepSeekProvider({
            apiKey: settings.deepseek.apiKey,
            model: settings.deepseek.model,
            baseURL: settings.deepseek.baseUrl,
            thinkingMode: settings.deepseek.thinkingMode,
          })
        : createUnavailableProvider("还没有配置 DeepSeek API key，请在设置中填写。"),
      isReady: deepseekReady,
      model: settings.deepseek.model,
      // Same rule as OpenAI: keep the user's saved model selectable even when
      // it isn't in the curated list (e.g. a legacy "deepseek-chat" config) —
      // otherwise Settings misreports it and /api/model rejects re-selecting it.
      modelOptions: withSavedModel(settings.deepseek.model, ["deepseek-v4-flash", "deepseek-v4-pro"]),
      canSwitchModels: true,
      reasoningEffort: null,
      reasoningEffortOptions: [],
      canSwitchReasoningEffort: false,
    },
    sjtu: {
      provider: sjtuReady
        ? new SjtuProvider({
            apiKey: settings.sjtu.apiKey,
            model: settings.sjtu.model,
            baseURL: settings.sjtu.baseUrl,
          })
        : createUnavailableProvider("SJTU API 连接信息不完整，请在设置中填写。"),
      isReady: sjtuReady,
      model: settings.sjtu.model,
      // Keep in step with SJTU_MODEL_OPTIONS in src/lib/models.ts.
      modelOptions: withSavedModel(settings.sjtu.model, [
        "deepseek-chat",
        "deepseek-reasoner",
        "qwen3.8-27b",
      ]),
      canSwitchModels: true,
      reasoningEffort: null,
      reasoningEffortOptions: [],
      canSwitchReasoningEffort: false,
    },
    custom: {
      provider: customReady
        ? new CustomProvider({
            apiKey: settings.custom.apiKey,
            model: settings.custom.model,
            baseURL: settings.custom.baseUrl,
          })
        : createUnavailableProvider("自定义 API 连接信息不完整，请在设置中填写。"),
      isReady: customReady,
      model: settings.custom.model,
      modelOptions: [settings.custom.model],
      canSwitchModels: true,
      reasoningEffort: null,
      reasoningEffortOptions: [],
      canSwitchReasoningEffort: false,
    },
  };
}

async function initializeRuntimeState(): Promise<RuntimeState> {
  const defaults = buildDefaultConnectionSettings(process.env);
  const { settings, fileExists } = await loadConnectionSettings(process.env);
  return {
    settings,
    setupRequired: !fileExists,
    runtimes: createProviderRuntimeMap(settings),
    activeProviderName: settings.activeProvider || defaults.activeProvider,
  };
}

function getActiveRuntime(state: RuntimeState) {
  return state.runtimes[state.activeProviderName];
}

function buildAppConfig(state: RuntimeState) {
  const runtime = getActiveRuntime(state);
  return {
    hasApiKey: state.activeProviderName === "codex" ? false : runtime.isReady,
    isReady: runtime.isReady,
    provider: state.activeProviderName,
    providerOptions: ["cloud", "sjtu", "deepseek", "custom", "openai", "codex"] satisfies ProviderName[],
    canSwitchProviders: true,
    model: runtime.model,
    modelOptions: runtime.modelOptions,
    canSwitchModels: runtime.canSwitchModels,
    reasoningEffort: runtime.reasoningEffort,
    reasoningEffortOptions: runtime.reasoningEffortOptions,
    canSwitchReasoningEffort: runtime.canSwitchReasoningEffort,
    questionActionLabel: "知交追问",
    maxSelectionChars: 8000,
    setupRequired: state.setupRequired || !runtime.isReady,
    connectionLabel: buildConnectionLabel(state.settings),
    notesReady: state.settings.notes.enabled && state.settings.notes.vaultPath.trim().length > 0,
    translationTrigger: state.settings.preferences.translationTrigger,
  };
}

export function createAllowedAppOrigins(port: number, additionalOrigins = ""): Set<string> {
  const origins = new Set([
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
  ]);
  for (const origin of additionalOrigins.split(",")) {
    const trimmed = origin.trim();
    if (trimmed) {
      origins.add(trimmed);
    }
  }
  return origins;
}

export function isAllowedAppOrigin(origin: string | undefined, allowedOrigins: ReadonlySet<string>): boolean {
  if (!origin) {
    return true;
  }
  return allowedOrigins.has(origin);
}

function testCodexBinary(binary: string) {
  const result = spawnSync(binary, ["--version"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  return result.status === 0;
}

function isDirectExecution() {
  const currentFile = fileURLToPath(import.meta.url);
  const entryFile = process.argv[1] ? resolve(process.argv[1]) : "";
  return currentFile === entryFile;
}

if (isDirectExecution()) {
  void startServer().then(({ port }) => {
    console.log(`Server listening on http://127.0.0.1:${port}`);
  });
}
