import { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { linkifyPageRefs, pageFromHref } from "../lib/paperText";
import { formatTiming } from "../state/cards";
import type { PaperGuide } from "../types";
import { copyWithFallback, normalizeMathMarkdown } from "./PassageCard";

type GuideCardProps = {
  guide: PaperGuide;
  onJumpToPage: (pageNumber: number) => void;
  onRegenerate: () => void;
  onToggle: () => void;
  onClose: () => void;
  onNotice: (message: string) => void;
};

// 论文导读卡: pinned above the passage cards in the right pane. Page
// citations like [p.5] in the model's answer become buttons that scroll the
// PDF on the left to that page.
export function GuideCard({ guide, onJumpToPage, onRegenerate, onToggle, onClose, onNotice }: GuideCardProps) {
  const isBusy = guide.status === "extracting" || guide.status === "streaming";
  const markdown = useMemo(
    () => linkifyPageRefs(normalizeMathMarkdown(guide.text), guide.pageCount),
    [guide.text, guide.pageCount],
  );

  async function handleCopy() {
    if (!guide.text) {
      onNotice("导读卡还没有生成内容。");
      return;
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(guide.text);
      } else {
        copyWithFallback(guide.text);
      }
      onNotice("已复制导读卡。");
    } catch {
      onNotice("复制失败，请检查剪贴板权限。");
    }
  }

  const meta: string[] = [];
  if (guide.pageCount > 0) meta.push(`共 ${guide.pageCount} 页`);
  if (guide.fromCache) meta.push("已保存的导读");
  else if (guide.timing) meta.push(formatTiming(guide.timing));

  return (
    <article className={`passage-card guide-card ${guide.collapsed ? "collapsed" : ""}`} aria-label="论文导读卡">
      <header className="card-header">
        <div className="card-header-meta">
          <div className="card-eyebrow guide-eyebrow">
            <span>论文导读</span>
            {meta.length > 0 ? <span>{meta.join(" · ")}</span> : null}
          </div>
          {!guide.collapsed ? (
            <div className="card-inline-actions">
              <button type="button" className="link-action" onClick={() => void handleCopy()} disabled={isBusy}>
                复制导读
              </button>
              <span className="link-action-divider" aria-hidden="true">·</span>
              <button type="button" className="link-action" onClick={onRegenerate} disabled={isBusy}>
                重新生成
              </button>
            </div>
          ) : null}
        </div>
        <div className="card-header-actions">
          <button
            type="button"
            className="card-icon-button"
            onClick={onToggle}
            aria-label={guide.collapsed ? "展开导读卡" : "收起导读卡"}
            title={guide.collapsed ? "展开" : "收起"}
          >
            {guide.collapsed ? "+" : "−"}
          </button>
          <button type="button" className="card-icon-button" onClick={onClose} aria-label="关闭导读卡" title="关闭">
            ×
          </button>
        </div>
      </header>
      {!guide.collapsed ? (
        <div className="guide-body">
          {guide.status === "extracting" ? <p className="guide-status">{guide.pageCount ? "正在读取论文文字…" : "正在加载 PDF，完成后将自动生成导读…"}</p> : null}
          {guide.status === "streaming" && !guide.text ? (
            <p className="guide-status">正在梳理研究问题、方法和章节导航…</p>
          ) : null}
          {guide.text ? (
            <div className="guide-markdown">
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkMath]}
                rehypePlugins={[rehypeKatex]}
                components={{
                  a: ({ href, children }) => {
                    const page = pageFromHref(href);
                    if (page == null) return <span>{children}</span>;
                    return (
                      <button
                        type="button"
                        className="guide-page-link"
                        onClick={() => onJumpToPage(page)}
                        title={`跳到第 ${page} 页`}
                      >
                        {children}
                      </button>
                    );
                  },
                }}
              >
                {markdown}
              </ReactMarkdown>
            </div>
          ) : null}
          {guide.status === "done" && guide.truncated ? (
            <p className="guide-footnote">论文较长，部分页面只读了开头，细节请以原文为准。</p>
          ) : null}
          {guide.status === "error" ? (
            <div className="guide-error">
              <p>{guide.error ?? "生成失败，请重试。"}</p>
              <button type="button" className="secondary-button" onClick={onRegenerate}>
                重试
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
