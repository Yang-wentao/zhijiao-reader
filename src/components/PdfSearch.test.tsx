import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PdfSearch } from "./PdfSearch";

describe("PDF search", () => {
  it("keeps the search open, advances through matches and clears highlights on exit", async () => {
    const plugin = {
      highlight: vi.fn().mockResolvedValue([{}, {}]),
      jumpToMatch: vi.fn(),
      clearHighlights: vi.fn(),
    };
    const onClose = vi.fn();
    const { unmount } = render(<PdfSearch plugin={plugin} onClose={onClose} />);
    const input = screen.getByPlaceholderText("输入关键词并回车搜索");
    fireEvent.change(input, { target: { value: "DeepSeek" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(plugin.highlight).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("1 / 2")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(plugin.jumpToMatch).toHaveBeenCalledWith(2);
    expect(plugin.highlight).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("上一个"));
    expect(plugin.jumpToMatch).toHaveBeenLastCalledWith(1);
    fireEvent.click(screen.getByText("区分大小写"));
    fireEvent.click(screen.getByText("全词匹配"));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("1 / 2")).toBeInTheDocument();
    expect(plugin.highlight).toHaveBeenLastCalledWith({ keyword: "DeepSeek", matchCase: true, wholeWords: true });
    fireEvent.click(screen.getByText("关闭"));
    expect(onClose).toHaveBeenCalledOnce();
    plugin.clearHighlights.mockClear();
    unmount();
    expect(plugin.clearHighlights).toHaveBeenCalledOnce();
  });
});
