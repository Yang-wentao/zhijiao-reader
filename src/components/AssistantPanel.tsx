import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { AssistantPage, CloudBalance, PaperGuide, PassageCard as PassageCardType, ProviderName } from "../types";
import { IS_WEB_BUILD } from "../lib/appMode";
import { GuideCard } from "./GuideCard";
import { PassageCard } from "./PassageCard";
import { displayModelName } from "../lib/models";

type AssistantPanelProps = {
  page: AssistantPage;
  onPageChange: (page: AssistantPage) => void;
  scrollPositions?: Record<AssistantPage, number>;
  cards: PassageCardType[];
  provider: ProviderName;
  connectionLabel: string;
  model: string;
  // Present only when 知交订阅 is active and the gateway answered. Used purely
  // to show the gateway's real model name — quota lives in Settings, not here.
  cloudBalance: CloudBalance | null;
  isUpdatingModel: boolean;
  questionActionLabel: string;
  translationTrigger: "selection" | "menu";
  onOpenSettings: () => void;
  onAsk: (cardId: string, question: string) => void;
  onDismiss: (cardId: string) => void;
  onToggle: (cardId: string) => void;
  onRetry: (cardId: string) => void;
  onNotice: (message: string) => void;
  // 论文导读卡 for the active PDF. `canGenerateGuide` is false when no PDF is
  // open or the build doesn't support guides (desktop for now).
  guide?: PaperGuide | null;
  canGenerateGuide?: boolean;
  onGenerateGuide?: () => void;
  onGuideJump?: (pageNumber: number) => void;
  onGuideToggle?: () => void;
  onGuideClose?: () => void;
};

// Discrete levels (1..N) for the right-pane font + line-height. We use levels
// rather than raw px so future tweaks to the visual scale only touch this file.
const FONT_SIZE_LEVELS = [12, 13, 14, 15, 16, 17, 18, 20] as const;
const LINE_HEIGHT_LEVELS = [1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2.0, 2.1] as const;
const DEFAULT_FONT_LEVEL = 4; // 16px
const DEFAULT_LINE_LEVEL = 4; // 1.6
const FONT_LEVEL_STORAGE_KEY = "zhijiao-right-font-level";
const LINE_LEVEL_STORAGE_KEY = "zhijiao-right-line-level";
const TYPOGRAPHY_VERSION_KEY = "zhijiao-right-typography-version";
const SCROLL_TOP_THRESHOLD = 200;

