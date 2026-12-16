import { useEffect, useMemo, useRef, useState } from "react";
import { AssistantPanel } from "./components/AssistantPanel";
import { ConnectionSettingsModal } from "./components/ConnectionSettingsModal";
import { HighlightContextMenu, PdfContextMenu } from "./components/PdfContextMenu";
import { PdfPane } from "./components/PdfPane";
import { SplitLayout } from "./components/SplitLayout";
import { IS_WEB_BUILD } from "./lib/appMode";
import { selectionForModel } from "./lib/selectionScripts";
import { createReaderId } from "./lib/readerId";
import { loadWebSettings, prepareDemoConnection } from "./lib/webApi";
import { splitIntoReadableChunks as splitStreamChunks } from "./lib/streaming";
import { buildGuideInput, extractPaper, hashText } from "./lib/paperText";
import { forgetPaper, waitForPaperDoc, jumpToPaperPage } from "./lib/paperRegistry";
import {
  appendNote,
  fetchAppConfig,
  fetchCloudBalance,
  fetchConnectionSettings,
  fetchHighlights,
  saveConnectionSettings,
  streamGuide,
  streamAsk,
  streamTranslation,
  syncHighlights,
  testConnectionSettings,
} from "./lib/api";
import {
  cardsReducer,
  createCard,
  getCardHistory,
  startRequestTimer,
  validateSelection,
} from "./state/cards";
import type {
  AppConfig,
  AssistantPage,
  CloudBalance,
  ConnectionSettings,
  ConnectionTestResult,
  OpenedPdf,
  PaperGuide,
  PassageCard,
  PdfContextSelection,
  PdfHighlight,
  PdfTab,
  SelectionScript,
} from "./types";

// Only for the bundled sample, never a user file. Page numbers refer to
// site/deepseek-v4-report.pdf. Keep this separate from generated-guide caches.
const SAMPLE_GUIDE = `## 示例导读 · 预置内容

当前没有可用的模型连接。点击下方页码可以试读原文，进入「API 设置」添加体验码或 API Key 后，可重新生成导读、翻译和追问。

### 研究问题
怎样让模型处理更长的上下文，同时控制注意力计算和缓存的成本？

### 章节导航
- [p.4] 研究背景与核心问题
- [p.9] 混合注意力机制，比较 CSA 与 HCA
- [p.10] 对照式（9）至（12），看压缩表示如何计算
- [p.14] Muon 优化算法
- [p.36] 基准测试与评估设置
- [p.44] 研究局限和下一步方向

### 读到这里可以问
压缩表示节省了哪些计算？哪些信息可能会丢失？`;

const DEFAULT_CONFIG: AppConfig = {
  hasApiKey: false,
  isReady: false,
  provider: "cloud",
  providerOptions: ["cloud", "sjtu", "deepseek", "custom", "openai", "codex"],
  canSwitchProviders: false,
  model: "gpt-4o",
  modelOptions: ["gpt-4o"],
  canSwitchModels: false,
  reasoningEffort: null,
  reasoningEffortOptions: [],
  canSwitchReasoningEffort: false,
  questionActionLabel: "知交追问",
  maxSelectionChars: 8000,
  setupRequired: false,
  connectionLabel: "Not connected",
  notesReady: false,
  translationTrigger: "selection",
  annotationAuthor: "",
};

type PendingNoteAppend = {
  id: string;
  tabId: string;
  cardId: string;
  pdfName: string;
  startPage: number | null;
  endPage: number | null;
  original: string;
};

type ContextMenuState = {
  tabId: string;
  selection: PdfContextSelection;
  pdfName: string;
};

