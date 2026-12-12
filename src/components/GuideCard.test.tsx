import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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

describe("AssistantPanel guide button", () => {
  const baseProps = {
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

  it("shows 生成论文导读卡 when a PDF is open and calls back on click", () => {
    const onGenerateGuide = vi.fn();
    render(<AssistantPanel {...baseProps} canGenerateGuide onGenerateGuide={onGenerateGuide} />);
    fireEvent.click(screen.getByRole("button", { name: "生成论文导读卡" }));
    expect(onGenerateGuide).toHaveBeenCalled();
  });

  it("hides the button when guides are unavailable", () => {
    render(<AssistantPanel {...baseProps} />);
    expect(screen.queryByRole("button", { name: "生成论文导读卡" })).toBeNull();
  });

  it("pins the guide card above passage cards", () => {
    render(<AssistantPanel {...baseProps} canGenerateGuide guide={doneGuide} />);
    expect(screen.getByRole("article", { name: "论文导读卡" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "论文导读" })).toBeInTheDocument();
  });
});