export function AssistantPanel({
  page,
  onPageChange,
  scrollPositions,
  cards,
  provider,
  connectionLabel,
  model,
  cloudBalance,
  isUpdatingModel,
  questionActionLabel,
  translationTrigger,
  onOpenSettings,
  onAsk,
  onDismiss,
  onToggle,
  onRetry,
  onNotice,
  guide = null,
  canGenerateGuide = false,
  onGenerateGuide = () => {},
  onGuideJump = () => {},
  onGuideToggle = () => {},
  onGuideClose = () => {},
}: AssistantPanelProps) {
  const panelId = useId();
  const activePage = canGenerateGuide ? page : "reading";
  const guideRef = useRef<HTMLDivElement>(null);
  const readingRef = useRef<HTMLDivElement>(null);
  const visibleStack = activePage === "guide" ? guideRef : readingRef;
  const localScroll = useRef({ guide: 0, reading: 0 });
  const positions = scrollPositions ?? localScroll.current;
  const guideStarting = guide?.status === "extracting";
  const guideBusy = guideStarting || guide?.status === "streaming";
  const activeContent = activePage === "reading" ? cards.length : guideStarting;
  const [isScrolledDown, setIsScrolledDown] = useState(false);
  const [fontLevel, setFontLevel] = useState<number>(() =>
    readStoredLevel(FONT_LEVEL_STORAGE_KEY, FONT_SIZE_LEVELS.length, DEFAULT_FONT_LEVEL),
  );
  const [lineLevel, setLineLevel] = useState<number>(() =>
    readStoredLevel(LINE_LEVEL_STORAGE_KEY, LINE_HEIGHT_LEVELS.length, DEFAULT_LINE_LEVEL),
  );
  const [isTypoOpen, setIsTypoOpen] = useState(false);
  const typoRef = useRef<HTMLDivElement | null>(null);

  // Store each choice independently of changes made in other windows.
  useEffect(() => persistPreference(FONT_LEVEL_STORAGE_KEY, String(fontLevel)), [fontLevel]);
  useEffect(() => persistPreference(LINE_LEVEL_STORAGE_KEY, String(lineLevel)), [lineLevel]);
  useEffect(() => persistPreference(TYPOGRAPHY_VERSION_KEY, "2"), []);

  // Both pages stay mounted so toggling the guide never loses a question
  // being typed. Restore before paint, including when switching PDFs.
  useLayoutEffect(() => {
    const stack = visibleStack.current;
    if (!stack) return;
    stack.scrollTop = positions[activePage];
    setIsScrolledDown(stack.scrollTop > SCROLL_TOP_THRESHOLD);
    const rememberScroll = () => {
      if (stack.hidden) return;
      positions[activePage] = stack.scrollTop;
      setIsScrolledDown(stack.scrollTop > SCROLL_TOP_THRESHOLD);
    };
    stack.addEventListener("scroll", rememberScroll, { passive: true });
    return () => stack.removeEventListener("scroll", rememberScroll);
  }, [positions, activePage, visibleStack, activeContent]);

  // Close the typography popover when the user clicks anywhere outside of it.
  useEffect(() => {
    if (!isTypoOpen) return;
    function handleDocClick(event: MouseEvent) {
      if (typoRef.current && !typoRef.current.contains(event.target as Node)) {
        setIsTypoOpen(false);
      }
    }
    function handleEsc(event: KeyboardEvent) {
      if (event.key === "Escape") setIsTypoOpen(false);
    }
    window.addEventListener("mousedown", handleDocClick);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("mousedown", handleDocClick);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [isTypoOpen]);

  function changeTabWithKeyboard(event: React.KeyboardEvent<HTMLButtonElement>) {
    const otherPage = activePage === "guide" ? "reading" : "guide";
    let next: AssistantPage;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowRight": next = otherPage; break;
      case "Home": next = "guide"; break;
      case "End": next = "reading"; break;
      default: return;
    }
    event.preventDefault();
    onPageChange(next);
    document.getElementById(panelId + "-" + next)?.focus();
  }

  const fontPx = FONT_SIZE_LEVELS[Math.min(Math.max(fontLevel, 0), FONT_SIZE_LEVELS.length - 1)];
  const lineH = LINE_HEIGHT_LEVELS[Math.min(Math.max(lineLevel, 0), LINE_HEIGHT_LEVELS.length - 1)];

  return (
    <div
      className="assistant-panel"
      style={
        {
          "--right-font-size": `${fontPx}px`,
          "--right-line-height": String(lineH),
        } as React.CSSProperties
      }
    >
      <header className="assistant-header">
        <div className="assistant-summary-row assistant-summary-row-compact">
          <div className="assistant-title-group">
            <h1>知交文献阅读</h1>
          </div>
          <div className="assistant-header-actions">
            <div className="typography-control" ref={typoRef}>
              <button
                type="button"
                className="icon-button typography-trigger"
                onClick={() => setIsTypoOpen((open) => !open)}
                aria-haspopup="true"
                aria-expanded={isTypoOpen}
                aria-label="调整字号与行距"
                title="调整字号与行距"
              >
                Aa
              </button>
              {isTypoOpen ? (
                <div className="typography-popover" role="dialog" aria-label="排版">
                  <TypoRow
                    label="字号"
                    valueLabel={`${fontPx}px`}
                    onDecrement={() => setFontLevel((l) => Math.max(0, l - 1))}
                    onIncrement={() => setFontLevel((l) => Math.min(FONT_SIZE_LEVELS.length - 1, l + 1))}
                    canDecrement={fontLevel > 0}
                    canIncrement={fontLevel < FONT_SIZE_LEVELS.length - 1}
                    isDefault={fontLevel === DEFAULT_FONT_LEVEL}
                    onReset={() => setFontLevel(DEFAULT_FONT_LEVEL)}
                  />
                  <TypoRow
                    label="行距"
                    valueLabel={lineH.toFixed(2)}
                    onDecrement={() => setLineLevel((l) => Math.max(0, l - 1))}
                    onIncrement={() => setLineLevel((l) => Math.min(LINE_HEIGHT_LEVELS.length - 1, l + 1))}
                    canDecrement={lineLevel > 0}
                    canIncrement={lineLevel < LINE_HEIGHT_LEVELS.length - 1}
                    isDefault={lineLevel === DEFAULT_LINE_LEVEL}
                    onReset={() => setLineLevel(DEFAULT_LINE_LEVEL)}
                  />
                </div>
              ) : null}
            </div>
            <div
              className="model-chip-row model-chip-row-compact"
              aria-label={`当前连接：${formatProviderLabel(provider)} · ${chipValue(provider, model, cloudBalance)}`}
              // The full connection label (incl. reasoning effort) lives in the
              // hover tooltip so curious users can still see it without the
              // chip taking up two lines on a narrow right pane.
              title={connectionLabel}
            >
              <span className="model-provider">{formatProviderLabel(provider)}</span>
              <strong className="model-value">{chipValue(provider, model, cloudBalance)}</strong>
            </div>
            <button type="button" className="secondary-button" onClick={onOpenSettings} disabled={isUpdatingModel}>
              {IS_WEB_BUILD ? "API 设置" : "设置"}
            </button>
          </div>
        </div>
      </header>
      {canGenerateGuide && (
        <div className="assistant-tabs" role="tablist" aria-label="论文阅读">
          {(["guide", "reading"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              id={panelId + "-" + tab}
              role="tab"
              aria-controls={panelId + "-" + tab + "-panel"}
              aria-selected={activePage === tab}
              tabIndex={activePage === tab ? 0 : -1}
              onKeyDown={changeTabWithKeyboard}
              onClick={() => onPageChange(tab)}
            >
              {tab === "guide" ? "论文导读" : "翻译与追问"}
              {tab === "guide" && guideBusy && <span className="guide-busy" aria-hidden="true" title="正在生成导读" />}
              {tab === "reading" && cards.length > 0 && (
                <span className="translation-count" aria-hidden="true">{cards.length}</span>
              )}
            </button>
          ))}
        </div>
      )}
      {canGenerateGuide && (
        <div
          ref={guideRef}
          className="card-stack"
          id={panelId + "-guide-panel"}
          role="tabpanel"
          aria-labelledby={panelId + "-guide"}
          hidden={activePage !== "guide"}
          tabIndex={0}
        >
          {guide ? (
            <GuideCard
              guide={guide}
              onJumpToPage={onGuideJump}
              onRegenerate={onGenerateGuide}
              onToggle={onGuideToggle}
              onClose={onGuideClose}
              onNotice={onNotice}
            />
          ) : (
            <div className="assistant-placeholder">
              <h2>先看看论文讲了什么</h2>
              <p>梳理研究问题、方法与结论，点击章节页码回到原文。</p>
              <button type="button" className="primary-button guide-trigger" onClick={onGenerateGuide}>
                生成论文导读卡
              </button>
              <p className="guide-disclosure">
                生成导读会将文件名和提取的论文文字发送给当前模型。也可以直接在左侧选段翻译。
              </p>
            </div>
          )}
        </div>
      )}
      <div
        ref={readingRef}
        className="card-stack"
        id={panelId + "-reading-panel"}
        role={canGenerateGuide ? "tabpanel" : undefined}
        aria-labelledby={canGenerateGuide ? panelId + "-reading" : undefined}
        hidden={activePage !== "reading"}
        tabIndex={0}
      >
        {cards.length > 20 && (
          <div className="inline-warning">已经打开 20 张以上卡片，建议关闭旧的以保持流畅。</div>
        )}
        {cards.length === 0 && (
          <div className="assistant-placeholder">
            <h2>在左侧选取一段文字</h2>
            <p>
              {translationTrigger === "menu" ? "选中后右键选择「翻译」。" : "选中后自动翻译。"}
              对照原文核对公式，查看术语解析，还可以总结这段或继续追问。
            </p>
          </div>
        )}
        {cards.map((card) => (
          <PassageCard
            key={card.id}
            card={card}
            questionActionLabel={questionActionLabel}
            onAsk={onAsk}
            onDismiss={onDismiss}
            onToggle={onToggle}
            onRetry={onRetry}
            onNotice={onNotice}
          />
        ))}
      </div>
      {isScrolledDown && (
        <button
          type="button"
          className="scroll-to-top-fab"
          onClick={() => safeScrollToTop(visibleStack.current)}
          aria-label="回到顶部"
          title="回到顶部"
        >
          ↑
        </button>
      )}
    </div>
  );
}