export default function App() {
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const configRef = useRef(config);
  useEffect(() => { configRef.current = config; }, [config]);
  const [configError, setConfigError] = useState<string | null>(null);
  const [connectionSettings, setConnectionSettings] = useState<ConnectionSettings | null>(null);
  const [settingsMode, setSettingsMode] = useState<"closed" | "settings" | "demo">("closed");
  const connectionTestId = useRef(0);
  const [isTestingConnection, setIsTestingConnection] = useState(false);
  const [isSavingConnection, setIsSavingConnection] = useState(false);
  const [connectionNotice, setConnectionNotice] = useState<ConnectionTestResult | null>(null);
  // Gateway info for 知交订阅 — fetched once when the provider becomes active
  // so the header chip can name the model the gateway actually runs. Quota is
  // deliberately NOT surfaced here; it lives in Settings → 测试连接.
  const [cloudBalance, setCloudBalance] = useState<CloudBalance | null>(null);
  const [tabs, setTabs] = useState<PdfTab[]>([]);
  // Scroll events should not re-render the PDF or re-parse every answer.
  const panelScroll = useRef(new Map<string, Record<AssistantPage, number>>());
  // 论文导读卡 per tab id (web build).
  const guideRequests = useRef(new Map<string, AbortController>());
  const demoRequest = useRef<AbortController | null>(null);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoError, setDemoError] = useState("");
  const [guides, setGuides] = useState<Record<string, PaperGuide>>({});
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [ratio, setRatio] = useState(0.62);
  const [toast, setToast] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [pendingAppends, setPendingAppends] = useState<PendingNoteAppend[]>([]);
  // Highlight undo / redo stacks. Each entry is a full highlight plus the tab
  // it belongs to; undo/redo pop the newest entry for the ACTIVE tab. These
  // only ever touch in-memory state — the PDF file changes only on save.
  const [undoStack, setUndoStack] = useState<{ tabId: string; highlight: PdfHighlight }[]>([]);
  const [redoStack, setRedoStack] = useState<{ tabId: string; highlight: PdfHighlight }[]>([]);
  // The highlight whose comment card is currently open in edit mode (textarea
  // focused). null = no card being edited. Lives here, not in PdfPane, so the
  // right-click "添加批注" action can open a card straight into edit mode.
  const [editingHighlightId, setEditingHighlightId] = useState<string | null>(null);
  // Position + target of the right-click menu shown on an existing highlight.
  const [highlightMenu, setHighlightMenu] = useState<
    { highlightId: string; x: number; y: number } | null
  >(null);
  const tabsRef = useRef<PdfTab[]>([]);
  // Always points at the latest highlight shortcut handlers so the global
  // keyboard listener (attached once) calls versions with fresh closures.
  const shortcutsRef = useRef<{ undo: () => void; redo: () => void; save: () => void }>({
    undo: () => {},
    redo: () => {},
    save: () => {},
  });

  useEffect(() => {
    let cancelled = false;
    void fetchAppConfig()
      .then((nextConfig) => {
        if (cancelled) return;
        setConfig(nextConfig);
        if (IS_WEB_BUILD) {
          // Consume the homepage intent once, even if setup is later dismissed.
          let demo = false;
          try {
            demo = sessionStorage.getItem("zhijiao-start-demo") === "1";
            if (demo) sessionStorage.removeItem("zhijiao-start-demo");
          } catch {
            // Direct visits still offer setup when session storage is unavailable.
          }
          if (nextConfig.setupRequired) {
            void openSettingsModal(demo ? "demo" : "settings");
          } else if (demo) {
            void startDemo();
          }
        } else if (nextConfig.setupRequired) {
          void openSettingsModal();
        }
      })
      .catch((error: Error) => {
        if (!cancelled) setConfigError(error.message);
      });
    return () => {
      cancelled = true;
      demoRequest.current?.abort();
      guideRequests.current.forEach((request) => request.abort());
    };
  }, []);

  // Ask the gateway which model it runs when 知交订阅 becomes active (and clear
  // it when switching away, so a stale name never lingers in the chip).
  // connectionLabel is a dependency so saving new settings — e.g. pasting an
  // activation code into the web build — refreshes the chip too.
  useEffect(() => {
    if (config.provider !== "cloud") {
      setCloudBalance(null);
      return;
    }
    void fetchCloudBalance().then(setCloudBalance);
  }, [config.provider, config.connectionLabel]);

  useEffect(() => {
    if (!toast) {
      return;
    }
    const timeout = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  useEffect(() => {
    return () => {
      tabsRef.current.forEach((tab) => URL.revokeObjectURL(tab.fileUrl));
    };
  }, []);

  // Desktop: PDFs opened from the OS（「打开方式」/ double-click）. Drain the
  // ones that arrived before this mounted, then listen for later ones. A file
  // that is already open just gets its tab brought to the front.
  useEffect(() => {
    const shell = window.desktopShell;
    if (!shell?.takePendingPdfs || !shell.onOpenPdf) {
      return;
    }
    function openFromShell(pdf: OpenedPdf) {
      const existing = tabsRef.current.find((tab) => tab.filePath === pdf.path);
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }
      handleFileSelected(new File([pdf.data], pdf.name, { type: "application/pdf" }), pdf.path);
    }
    const unsubscribe = shell.onOpenPdf(openFromShell);
    void shell.takePendingPdfs().then((pdfs) => pdfs.forEach(openFromShell));
    return unsubscribe;
  }, []);

  // Keep the shortcut ref current so the global keyboard listener always
  // runs the latest closures.
  useEffect(() => {
    shortcutsRef.current = {
      undo: handleUndo,
      redo: handleRedo,
      save: handleSaveHighlights,
    };
  });

  // Global highlight shortcuts:
  //   Cmd/Ctrl+Z        → undo highlight
  //   Cmd/Ctrl+Shift+Z  → redo highlight
  //   Cmd/Ctrl+S        → save highlights into the PDF file
  // Skipped while the user is typing in a text field so they never steal the
  // browser's native text editing shortcuts.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "s") return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable) {
          return;
        }
      }
      if (key === "s") {
        event.preventDefault();
        shortcutsRef.current.save();
        return;
      }
      // key === "z"
      event.preventDefault();
      if (event.shiftKey) {
        shortcutsRef.current.redo();
      } else {
        shortcutsRef.current.undo();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);


  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? null,
    [activeTabId, tabs],
  );
  const cards = activeTab?.cards ?? [];
  const activeGuide = activeTab ? guides[activeTab.id] ?? null : null;

  function updateGuide(tabId: string, update: (guide: PaperGuide) => PaperGuide) {
    setGuides((current) => (current[tabId] ? { ...current, [tabId]: update(current[tabId]) } : current));
  }

  async function generateGuide(tab: PdfTab, force = false, preview = false) {
    const tabId = tab.id;
    if (guideRequests.current.has(tabId)) return;
    const request = new AbortController();
    guideRequests.current.set(tabId, request);
    const scroll = panelScroll.current.get(tabId);
    if (scroll) scroll.guide = 0;
    try {
      await runGuide(tab, force, request.signal, preview);
    } finally {
      if (guideRequests.current.get(tabId) === request) guideRequests.current.delete(tabId);
    }
  }

  function closeGuide(tabId: string) {
    guideRequests.current.get(tabId)?.abort();
    guideRequests.current.delete(tabId);
    setGuides((current) => {
      if (!current[tabId]) return current;
      const next = { ...current };
      delete next[tabId];
      return next;
    });
  }

  async function runGuide(tab: PdfTab, force: boolean, signal: AbortSignal, preview: boolean) {
    const tabId = tab.id;
    const settings = IS_WEB_BUILD ? loadWebSettings() : undefined;
    setGuides((current) => ({
      ...current,
      [tabId]: {
        status: "extracting",
        text: "",
        error: null,
        pageCount: 0,
        truncated: false,
        timing: null,
        collapsed: false,
        fromCache: false,
      },
    }));
    const fail = (message: string) =>
      updateGuide(tabId, (guide) => ({ ...guide, status: "error", error: message }));

    let input: ReturnType<typeof buildGuideInput>;
    try {
      const doc = await waitForPaperDoc(tabId, signal);
      if (signal.aborted) return;
      if (preview) {
        updateGuide(tabId, (guide) => ({
          ...guide,
          pageCount: doc.numPages,
          status: "done",
          text: SAMPLE_GUIDE,
        }));
        return;
      }
      updateGuide(tabId, (guide) => ({ ...guide, pageCount: doc.numPages }));
      input = buildGuideInput(tab.fileName, await extractPaper(doc, signal));
      if (signal.aborted) return;
    } catch (error) {
      if (signal.aborted) return;
      fail(error instanceof Error && error.message.includes("加载超时")
        ? error.message : "读取 PDF 文字失败，请重新打开文件后再试。");
      return;
    }
    if (input.text.replace(/<<第 \d+ 页>>|\s/g, "").length < 500) {
      fail("这份 PDF 几乎没有可选中的文字（可能是扫描版），暂时无法生成导读卡。");
      return;
    }
    const cacheKey = hashText(input.text);
    const cached = force ? null : readGuideCache(cacheKey);
    if (cached) {
      updateGuide(tabId, (guide) => ({
        ...guide,
        status: "done",
        text: cached.text,
        pageCount: input.pageCount,
        truncated: input.truncated,
        fromCache: true,
      }));
      return;
    }
    updateGuide(tabId, (guide) => ({
      ...guide,
      status: "streaming",
      pageCount: input.pageCount,
      truncated: input.truncated,
    }));
    const timer = startRequestTimer();
    let text = "";
    try {
      await streamGuide(input.text, {
        signal,
        onDelta: (chunk) => {
          if (signal.aborted) return;
          timer.markChunk();
          text += chunk;
          const snapshot = text;
          updateGuide(tabId, (guide) => ({ ...guide, text: snapshot }));
        },
        onDone: () => {},
      }, settings);
      if (signal.aborted) return;
      if (!text.trim()) {
        throw new Error("模型没有返回内容，请重试。");
      }
      const timing = timer.finish();
      updateGuide(tabId, (guide) => ({ ...guide, status: "done", text, timing }));
      writeGuideCache(cacheKey, text);
    } catch (error) {
      if (!signal.aborted) fail(error instanceof Error ? error.message : "生成导读卡失败，请重试。");
    }
  }

  function handleGuideJump(pageNumber: number) {
    if (!activeTab) return;
    if (!jumpToPaperPage(activeTab.id, pageNumber - 1)) {
      setToast("PDF 还在加载，请稍后再试。");
    }
  }

  const selectedCardById = useMemo(() => {
    const entries = new Map<string, PassageCard>();
    cards.forEach((card) => entries.set(card.id, card));
    return entries;
  }, [cards]);

  async function openSettingsModal(mode: "settings" | "demo" = "settings") {
    try {
      const settings = await fetchConnectionSettings();
      setConnectionSettings(settings);
      setConnectionNotice(null);
      setSettingsMode(mode);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "无法加载连接设置。");
    }
  }

  async function startDemo(savedConfig?: AppConfig) {
    if (demoRequest.current) return;
    const request = new AbortController();
    demoRequest.current = request;
    setDemoLoading(true);
    setDemoError("");
    try {
      const demoConfig = savedConfig ?? (IS_WEB_BUILD ? await prepareDemoConnection() : config);
      if (request.signal.aborted) return;
      if (IS_WEB_BUILD && demoConfig) setConfig(demoConfig);
      const response = await fetch("/deepseek-v4-report.pdf", {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(120000)]),
      });
      if (!response.ok) throw new Error("示例论文下载失败，请稍后重试。");
      const pdf = await response.blob();
      if (request.signal.aborted) return;
      const sample = new File([pdf], "DeepSeek V4 技术报告.pdf", { type: "application/pdf" });
      handleFileSelected(sample, undefined, demoConfig?.isReady ? "live" : "preview");
    } catch (error) {
      if (!request.signal.aborted) {
        setDemoError(error instanceof Error && error.message.includes("保存设置")
          ? error.message : "未能打开示例论文，请检查网络后重试。");
      }
    } finally {
      demoRequest.current = null;
      setDemoLoading(false);
    }
  }

  function handleFileSelected(file: File, knownPath?: string, demo?: "live" | "preview") {
    if (!demo) demoRequest.current?.abort();
    // Resolve the real disk path via the Electron bridge so the backend can
    // write highlight annotations back into this PDF. null in a plain
    // browser — highlights then render in-app but can't be persisted. A PDF
    // handed over by the OS arrives as bytes, so its path comes alongside.
    const filePath = knownPath ?? window.desktopShell?.getPathForFile?.(file) ?? null;
    const nextTab: PdfTab = {
      id: createReaderId(),
      fileName: file.name,
      fileUrl: URL.createObjectURL(file),
      filePath,
      cards: [],
      assistantPage: "guide",
      lastPageIndex: 0,
      lastScrollTop: 0,
      highlights: [],
      highlightsDirty: false,
    };
    panelScroll.current.set(nextTab.id, { guide: 0, reading: 0 });
    setTabs((current) => [...current, nextTab]);
    setActiveTabId(nextTab.id);
    const currentConfig = configRef.current;
    if (demo) {
      void generateGuide(nextTab, false, demo === "preview");
    } else if (!currentConfig.isReady) {
      if (IS_WEB_BUILD) void openSettingsModal();
    } else if (IS_WEB_BUILD ? loadWebSettings().autoGuide : currentConfig.autoGuide) {
      void generateGuide(nextTab);
    }

    // Load highlight annotations already in the file (incl. ones made by WPS
    // / Adobe). Best-effort: failures leave the tab with no highlights.
    if (filePath) {
      void fetchHighlights(filePath).then((highlights) => {
        if (highlights.length === 0) {
          return;
        }
        setTabs((current) =>
          current.map((tab) => (tab.id === nextTab.id ? { ...tab, highlights } : tab)),
        );
      });
    }
  }

  function handleTabPageIndexChange(tabId: string, pageIndex: number) {
    setTabs((current) =>
      current.map((tab) =>
        tab.id === tabId && tab.lastPageIndex !== pageIndex
          ? { ...tab, lastPageIndex: pageIndex }
          : tab,
      ),
    );
  }

  function handleTabScrollTopChange(tabId: string, scrollTop: number) {
    setTabs((current) =>
      current.map((tab) =>
        tab.id === tabId && tab.lastScrollTop !== scrollTop
          ? { ...tab, lastScrollTop: scrollTop }
          : tab,
      ),
    );
  }

  function selectAssistantPage(page: AssistantPage) {
    setTabs((current) => current.map((tab) =>
      tab.id === activeTabId ? { ...tab, assistantPage: page } : tab,
    ));
  }

  function dispatchCardActionForTab(tabId: string, action: Parameters<typeof cardsReducer>[1]) {
    setTabs((current) =>
      current.map((tab) =>
        tab.id === tabId
          ? {
              ...tab,
              // Only a fresh selection changes the page. Background chunks
              // and completed requests must respect subsequent manual switches.
              assistantPage: action.type === "add_card" ? "reading" : tab.assistantPage,
              cards: cardsReducer(tab.cards, action),
            }
          : tab,
      ),
    );
  }

  function dispatchCardAction(action: Parameters<typeof cardsReducer>[1]) {
    if (!activeTabId) {
      return;
    }
    dispatchCardActionForTab(activeTabId, action);
  }

  function createSelectionCardForTab(
    tabId: string,
    text: string,
    pageNumber: number | null,
    scripts?: SelectionScript[],
  ) {
    const card = createCard(text, pageNumber, "translate");
    card.scripts = scripts;
    const scroll = panelScroll.current.get(tabId);
    if (scroll) scroll.reading = 0;
    dispatchCardActionForTab(tabId, { type: "add_card", card });
    return card;
  }

  async function runTranslation(card: PassageCard, tabId: string) {
    const dispatchForSourceTab = (action: Parameters<typeof cardsReducer>[1]) =>
      dispatchCardActionForTab(tabId, action);
    dispatchForSourceTab({ type: "start_request", cardId: card.id });
    let result = "";
    let queue = Promise.resolve();
    const timer = startRequestTimer();
    try {
      await streamTranslation(card, {
        onDelta: (chunk) => {
          timer.markChunk();
          result += chunk;
          queue = queue.then(() => appendChunkWithCadence(dispatchForSourceTab, card.id, chunk));
        },
        onDone: () => {
          const timing = timer.finish();
          void queue.then(() => {
            dispatchForSourceTab({
              type: "finish_request",
              cardId: card.id,
              assistantMessage: result.trim(),
              timing,
            });
          });
        },
      });
    } catch (error) {
      dispatchForSourceTab({
        type: "fail_request",
        cardId: card.id,
        error: error instanceof Error ? error.message : "翻译失败，请重试。",
      });
    }
  }

  async function handleTranslate(text: string, pageNumber: number | null, scripts?: SelectionScript[]) {
    if (!activeTabId) {
      return;
    }
    if (!config.isReady) return openSettingsModal();
    const card = createSelectionCardForTab(activeTabId, text, pageNumber, scripts);
    await runTranslation(card, activeTabId);
  }

  async function handleAsk(cardId: string, question: string) {
    if (!activeTabId) {
      return;
    }
    const tabId = activeTabId;
    const card = selectedCardById.get(cardId);
    if (!card) {
      return;
    }
    const dispatchForSourceTab = (action: Parameters<typeof cardsReducer>[1]) =>
      dispatchCardActionForTab(tabId, action);
    dispatchForSourceTab({ type: "start_request", cardId, userMessage: question, mode: "ask" });
    let result = "";
    let queue = Promise.resolve();
    const timer = startRequestTimer();
    try {
      await streamAsk(card, question, getCardHistory(card), {
        onDelta: (chunk) => {
          timer.markChunk();
          result += chunk;
          queue = queue.then(() => appendChunkWithCadence(dispatchForSourceTab, cardId, chunk));
        },
        onDone: () => {
          const timing = timer.finish();
          void queue.then(() => {
            dispatchForSourceTab({ type: "finish_request", cardId, assistantMessage: result.trim(), timing });
          });
        },
      });
    } catch (error) {
      dispatchForSourceTab({
        type: "fail_request",
        cardId,
        error: error instanceof Error ? error.message : "提问失败，请重试。",
      });
    }
  }

  async function handleRetry(cardId: string) {
    if (!activeTabId) {
      return;
    }
    const card = selectedCardById.get(cardId);
    if (!card) {
      return;
    }
    if (card.mode === "translate" && card.messages.length === 0 && !card.lastQuestion) {
      await runTranslation(card, activeTabId);
      return;
    }
    if (card.lastQuestion) {
      await handleAsk(cardId, card.lastQuestion);
      return;
    }
    setToast("这张卡片还没有可重试的内容。");
  }

  // A late test result must not describe a different provider or a new dialog.
  function resetConnectionTest() {
    connectionTestId.current++;
    setIsTestingConnection(false);
    setConnectionNotice(null);
  }

  async function handleConnectionTest() {
    if (!connectionSettings) {
      return;
    }
    const id = ++connectionTestId.current;
    setConnectionNotice(null);
    setIsTestingConnection(true);
    try {
      const result = await testConnectionSettings(connectionSettings);
      if (id === connectionTestId.current) setConnectionNotice(result);
    } catch (error) {
      if (id === connectionTestId.current) {
        setConnectionNotice({ ok: false, message: error instanceof Error ? error.message : "连接测试失败。" });
      }
    } finally {
      if (id === connectionTestId.current) setIsTestingConnection(false);
    }
  }

  async function handleConnectionSave(reason?: "close") {
    if (!connectionSettings) {
      return;
    }
    resetConnectionTest();
    setIsSavingConnection(true);
    try {
      const nextConfig = await saveConnectionSettings(connectionSettings);
      setConfig(nextConfig);
      setSettingsMode("closed");
      setDemoError("");
      setToast(`已切换到 ${nextConfig.connectionLabel}`);
      // An incidental auto-save must not send a paper to the model.
      if (settingsMode === "demo" && reason !== "close" && nextConfig.isReady) {
        void startDemo(nextConfig);
      }
    } catch (error) {
      setConnectionNotice({ ok: false, message: error instanceof Error ? error.message : "保存设置失败。" });
    } finally {
      setIsSavingConnection(false);
    }
  }

  function findLatestTranslateCardForText(tabId: string, selection: PdfContextSelection): PassageCard | null {
    const trimmed = selectionForModel(selection.text, selection.scripts).trim();
    const sourceCards = tabs.find((tab) => tab.id === tabId)?.cards ?? [];
    for (let index = sourceCards.length - 1; index >= 0; index -= 1) {
      const card = sourceCards[index];
      if (card.mode === "translate" && selectionForModel(card.selectionText, card.scripts).trim() === trimmed) {
        return card;
      }
    }
    return null;
  }

  function getAssistantText(card: PassageCard): string {
    for (let i = card.messages.length - 1; i >= 0; i -= 1) {
      const message = card.messages[i];
      if (message.role === "assistant") {
        return message.content;
      }
    }
    return "";
  }

  async function fireAppendNote(payload: {
    pdfName: string;
    startPage: number | null;
    endPage: number | null;
    original: string;
    translation?: string | null;
  }) {
    try {
      await appendNote(payload);
      setToast("已加入 Obsidian 笔记");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "加入笔记失败");
    }
  }

  function handleSelectionCaptured(text: string, pageNumber: number | null, scripts?: SelectionScript[]) {
    // When the user has switched to "menu" trigger mode, raw selections never
    // fire translation — only the right-click menu does. This keeps users who
    // rely on right-click for the Obsidian flow from burning API calls on
    // every drag-select.
    if (config.translationTrigger === "menu") {
      return;
    }
    const validation = validateSelection(text, config.maxSelectionChars);
    if (!validation.ok) {
      if (validation.reason === "too_long") {
        setToast("选中的文字太长了，请缩短再试。");
      }
      return;
    }
    void handleTranslate(text, pageNumber, scripts);
  }

  function handleContextSelection(selection: PdfContextSelection) {
    if (!activeTab) {
      return;
    }
    const validation = validateSelection(selection.text, config.maxSelectionChars);
    if (!validation.ok) {
      if (validation.reason === "too_long") {
        setToast("选中的文字太长了，请缩短再试。");
      }
      return;
    }
    setContextMenu({
      tabId: activeTab.id,
      selection,
      pdfName: activeTab.fileName,
    });
  }

  function handleMenuTranslate() {
    if (!contextMenu) {
      return;
    }
    if (!config.isReady) return void openSettingsModal();
    const card = createSelectionCardForTab(
      contextMenu.tabId,
      contextMenu.selection.text,
      contextMenu.selection.startPage,
      contextMenu.selection.scripts,
    );
    void runTranslation(card, contextMenu.tabId);
  }

  function buildHighlight(
    colorHex: string,
    selection: PdfContextSelection,
    comment: string,
  ): PdfHighlight {
    return {
      id: createReaderId(),
      color: colorHex,
      rects: selection.rects,
      text: selection.text,
      comment,
      author: config.annotationAuthor,
      createdAt: Date.now(),
      managed: true,
    };
  }

  // Append a freshly created highlight to a tab. The overlay shows
  // immediately; the PDF file isn't touched until the user saves (Cmd+S),
  // so the tab is marked dirty to light up the save button.
  function addHighlightToTab(tabId: string, highlight: PdfHighlight) {
    setTabs((current) =>
      current.map((entry) =>
        entry.id === tabId
          ? { ...entry, highlights: [...entry.highlights, highlight], highlightsDirty: true }
          : entry,
      ),
    );
    setUndoStack((current) => [...current, { tabId, highlight }]);
    // A fresh highlight invalidates the redo stack.
    setRedoStack([]);
  }

  function handleMenuHighlight(colorHex: string) {
    if (!contextMenu) {
      return;
    }
    const { tabId, selection } = contextMenu;
    if (selection.rects.length === 0) {
      return;
    }
    addHighlightToTab(tabId, buildHighlight(colorHex, selection, ""));
  }

  // Right-click "添加批注": create a highlight (default yellow) and open its
  // comment card straight into edit mode so the user can type immediately.
  function handleMenuComment() {
    if (!contextMenu) {
      return;
    }
    const { tabId, selection } = contextMenu;
    if (selection.rects.length === 0) {
      return;
    }
    const highlight = buildHighlight("#FFE920", selection, "");
    addHighlightToTab(tabId, highlight);
    setEditingHighlightId(highlight.id);
  }

  // Update a highlight's comment text (in-memory; saved to the file on Cmd+S).
  // Writing a comment also (re)stamps the author with the name currently set
  // in Settings, so changing the name there applies to every new edit.
  function handleCommentChange(highlightId: string, comment: string) {
    if (!activeTabId) {
      return;
    }
    const author = config.annotationAuthor;
    setTabs((current) =>
      current.map((tab) =>
        tab.id === activeTabId
          ? {
              ...tab,
              highlights: tab.highlights.map((h) =>
                h.id === highlightId ? { ...h, comment, author } : h,
              ),
              highlightsDirty: true,
            }
          : tab,
      ),
    );
    // Keep undo/redo snapshots current so a later redo restores the comment.
    const syncSnapshot = (entry: { tabId: string; highlight: PdfHighlight }) =>
      entry.highlight.id === highlightId
        ? { ...entry, highlight: { ...entry.highlight, comment, author } }
        : entry;
    setUndoStack((current) => current.map(syncSnapshot));
    setRedoStack((current) => current.map(syncSnapshot));
  }

  // Delete a comment (the card's × button). The highlight itself stays.
  function handleCommentDelete(highlightId: string) {
    handleCommentChange(highlightId, "");
    setEditingHighlightId((current) => (current === highlightId ? null : current));
  }

  // Right-click on a highlight opens a menu (取消高亮 / 编辑批注).
  function handleHighlightContextMenu(highlightId: string, x: number, y: number) {
    setHighlightMenu({ highlightId, x, y });
  }

  // 取消高亮: drop the highlight (and its comment). Takes effect in the file
  // on the next save, like every other highlight edit.
  function handleRemoveHighlight(highlightId: string) {
    if (!activeTabId) {
      return;
    }
    setTabs((current) =>
      current.map((tab) =>
        tab.id === activeTabId
          ? {
              ...tab,
              highlights: tab.highlights.filter((h) => h.id !== highlightId),
              highlightsDirty: true,
            }
          : tab,
      ),
    );
    setUndoStack((current) => current.filter((entry) => entry.highlight.id !== highlightId));
    setRedoStack((current) => current.filter((entry) => entry.highlight.id !== highlightId));
    setEditingHighlightId((current) => (current === highlightId ? null : current));
    setToast(IS_WEB_BUILD ? "已取消高亮" : "已取消高亮（保存后写入文件）");
  }

  // Undo the most recent highlight in the ACTIVE tab — purely an in-memory
  // operation (the file changes only on save). Only highlights created in
  // this session are on the undo stack; imported ones (incl. WPS's) aren't.
  function handleUndo() {
    if (!activeTabId) {
      return;
    }
    let index = -1;
    for (let i = undoStack.length - 1; i >= 0; i -= 1) {
      if (undoStack[i].tabId === activeTabId) {
        index = i;
        break;
      }
    }
    if (index === -1) {
      return;
    }
    const entry = undoStack[index];
    setTabs((current) =>
      current.map((t) =>
        t.id === entry.tabId
          ? {
              ...t,
              highlights: t.highlights.filter((h) => h.id !== entry.highlight.id),
              highlightsDirty: true,
            }
          : t,
      ),
    );
    setUndoStack((current) => current.filter((_, i) => i !== index));
    setRedoStack((current) => [...current, entry]);
    setToast(IS_WEB_BUILD ? "已撤销高亮" : "已撤销高亮（保存后写入文件）");
  }

  // Redo: re-apply the most recently undone highlight in the active tab.
  function handleRedo() {
    if (!activeTabId) {
      return;
    }
    let index = -1;
    for (let i = redoStack.length - 1; i >= 0; i -= 1) {
      if (redoStack[i].tabId === activeTabId) {
        index = i;
        break;
      }
    }
    if (index === -1) {
      return;
    }
    const entry = redoStack[index];
    setTabs((current) =>
      current.map((t) =>
        t.id === entry.tabId
          ? { ...t, highlights: [...t.highlights, entry.highlight], highlightsDirty: true }
          : t,
      ),
    );
    setRedoStack((current) => current.filter((_, i) => i !== index));
    setUndoStack((current) => [...current, entry]);
    setToast(IS_WEB_BUILD ? "已重做高亮" : "已重做高亮（保存后写入文件）");
  }

  // Save: write the active tab's managed highlights into the PDF file. This
  // is the only operation that touches the file on disk — borrowing the
  // explicit-save model from 知云文献阅读.
  function handleSaveHighlights() {
    if (!activeTabId) {
      return;
    }
    const tab = tabsRef.current.find((t) => t.id === activeTabId);
    if (!tab) {
      return;
    }
    if (!tab.filePath) {
      setToast(
        IS_WEB_BUILD
          ? "网页版的高亮与批注仅在本次阅读中保留，未写入原文件。"
          : "无法获取 PDF 文件路径，无法保存高亮（请确认在桌面端打开）",
      );
      return;
    }
    if (!tab.highlightsDirty) {
      setToast("高亮已是最新，无需保存");
      return;
    }
    const managed = tab.highlights.filter((h) => h.managed);
    void syncHighlights(tab.filePath, managed)
      .then(() => {
        setTabs((current) =>
          current.map((t) => (t.id === tab.id ? { ...t, highlightsDirty: false } : t)),
        );
        setToast("已保存高亮到 PDF 文件");
      })
      .catch((error) => {
        setToast(error instanceof Error ? error.message : "保存高亮失败");
      });
  }

  function handleAppendOriginal() {
    if (!contextMenu) {
      return;
    }
    if (!config.notesReady) {
      setToast("请先在 Settings 配置 Obsidian vault 路径");
      return;
    }
    void fireAppendNote({
      pdfName: contextMenu.pdfName,
      startPage: contextMenu.selection.startPage,
      endPage: contextMenu.selection.endPage,
      original: contextMenu.selection.text,
    });
  }

  function handleAppendWithTranslation() {
    if (!contextMenu) {
      return;
    }
    if (!config.notesReady) {
      setToast("请先在 Settings 配置 Obsidian vault 路径");
      return;
    }
    const matched = findLatestTranslateCardForText(contextMenu.tabId, contextMenu.selection);
    if (matched?.status === "done") {
      void fireAppendNote({
        pdfName: contextMenu.pdfName,
        startPage: contextMenu.selection.startPage,
        endPage: contextMenu.selection.endPage,
        original: contextMenu.selection.text,
        translation: getAssistantText(matched),
      });
      return;
    }
    let cardId: string;
    if (matched && matched.status !== "error") {
      cardId = matched.id;
    } else {
      const card = createSelectionCardForTab(
        contextMenu.tabId,
        contextMenu.selection.text,
        contextMenu.selection.startPage,
        contextMenu.selection.scripts,
      );
      cardId = card.id;
      void runTranslation(card, contextMenu.tabId);
    }
    setPendingAppends((current) => [
      ...current,
      {
        id: createReaderId(),
        tabId: contextMenu.tabId,
        cardId,
        pdfName: contextMenu.pdfName,
        startPage: contextMenu.selection.startPage,
        endPage: contextMenu.selection.endPage,
        original: contextMenu.selection.text,
      },
    ]);
    setToast("翻译完成后将自动写入笔记");
  }

  useEffect(() => {
    if (pendingAppends.length === 0) {
      return;
    }
    const ready: Array<{ pending: PendingNoteAppend; card: PassageCard }> = [];
    const remaining: PendingNoteAppend[] = [];
    let droppedError = false;
    pendingAppends.forEach((pending) => {
      const tab = tabs.find((entry) => entry.id === pending.tabId);
      if (!tab) {
        droppedError = true;
        return;
      }
      const card = tab.cards.find((entry) => entry.id === pending.cardId);
      if (!card) {
        remaining.push(pending);
        return;
      }
      if (card.status === "done") {
        ready.push({ pending, card });
        return;
      }
      if (card.status === "error") {
        droppedError = true;
        return;
      }
      remaining.push(pending);
    });
    if (ready.length === 0 && remaining.length === pendingAppends.length && !droppedError) {
      return;
    }
    setPendingAppends(remaining);
    if (droppedError) {
      setToast("翻译失败，未加入笔记");
    }
    ready.forEach(({ pending, card }) => {
      void fireAppendNote({
        pdfName: pending.pdfName,
        startPage: pending.startPage,
        endPage: pending.endPage,
        original: pending.original,
        translation: getAssistantText(card),
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs, pendingAppends]);

  function handleTabClosed(tabId: string) {
    closeGuide(tabId);
    panelScroll.current.delete(tabId);
    forgetPaper(tabId);
    setTabs((current) => {
      const closingIndex = current.findIndex((tab) => tab.id === tabId);
      if (closingIndex === -1) {
        return current;
      }
      URL.revokeObjectURL(current[closingIndex].fileUrl);
      const nextTabs = current.filter((tab) => tab.id !== tabId);
      if (activeTabId === tabId) {
        const fallbackTab = nextTabs[Math.max(0, closingIndex - 1)] ?? nextTabs[0] ?? null;
        setActiveTabId(fallbackTab?.id ?? null);
      }
      return nextTabs;
    });
  }

  if (configError) {
    return (
      <main className="app-shell">
        <section className="setup-screen">
          <h1>App configuration failed</h1>
          <p>{configError}</p>
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <SplitLayout
        ratio={ratio}
        onRatioChange={setRatio}
        left={
          <PdfPane
            tabs={tabs.map((tab) => ({
              id: tab.id,
              fileName: tab.fileName,
              fileUrl: tab.fileUrl,
              lastPageIndex: tab.lastPageIndex,
              lastScrollTop: tab.lastScrollTop,
              highlights: tab.highlights,
            }))}
            activeTabId={activeTabId}
            translationTrigger={config.translationTrigger}
            canUndo={undoStack.some((entry) => entry.tabId === activeTabId)}
            canSave={activeTab?.highlightsDirty ?? false}
            onUndo={handleUndo}
            onSaveHighlights={handleSaveHighlights}
            editingHighlightId={editingHighlightId}
            commentAuthor={config.annotationAuthor}
            onStartEditComment={setEditingHighlightId}
            onStopEditComment={() => setEditingHighlightId(null)}
            onCommentChange={handleCommentChange}
            onCommentDelete={handleCommentDelete}
            onHighlightContextMenu={handleHighlightContextMenu}
            onFileSelected={handleFileSelected}
            demoLoading={demoLoading}
            demoError={demoError}
            onStartDemo={() => void startDemo()}
            onSelectionCaptured={handleSelectionCaptured}
            onContextSelection={handleContextSelection}
            onTabSelected={setActiveTabId}
            onTabClosed={handleTabClosed}
            onTabPageIndexChange={handleTabPageIndexChange}
            onTabScrollTopChange={handleTabScrollTopChange}
          />
        }
        right={
          <AssistantPanel
            page={activeTab?.assistantPage ?? "reading"}
            onPageChange={selectAssistantPage}
            scrollPositions={activeTab ? panelScroll.current.get(activeTab.id) : undefined}
            cards={cards}
            provider={config.provider}
            connectionLabel={config.connectionLabel}
            model={config.model}
            cloudBalance={cloudBalance}
            isUpdatingModel={isSavingConnection || isTestingConnection}
            questionActionLabel={config.questionActionLabel}
            translationTrigger={config.translationTrigger}
            onOpenSettings={() => void openSettingsModal()}
            onAsk={handleAsk}
            onDismiss={(cardId) => dispatchCardAction({ type: "dismiss_card", cardId })}
            onToggle={(cardId) => dispatchCardAction({ type: "toggle_card", cardId })}
            onRetry={handleRetry}
            onNotice={setToast}
            guide={activeGuide}
            canGenerateGuide={activeTab != null}
            onGenerateGuide={() => {
              if (!config.isReady) void openSettingsModal();
              else if (activeTab) void generateGuide(activeTab, activeGuide != null);
            }}
            onGuideJump={handleGuideJump}
            onGuideToggle={() =>
              activeTab && updateGuide(activeTab.id, (guide) => ({ ...guide, collapsed: !guide.collapsed }))
            }
            onGuideClose={() => activeTab && closeGuide(activeTab.id)}
          />
        }
      />
      <ConnectionSettingsModal
        isOpen={settingsMode !== "closed"}
        demoAfterSave={settingsMode === "demo"}
        firstSetup={IS_WEB_BUILD && config.setupRequired}
        settings={connectionSettings}
        isSaving={isSavingConnection}
        isTesting={isTestingConnection}
        testFailed={connectionNotice?.ok === false}
        testResult={connectionNotice?.message ?? null}
        onClose={() => {
          resetConnectionTest();
          setSettingsMode("closed");
        }}
        onChange={(next) => {
          resetConnectionTest();
          setConnectionSettings(next);
        }}
        onSave={(reason) => void handleConnectionSave(reason)}
        onTest={() => void handleConnectionTest()}
      />
      {contextMenu ? (
        <PdfContextMenu
          x={contextMenu.selection.x}
          y={contextMenu.selection.y}
          showTranslate={config.translationTrigger === "menu"}
          canHighlight={contextMenu.selection.rects.length > 0}
          onClose={() => setContextMenu(null)}
          onTranslate={handleMenuTranslate}
          onHighlight={handleMenuHighlight}
          onComment={handleMenuComment}
        />
      ) : null}
      {highlightMenu ? (
        <HighlightContextMenu
          x={highlightMenu.x}
          y={highlightMenu.y}
          onClose={() => setHighlightMenu(null)}
          hasComment={!!activeTab?.highlights.find((item) => item.id === highlightMenu.highlightId)?.comment.trim()}
          onComment={() => setEditingHighlightId(highlightMenu.highlightId)}
          onRemove={() => handleRemoveHighlight(highlightMenu.highlightId)}
        />
      ) : null}
      {toast ? <div className="toast">{toast}</div> : null}
    </main>
  );
}

async function appendChunkWithCadence(
  dispatch: (action: Parameters<typeof cardsReducer>[1]) => void,
  cardId: string,
  chunk: string,
) {
  const slices = chunk.length > 140 ? splitIntoReadableChunks(chunk) : [chunk];
  for (const slice of slices) {
    dispatch({ type: "append_draft", cardId, chunk: slice });
    if (slices.length > 1) {
      await sleep(42);
    }
  }
}

function splitIntoReadableChunks(text: string) {
  return splitStreamChunks(text);
}

// Finished guides are cached in this browser by a hash of the paper text, so
// reopening the same paper shows its guide instantly without another request.
const GUIDE_CACHE_KEY = "zhijiao-guide-cache";
const GUIDE_CACHE_LIMIT = 20;
type GuideCacheEntry = { text: string; savedAt: number };

function readGuideCacheMap(): Record<string, GuideCacheEntry> {
  try {
    const raw = window.localStorage?.getItem(GUIDE_CACHE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, GuideCacheEntry>) : {};
  } catch {
    return {};
  }
}

function readGuideCache(key: string): GuideCacheEntry | null {
  const entry = readGuideCacheMap()[key];
  return entry && typeof entry.text === "string" && entry.text ? entry : null;
}

function writeGuideCache(key: string, text: string) {
  try {
    const map = readGuideCacheMap();
    map[key] = { text, savedAt: Date.now() };
    const kept = Object.entries(map)
      .sort((a, b) => b[1].savedAt - a[1].savedAt)
      .slice(0, GUIDE_CACHE_LIMIT);
    window.localStorage?.setItem(GUIDE_CACHE_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage full or unavailable — the guide still shows, it just isn't kept.
  }
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });
}
