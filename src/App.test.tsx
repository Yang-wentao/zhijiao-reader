import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import type { OpenedPdf, PdfTabSummary } from "./types";

const {
  appendNote,
  fetchAppConfig,
  fetchCloudBalance,
  fetchConnectionSettings,
  fetchHighlights,
  saveConnectionSettings,
  streamTranslation,
  streamAsk,
  testConnectionSettings,
  updateAppModel,
  updateAppProvider,
  updateAppReasoningEffort,
} = vi.hoisted(() => ({
  appendNote: vi.fn(),
  fetchAppConfig: vi.fn(),
  fetchCloudBalance: vi.fn(),
  fetchConnectionSettings: vi.fn(),
  fetchHighlights: vi.fn(),
  saveConnectionSettings: vi.fn(),
  streamTranslation: vi.fn(),
  streamAsk: vi.fn(),
  testConnectionSettings: vi.fn(),
  updateAppModel: vi.fn(),
  updateAppProvider: vi.fn(),
  updateAppReasoningEffort: vi.fn(),
}));

vi.mock("./lib/api", () => ({
  appendNote,
  fetchAppConfig,
  fetchCloudBalance,
  fetchConnectionSettings,
  fetchHighlights,
  saveConnectionSettings,
  streamTranslation,
  streamAsk,
  testConnectionSettings,
  updateAppModel,
  updateAppProvider,
  updateAppReasoningEffort,
}));

vi.mock("./components/SplitLayout", () => ({
  SplitLayout: ({ left, right }: { left: ReactNode; right: ReactNode }) => (
    <div>
      <div>{left}</div>
      <div>{right}</div>
    </div>
  ),
}));

vi.mock("./components/PdfPane", () => ({
  PdfPane: ({
    tabs,
    activeTabId,
    onFileSelected,
    onSelectionCaptured,
    onContextSelection,
    onTabSelected,
  }: {
    tabs: PdfTabSummary[];
    activeTabId: string | null;
    onFileSelected: (file: File) => void;
    onSelectionCaptured: (text: string, pageNumber: number | null) => void;
    onContextSelection: (selection: {
      text: string;
      startPage: number | null;
      endPage: number | null;
      x: number;
      y: number;
      rects: unknown[];
    }) => void;
    onTabSelected: (tabId: string) => void;
  }) => (
    <div>
      <button
        type="button"
        onClick={() =>
          onFileSelected(new File(["pdf"], `paper-${tabs.length + 1}.pdf`, { type: "application/pdf" }))
        }
      >
        Open PDF
      </button>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          aria-pressed={tab.id === activeTabId}
          onClick={() => onTabSelected(tab.id)}
        >
          {tab.fileName}
        </button>
      ))}
      <button
        type="button"
        onClick={() => onSelectionCaptured("Selected paragraph", 3)}
      >
        Mouseup selection
      </button>
      <button
        type="button"
        onClick={() =>
          onContextSelection({
            text: "Selected paragraph",
            startPage: 3,
            endPage: 3,
            x: 40,
            y: 80,
            rects: [{ pageIndex: 2, left: 0.1, top: 0.2, width: 0.3, height: 0.03 }],
          })
        }
      >
        Right-click selection
      </button>
    </div>
  ),
}));

vi.mock("./components/SelectionToolbar", () => ({
  SelectionToolbar: () => <div>SelectionToolbar</div>,
}));