type TypoRowProps = {
  label: string;
  valueLabel: string;
  canDecrement: boolean;
  canIncrement: boolean;
  isDefault: boolean;
  onDecrement: () => void;
  onIncrement: () => void;
  onReset: () => void;
};

function TypoRow({
  label,
  valueLabel,
  canDecrement,
  canIncrement,
  isDefault,
  onDecrement,
  onIncrement,
  onReset,
}: TypoRowProps) {
  return (
    <div className="typography-row">
      <span className="typography-row-label">{label}</span>
      <button
        type="button"
        className="icon-button typography-step"
        onClick={onDecrement}
        disabled={!canDecrement}
        aria-label={`减小${label}`}
      >
        −
      </button>
      <span className="typography-row-value" aria-live="polite">
        {valueLabel}
      </span>
      <button
        type="button"
        className="icon-button typography-step"
        onClick={onIncrement}
        disabled={!canIncrement}
        aria-label={`增大${label}`}
      >
        +
      </button>
      <button
        type="button"
        className="typography-reset"
        onClick={onReset}
        disabled={isDefault}
        aria-label={`重置${label}`}
        title="重置为默认"
      >
        默认
      </button>
    </div>
  );
}

function persistPreference(key: string, value: string) {
  try {
    safeLocalStorage()?.setItem(key, value);
  } catch {
    // Typography controls remain usable when storage is read-only.
  }
}

