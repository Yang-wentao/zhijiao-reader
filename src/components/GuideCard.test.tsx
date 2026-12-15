import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createCard } from "../state/cards";
import { GuideCard } from "./GuideCard";
import { AssistantPanel } from "./AssistantPanel";
import type { PaperGuide } from "../types";

const doneGuide: PaperGuide = {
  status: "done",
  text: "## 一句话概括\n本文提出 BLADE 设计。\n\n## 章节导航\n- [p.3] 1 Introduction —— 背景",
  error: null,
  pageCount: 10,
  truncated: false,
  timing: { firstTokenMs: 1200, totalMs: 15000 },
  collapsed: false,
  fromCache: false,
};

function renderCard(guide: PaperGuide, overrides: Partial<Parameters<typeof GuideCard>[0]> = {}) {
  const props = {
    guide,
    onJumpToPage: vi.fn(),
    onRegenerate: vi.fn(),
    onToggle: vi.fn(),
    onClose: vi.fn(),
    onNotice: vi.fn(),
    ...overrides,
  };
  render(<GuideCard {...props} />);
  return props;
}

describe("GuideCard", () => {
  it("renders sections and turns page citations into jump buttons", () => {
    const props = renderCard(doneGuide);
    expect(screen.getByRole("heading", { name: "一句话概括" })).toBeInTheDocument();
    expect(screen.getByText(/首字 1.2 秒/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "第 3 页" }));
    expect(props.onJumpToPage).toHaveBeenCalledWith(3);
  });

  it("shows progress while streaming and a retry on error", () => {
    renderCard({ ...doneGuide, status: "streaming", text: "" });
    expect(screen.getByText(/正在梳理研究问题/)).toBeInTheDocument();
  });

  it("offers a retry when generation failed", () => {
    const props = renderCard({ ...doneGuide, status: "error", text: "", error: "本月额度已用完" });
    expect(screen.getByText("本月额度已用完")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(props.onRegenerate).toHaveBeenCalled();
  });
});

describe("AssistantPanel reading tabs", () => {
  const baseProps = {
    page: "guide" as const,
    onPageChange: vi.fn(),
    cards: [],
    provider: "cloud" as const,
    connectionLabel: "",
    model: "deepseek-v4-flash",
    cloudBalance: null,
    isUpdatingModel: false,
    questionActionLabel: "追问",
    translationTrigger: "selection" as const,
    onOpenSettings: vi.fn(),
    onAsk: vi.fn(),
    onDismiss: vi.fn(),
    onToggle: vi.fn(),
    onRetry: vi.fn(),
    onNotice: vi.fn(),
  };

  it("upgrades only the old default pair once and respects later custom choices", () => {
    const fontKey = "zhijiao-right-font-level";
    const lineKey = "zhijiao-right-line-level";
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    const check = (font: string, line: string) => {
      const view = render(<AssistantPanel {...baseProps} />);
      fireEvent.click(screen.getByLabelText("调整字号与行距"));
      expect(screen.getByText(font)).toBeVisible();
      expect(screen.getByText(line)).toBeVisible();
      return view;
    };
    try {
      check("16px", "1.60").unmount();
      values.clear();
      localStorage.setItem(fontKey, "3");
      localStorage.setItem(lineKey, "3");
      const upgraded = check("16px", "1.60");
      fireEvent.click(screen.getByLabelText("减小字号"));
      fireEvent.click(screen.getByLabelText("减小行距"));
      upgraded.unmount();
      check("15px", "1.50").unmount();
      values.clear();
      localStorage.setItem(fontKey, "3");
      localStorage.setItem(lineKey, "6");
      check("15px", "1.80");
      fireEvent.click(screen.getByLabelText("重置字号"));
      fireEvent.click(screen.getByLabelText("重置行距"));
      expect(screen.getByText("16px")).toBeVisible();
      expect(screen.getByText("1.60")).toBeVisible();
      // Another open window has since changed the user's line spacing.
      values.set(lineKey, "5");
      fireEvent.click(screen.getByLabelText("增大字号"));
      expect(values.get(lineKey)).toBe("5");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows 生成论文导读卡 when a PDF is open and calls back on click", () => {
    const onGenerateGuide = vi.fn();
    render(<AssistantPanel {...baseProps} canGenerateGuide onGenerateGuide={onGenerateGuide} />);
    fireEvent.click(screen.getByRole("button", { name: "生成论文导读卡" }));
    expect(onGenerateGuide).toHaveBeenCalled();
  });

  it("hides the button when guides are unavailable", () => {
    render(<AssistantPanel {...baseProps} />);
    expect(screen.queryByRole("button", { name: "生成论文导读卡" })).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("keeps guide and translation scroll positions separate, including unsent questions", () => {
    const card = createCard("Selected paragraph", 3, "translate");
    const props = { ...baseProps, canGenerateGuide: true, guide: doneGuide, cards: [card] };
    const { rerender } = render(<AssistantPanel {...props} />);
    const guide = screen.getByRole("tabpanel", { name: "论文导读" });
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.scroll(guide, { target: { scrollTop: 350 } });
    fireEvent.click(screen.getByRole("tab", { name: "翻译与追问" }));
    expect(props.onPageChange).toHaveBeenCalledWith("reading");
    rerender(<AssistantPanel {...props} page="reading" />);
    expect(screen.queryByRole("article", { name: "论文导读卡" })).toBeNull();
    const reading = screen.getByRole("tabpanel", { name: "翻译与追问" });
    expect(reading.scrollTop).toBe(0);
    fireEvent.scroll(reading, { target: { scrollTop: 220 } });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "这个符号是什么意思？" } });
    rerender(<AssistantPanel {...props} />);
    expect(guide.scrollTop).toBe(350);
    rerender(<AssistantPanel {...props} page="reading" />);
    expect(reading.scrollTop).toBe(220);
    expect(screen.getByRole("textbox")).toHaveValue("这个符号是什么意思？");
  });
});