describe("App selection flow", () => {
  beforeEach(() => {
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:paper"),
      revokeObjectURL: vi.fn(),
    });
    fetchAppConfig.mockResolvedValue({
      hasApiKey: false,
      isReady: true,
      provider: "codex",
      providerOptions: ["codex", "deepseek", "sjtu", "openai", "custom"],
      canSwitchProviders: true,
      model: "gpt-5.4-mini",
      modelOptions: ["gpt-5.4-mini", "gpt-5.4", "gpt-5.3-codex-spark"],
      canSwitchModels: true,
      reasoningEffort: "low",
      reasoningEffortOptions: ["low", "medium", "high"],
      canSwitchReasoningEffort: true,
      questionActionLabel: "Ask ZhiJiao",
      maxSelectionChars: 8000,
      setupRequired: false,
      connectionLabel: "Local Codex · gpt-5.4-mini · low",
      notesReady: false,
      translationTrigger: "selection",
    });
    fetchCloudBalance.mockResolvedValue(null);
    fetchConnectionSettings.mockResolvedValue({
      activeProvider: "codex",
      cloud: {
        activationCode: "",
        baseUrl: "https://api.zhijiao-reader.com",
      },
      codex: {
        bin: "codex",
        model: "gpt-5.4-mini",
        reasoningEffort: "low",
      },
      deepseek: {
        apiKey: "",
        model: "deepseek-v4-flash",
        baseUrl: "https://api.deepseek.com",
        thinkingMode: "disabled",
      },
      sjtu: {
        apiKey: "",
        model: "deepseek-chat",
        baseUrl: "https://models.sjtu.edu.cn/api/v1",
      },
      openai: {
        apiKey: "",
        model: "gpt-5.4-mini",
        baseUrl: "https://api.openai.com/v1",
        reasoningEffort: "medium",
      },
      custom: {
        label: "Custom API",
        apiKey: "",
        model: "custom-model",
        baseUrl: "https://example.com/v1",
      },
      notes: {
        enabled: false,
        vaultPath: "",
        subdir: "知交摘录",
        includeTimestamp: true,
      },
      preferences: {
        translationTrigger: "selection",
      },
    });
    saveConnectionSettings.mockImplementation(async (settings) => ({
      hasApiKey: false,
      isReady: true,
      provider: settings.activeProvider,
      providerOptions: ["codex", "deepseek", "sjtu", "openai", "custom"],
      canSwitchProviders: true,
      model:
        settings.activeProvider === "deepseek"
          ? settings.deepseek.model
          : settings.activeProvider === "sjtu"
            ? settings.sjtu.model
            : "gpt-5.4-mini",
      modelOptions: ["gpt-5.4-mini", "gpt-5.4", "gpt-5.3-codex-spark"],
      canSwitchModels: true,
      reasoningEffort: "low",
      reasoningEffortOptions: ["low", "medium", "high"],
      canSwitchReasoningEffort: true,
      questionActionLabel: "Ask ZhiJiao",
      maxSelectionChars: 8000,
      setupRequired: false,
      connectionLabel:
        settings.activeProvider === "deepseek"
          ? `DeepSeek · ${settings.deepseek.model}`
          : settings.activeProvider === "sjtu"
            ? `SJTU API · ${settings.sjtu.model}`
          : "Local Codex · gpt-5.4-mini · low",
      notesReady: false,
      translationTrigger: "selection",
    }));
    testConnectionSettings.mockResolvedValue({
      ok: true,
      message: "Connection succeeded.",
    });
    appendNote.mockReset();
    streamTranslation.mockReset();
    streamTranslation.mockImplementation(async (_card, handlers) => {
      handlers.onDelta("译文");
      handlers.onDone();
    });
    streamAsk.mockReset();
  });

  it("opens PDFs handed over by the OS and refocuses one that is already open", async () => {
    fetchHighlights.mockResolvedValue([]);
    let pushPdf: ((pdf: OpenedPdf) => void) | null = null;
    const paper: OpenedPdf = { path: "/Users/me/paper.pdf", name: "paper.pdf", data: new Uint8Array([37, 80, 68, 70]) };
    vi.stubGlobal("desktopShell", {
      isElectron: true,
      takePendingPdfs: vi.fn().mockResolvedValue([paper]),
      onOpenPdf: (callback: (pdf: OpenedPdf) => void) => {
        pushPdf = callback;
        return () => undefined;
      },
    });

    render(<App />);
    // Arrived before the UI mounted (e.g. the app was launched by 「打开方式」).
    expect(await screen.findByRole("button", { name: "paper.pdf" })).toHaveAttribute("aria-pressed", "true");
    // Its real path came along, so existing highlights are read from the file.
    expect(fetchHighlights).toHaveBeenCalledWith("/Users/me/paper.pdf");

    // Arrives while running.
    act(() => pushPdf?.({ ...paper, path: "/Users/me/other.pdf", name: "other.pdf" }));
    expect(await screen.findByRole("button", { name: "other.pdf" })).toHaveAttribute("aria-pressed", "true");

    // Opening the first one again brings its tab back instead of duplicating it.
    act(() => pushPdf?.(paper));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "paper.pdf" })).toHaveAttribute("aria-pressed", "true"),
    );
    expect(screen.getAllByRole("button", { name: "paper.pdf" })).toHaveLength(1);
    vi.stubGlobal("desktopShell", undefined);
  });

  it("auto-translates the selection as soon as PdfPane reports a mouseup", async () => {
    render(<App />);

    expect(await screen.findByText("知交文献阅读")).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "Open PDF" }));
    fireEvent.click(await screen.findByRole("button", { name: "Mouseup selection" }));

    await waitFor(() => expect(streamTranslation).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("tab", { name: "论文导读" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "翻译与追问" })).toHaveAttribute("aria-selected", "true");
    // The finished translation carries its timing line.
    expect(await screen.findByText(/^首字 \d+\.\d 秒 · 完成 \d+\.\d 秒$/)).toBeInTheDocument();
  });

  it("right-clicking opens the highlight color menu without firing translation", async () => {
    render(<App />);

    expect(await screen.findByText("知交文献阅读")).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "Open PDF" }));
    fireEvent.click(await screen.findByRole("button", { name: "Right-click selection" }));

    // The right-click menu now shows highlight color swatches only — no
    // translate item (selection mode) and no Obsidian notes items.
    expect(await screen.findByRole("group", { name: "高亮颜色" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "高亮：黄色" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "翻译" })).not.toBeInTheDocument();
    expect(streamTranslation).not.toHaveBeenCalled();
  });

  it("opens the setup dialog automatically when configuration is required", async () => {
    fetchAppConfig.mockResolvedValueOnce({
      hasApiKey: false,
      isReady: false,
      provider: "codex",
      providerOptions: ["codex", "deepseek", "sjtu", "openai", "custom"],
      canSwitchProviders: true,
      model: "gpt-5.4-mini",
      modelOptions: ["gpt-5.4-mini"],
      canSwitchModels: true,
      reasoningEffort: "low",
      reasoningEffortOptions: ["low", "medium", "high"],
      canSwitchReasoningEffort: true,
      questionActionLabel: "Ask ZhiJiao",
      maxSelectionChars: 8000,
      setupRequired: true,
      connectionLabel: "Not connected",
      notesReady: false,
      translationTrigger: "selection",
    });

    render(<App />);

    expect(await screen.findByRole("dialog", { name: "连接设置" })).toBeInTheDocument();
  });

  it("tests and saves provider settings from the modal", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "设置" }));

    const providerSelect = await screen.findByRole("combobox", { name: "Connection provider" });
    fireEvent.change(providerSelect, { target: { value: "deepseek" } });

    fireEvent.change(screen.getByLabelText("Model name"), { target: { value: "deepseek-v4-flash" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "deepseek-key" } });

    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(testConnectionSettings).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "保存并关闭" }));

    await waitFor(() => expect(saveConnectionSettings).toHaveBeenCalledTimes(1));
    // The header chip now shows "DeepSeek" + the model's readable name.
    expect(screen.getByText("DeepSeek")).toBeInTheDocument();
    expect(screen.getByText("V4.1 Flash")).toBeInTheDocument();
  });

  it("shows DeepSeek model as a fixed select with v4-flash and v4-pro options", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "设置" }));

    const providerSelect = await screen.findByRole("combobox", { name: "Connection provider" });
    fireEvent.change(providerSelect, { target: { value: "deepseek" } });

    expect(await screen.findByRole("combobox", { name: "Model name" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "V4.1 Flash（推荐 · 1M 上下文）" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "V4 Pro（更强）" })).toBeInTheDocument();
    // A second dropdown lets the user toggle thinking mode independently.
    expect(screen.getByRole("combobox", { name: "DeepSeek thinking mode" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Model name" })).not.toBeInTheDocument();
  });

  it("shows codex model as a fixed select with three options", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "设置" }));

    expect(await screen.findByRole("combobox", { name: "Codex model" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "gpt-5.4-mini" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "gpt-5.4" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "gpt-5.3-codex-spark" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Codex model" })).not.toBeInTheDocument();
  });

  it("shows SJTU API as a first-class provider option", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "设置" }));

    const providerSelect = await screen.findByRole("combobox", { name: "Connection provider" });
    expect(screen.getByRole("option", { name: "SJTU API（交大 · 校内推荐 ★）" })).toBeInTheDocument();

    fireEvent.change(providerSelect, { target: { value: "sjtu" } });
    expect(await screen.findByDisplayValue("https://models.sjtu.edu.cn/api/v1")).toBeInTheDocument();
    expect(screen.getByText("上海交大师生免费获取方式")).toBeVisible();
    expect(screen.getByText(/更多阅读设置/).closest("details")).not.toHaveAttribute("open");
    expect(screen.getByLabelText("打开 PDF 后自动生成导读卡")).not.toBeChecked();
    // The models the SJTU API actually serves (checked against its /models).
    expect(screen.getByRole("option", { name: "V4 Flash（推荐）" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "V4 Flash · 深度思考（较慢）" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Qwen3.8（27B）" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "glm-5" })).not.toBeInTheDocument();
  });
});