function readStoredLevel(key: string, length: number, fallback: number): number {
  const storage = safeLocalStorage();
  if (!storage) return fallback;
  // The old panel wrote 3/3 on mount even when neither control was touched.
  // Migrate that pair only once, so deliberately choosing it later still works.
  if (
    storage.getItem(TYPOGRAPHY_VERSION_KEY) === null &&
    storage.getItem(FONT_LEVEL_STORAGE_KEY) === "3" &&
    storage.getItem(LINE_LEVEL_STORAGE_KEY) === "3"
  ) return fallback;
  const raw = storage.getItem(key);
  if (raw == null) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(0, Math.floor(parsed)), length - 1);
}

// jsdom (used by vitest) doesn't implement Element.scrollTo, so guard the call
// to keep components renderable under the test runner.
function safeScrollToTop(el: HTMLElement | null) {
  if (!el) return;
  try {
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      el.scrollTop = 0;
    }
  } catch {
    // ignore — auto-scroll is a polish feature, never block render on it
  }
}

// Wrap window.localStorage so the component still renders in test environments
// where localStorage is stubbed or unavailable.
function safeLocalStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    if (typeof window.localStorage?.getItem !== "function") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function formatProviderLabel(provider: ProviderName) {
  if (provider === "cloud") {
    return "知交订阅";
  }
  if (provider === "deepseek") {
    return "DeepSeek";
  }
  if (provider === "sjtu") {
    return "SJTU API";
  }
  if (provider === "codex") {
    return "Local Codex";
  }
  if (provider === "custom") {
    return "Custom API";
  }
  return "OpenAI";
}

// What the header chip shows next to the provider name: always the model,
// by its readable name (lib/models.ts). For 知交订阅 the model is chosen
// server-side, so we prefer the name the gateway reports.
function chipValue(provider: ProviderName, model: string, balance: CloudBalance | null) {
  return displayModelName(provider, (provider === "cloud" && balance?.model) || model);
}
