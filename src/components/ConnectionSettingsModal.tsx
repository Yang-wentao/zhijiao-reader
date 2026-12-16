import { useEffect, useMemo, useRef, useState } from "react";
import { IS_WEB_BUILD } from "../lib/appMode";
import { DEEPSEEK_MODEL_OPTIONS, SJTU_MODEL_OPTIONS } from "../lib/models";
import { formatExpiry, webFetchPublicCode, type PublicTrialCode } from "../lib/webApi";
import type { ConnectionSettings } from "../types";

type ConnectionSettingsModalProps = {
  isOpen: boolean;
  settings: ConnectionSettings | null;
  isSaving: boolean;
  isTesting: boolean;
  testResult: string | null;
  onClose: () => void;
  onChange: (settings: ConnectionSettings) => void;
  firstSetup?: boolean;
  testFailed?: boolean;
  demoAfterSave?: boolean;
  onSave: (reason?: "close") => void;
  onTest: () => void;
};

// Grouped so the hosted option reads as the easy default, and the
// bring-your-own-key providers stay one click away rather than hidden.
const WEB_PROVIDER_GROUPS = [
  {
    label: "体验码",
    options: [{ value: "cloud", label: "知交订阅（推荐 · 无需申请 API）" }],
  },
  {
    label: "自带 API Key",
    options: [
      { value: "sjtu", label: "SJTU API（交大 · 校内推荐 ★）" },
      { value: "deepseek", label: "DeepSeek" },
      { value: "custom", label: "自定义 API（OpenAI 兼容）" },
    ],
  },
] as const;

const PROVIDER_GROUPS = IS_WEB_BUILD ? WEB_PROVIDER_GROUPS : [
  ...WEB_PROVIDER_GROUPS,
  { label: "更多连接", options: [
    { value: "openai", label: "OpenAI" },
    { value: "codex", label: "Local Codex" },
  ] },
];

const CODEX_MODEL_OPTIONS = ["gpt-5.4-mini", "gpt-5.4", "gpt-5.3-codex-spark"] as const;
const DEEPSEEK_THINKING_OPTIONS = [
  { value: "disabled", label: "非思考（更快）" },
  { value: "enabled", label: "深度思考（更细）" },
] as const;
const OPENAI_MODEL_OPTIONS = [
  { value: "gpt-5.5", label: "gpt-5.5（最强）" },
  { value: "gpt-5.4", label: "gpt-5.4（平衡）" },
  { value: "gpt-5.3-codex-spark", label: "gpt-5.3-codex-spark（快速）" },
] as const;
const OPENAI_REASONING_OPTIONS = [
  { value: "low", label: "低（最快）" },
  { value: "medium", label: "中（平台默认）" },
  { value: "high", label: "高（最慢但更细致）" },
] as const;

function isOpenAIReasoningModel(model: string): boolean {
  const lower = model.toLowerCase();
  return (
    lower.startsWith("gpt-5") ||
    lower.startsWith("o1") ||
    lower.startsWith("o3") ||
    lower.startsWith("o4")
  );
}

export function ConnectionSettingsModal(props: ConnectionSettingsModalProps) {
  if (!props.isOpen || !props.settings) return null;
  return <SettingsDialog {...props} settings={props.settings} />;
}

// Opening a new dialog establishes a fresh baseline for close protection.
function SettingsDialog({
  settings,
  isSaving,
  isTesting,
  testResult,
  firstSetup,
  testFailed,
  demoAfterSave,
  onClose,
  onChange,
  onSave,
  onTest,
}: ConnectionSettingsModalProps & { settings: ConnectionSettings }) {
  const activeProvider = settings.activeProvider;
  const initial = useRef(settings);
  const dialogRef = useRef<HTMLElement>(null);
  const changed = settings !== initial.current;
  const [closeRequested, setCloseRequested] = useState(false);
  const credential = activeProvider === "cloud" ? settings.cloud.activationCode
    : activeProvider === "codex" ? settings.codex.bin : settings[activeProvider].apiKey;
  const incomplete = !credential.trim() || (activeProvider === "custom" &&
    (!settings.custom.baseUrl.trim() || !settings.custom.model.trim()));

  const blocked = firstSetup && (incomplete || isTesting || testFailed);
  let status = testResult;
  if (demoAfterSave && !testFailed && (!testResult || activeProvider === "sjtu")) {
    status = (testResult ? "连接成功，" : "") + "保存后将打开示例论文并生成导读卡。";
  }
  if (closeRequested && incomplete) status = "配置还没填完，请补充后保存，或放弃修改。";

  function requestClose() {
    if (isSaving) return;
    if (!changed || JSON.stringify(settings) === JSON.stringify(initial.current)) onClose();
    else {
      setCloseRequested(true);
      if (!incomplete && !blocked) onSave("close");
    }
  }

  useEffect(() => {
    const previous = document.activeElement;
    dialogRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, []);

  // The gateway may be offering a 公开试用码 right now. Asked
  // again on every opening so an expired or used-up batch disappears.
  const [publicCode, setPublicCode] = useState<PublicTrialCode | null>(null);
  useEffect(() => {
    if (activeProvider !== "cloud") {
      return;
    }
    setPublicCode(null);
    let cancelled = false;
    void webFetchPublicCode(IS_WEB_BUILD ? "/v1/public-code" : "/api/cloud/public-code").then((result) => {
      if (!cancelled) {
        setPublicCode(result);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeProvider]);

  const currentSection = useMemo(() => {
    // 知交订阅：activation code is the only required field. Base URL is exposed
    // for self-hosters but hidden behind a details toggle so the common path
    // stays a single input.
    if (activeProvider === "cloud") {
      return (
        <>
          <label className="settings-field settings-field-wide">
            <span>订阅码</span>
            <input
              aria-label="Subscription code"
              placeholder="ZJ-XXXX-XXXX-XXXX"
              value={settings.cloud.activationCode}
              onChange={(event) =>
                onChange({
                  ...settings,
                  cloud: {
                    ...settings.cloud,
                    activationCode: event.target.value.trim(),
                    ...(IS_WEB_BUILD ? { publicTrial: false } : {}),
                  },
                })
              }
            />
          </label>
          <div className="settings-field settings-field-wide">
            {publicCode ? (
              <div className="settings-public-code">
                <p className="settings-public-code-title">今日公开试用码</p>
                <div className="settings-public-code-row">
                  <code>{publicCode.code}</code>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={settings.cloud.activationCode === publicCode.code}
                    onClick={() =>
                      onChange({
                        ...settings,
                        cloud: { ...settings.cloud, activationCode: publicCode.code, ...(IS_WEB_BUILD ? { publicTrial: true } : {}) },
                      })
                    }
                  >
                    {settings.cloud.activationCode === publicCode.code ? "已填入" : "一键填入"}
                  </button>
                </div>
                <p>
                  {publicCode.expiresAt ? `有效至 ${formatExpiry(publicCode.expiresAt)}，` : ""}
                  额度共享。填入后点「保存并关闭」。
                </p>
              </div>
            ) : null}
            <p className="settings-section-hint">
              填入体验码后可使用 DeepSeek，点「测试连接」查看剩余额度。
            </p>
            {IS_WEB_BUILD ? null : (
              // The web build always talks to its own origin, so the base URL
              // knob only exists on the desktop (for self-hosters).
              <details className="settings-advanced">
                <summary>高级：服务地址</summary>
                <input
                  aria-label="Cloud base URL"
                  value={settings.cloud.baseUrl}
                  onChange={(event) =>
                    onChange({
                      ...settings,
                      cloud: {
                        ...settings.cloud,
                        baseUrl: event.target.value,
                      },
                    })
                  }
                />
              </details>
            )}
          </div>
        </>
      );
    }

    if (activeProvider === "codex") {
      return (
        <>
          <label className="settings-field settings-field-wide">
            <span>Codex 可执行文件</span>
            <input
              aria-label="Codex binary"
              value={settings.codex.bin}
              onChange={(event) =>
                onChange({
                  ...settings,
                  codex: {
                    ...settings.codex,
                    bin: event.target.value,
                  },
                })
              }
            />
          </label>
          <label className="settings-field">
            <span>模型</span>
            <select
              aria-label="Codex model"
              value={settings.codex.model}
              onChange={(event) =>
                onChange({
                  ...settings,
                  codex: {
                    ...settings.codex,
                    model: event.target.value,
                  },
                })
              }
            >
              {CODEX_MODEL_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          <label className="settings-field">
            <span>推理强度</span>
            <select
              aria-label="Reasoning"
              value={settings.codex.reasoningEffort}
              onChange={(event) =>
                onChange({
                  ...settings,
                  codex: {
                    ...settings.codex,
                    reasoningEffort: event.target.value as "low" | "medium" | "high",
                  },
                })
              }
            >
              <option value="low">低（最快）</option>
              <option value="medium">中</option>
              <option value="high">高（最慢但更细致）</option>
            </select>
          </label>
        </>
      );
    }

    const target =
      activeProvider === "deepseek"
        ? settings.deepseek
        : activeProvider === "sjtu"
          ? settings.sjtu
          : activeProvider === "custom"
            ? settings.custom
            : settings.openai;

    return (
      <>
        {activeProvider === "custom" ? (
          <label className="settings-field">
            <span>服务名称</span>
            <input
              aria-label="Provider label"
              value={settings.custom.label}
              onChange={(event) =>
                onChange({
                  ...settings,
                  custom: {
                    ...settings.custom,
                    label: event.target.value,
                  },
                })
              }
            />
          </label>
        ) : null}
        {IS_WEB_BUILD && activeProvider !== "custom" ? null : (
          <label className={`settings-field ${activeProvider === "custom" || activeProvider === "sjtu" ? "" : "settings-field-wide"}`.trim()}>
            <span>Base URL</span>
            <input
              aria-label="Base URL"
              placeholder="https://example.org/v1"
              value={target.baseUrl}
              onChange={(event) => {
                const nextValue = event.target.value;
                onChange({
                  ...settings,
                  [activeProvider]: {
                    ...target,
                    baseUrl: nextValue,
                  },
                });
              }}
            />
          </label>
        )}
        {activeProvider === "deepseek" ? (
          <>
            <label className="settings-field">
              <span>模型</span>
              <select
                aria-label="Model name"
                value={target.model}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  onChange({
                    ...settings,
                    deepseek: {
                      ...settings.deepseek,
                      model: nextValue,
                    },
                  });
                }}
              >
                {DEEPSEEK_MODEL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="settings-field">
              <span>思考模式</span>
              <select
                aria-label="DeepSeek thinking mode"
                value={settings.deepseek.thinkingMode}
                onChange={(event) =>
                  onChange({
                    ...settings,
                    deepseek: {
                      ...settings.deepseek,
                      thinkingMode: event.target.value as "enabled" | "disabled",
                    },
                  })
                }
              >
                {DEEPSEEK_THINKING_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : activeProvider === "sjtu" ? (
          <label className={IS_WEB_BUILD ? "settings-field settings-field-wide" : "settings-field"}>
            <span>模型</span>
            <select
              aria-label="Model name"
              value={target.model}
              onChange={(event) => {
                const nextValue = event.target.value;
                onChange({
                  ...settings,
                  [activeProvider]: {
                    ...target,
                    model: nextValue,
                  },
                });
              }}
            >
              {/* A model saved before the list changed (e.g. glm-5) stays
                  visible instead of the dropdown going blank. */}
              {!SJTU_MODEL_OPTIONS.some((option) => option.value === target.model) ? (
                <option value={target.model}>{target.model}（已不在交大列表中）</option>
              ) : null}
              {SJTU_MODEL_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : activeProvider === "openai" ? (
          <>
            <label className="settings-field">
              <span>模型</span>
              <select
                aria-label="Model name"
                value={settings.openai.model}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  onChange({
                    ...settings,
                    openai: {
                      ...settings.openai,
                      model: nextValue,
                    },
                  });
                }}
              >
                {/* If the user has a saved value that isn't in the curated list
                    (e.g. legacy "gpt-4o"), surface it so the dropdown still
                    reflects current state instead of going blank. */}
                {!OPENAI_MODEL_OPTIONS.some((option) => option.value === settings.openai.model) ? (
                  <option value={settings.openai.model}>{settings.openai.model}（自定义）</option>
                ) : null}
                {OPENAI_MODEL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {isOpenAIReasoningModel(settings.openai.model) ? (
              <label className="settings-field">
                <span>推理强度</span>
                <select
                  aria-label="OpenAI reasoning effort"
                  value={settings.openai.reasoningEffort}
                  onChange={(event) =>
                    onChange({
                      ...settings,
                      openai: {
                        ...settings.openai,
                        reasoningEffort: event.target.value as "low" | "medium" | "high",
                      },
                    })
                  }
                >
                  {OPENAI_REASONING_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </>
        ) : (
          // The only remaining provider in this branch is "custom" — deepseek,
          // sjtu, and openai all have their own dedicated UI above.
          <label className="settings-field">
            <span>模型</span>
            <input
              aria-label="Model name"
              value={settings.custom.model}
              onChange={(event) => {
                const nextValue = event.target.value;
                onChange({
                  ...settings,
                  custom: {
                    ...settings.custom,
                    model: nextValue,
                  },
                });
              }}
            />
          </label>
        )}
        <label className="settings-field settings-field-wide">
          <span>API Key</span>
          <input
            aria-label="API key"
            type="password"
            value={target.apiKey}
            onChange={(event) => {
              const nextValue = event.target.value;
              onChange({
                ...settings,
                [activeProvider]: {
                  ...target,
                  apiKey: nextValue,
                },
              });
            }}
          />
        </label>
        {(IS_WEB_BUILD || activeProvider === "sjtu") && (
          <div className="settings-field settings-field-wide">
            {activeProvider === "sjtu" && (
              <aside className="settings-campus-guide">
                <div>
                  <strong>上海交大师生免费获取方式</strong>
                  <a href="https://apps.hpc.sjtu.edu.cn/posts/claw-guide-sjtu-api"
                    target="_blank" rel="noopener noreferrer">申请说明 ↗</a>
                </div>
                <p>在「交我办」搜索「致远一号」，申请个人 API Key，每周享校内免费 Token 额度。填入上方后，点击「测试连接」，成功后再保存。</p>
              </aside>
            )}
            {IS_WEB_BUILD && <p className="settings-section-hint">
              API Key 只存于本浏览器。请求直连
              {activeProvider === "custom" ? "你配置的服务" : activeProvider === "sjtu" ? "交大 SJTU API" : " DeepSeek"}
              ，不经过知交的服务器。
              {activeProvider === "custom" && "服务需支持 Chat Completions 流式回答和浏览器跨域访问（CORS）。"}
            </p>}
          </div>
        )}
      </>
    );
  }, [activeProvider, onChange, publicCode, settings]);

  const triggerField = (
    <label className="settings-field settings-field-wide">
      <span>翻译触发方式</span>
      <select
        aria-label="Translation trigger"
        value={settings.preferences.translationTrigger}
        onChange={(event) =>
          onChange({
            ...settings,
            preferences: {
              ...settings.preferences,
              translationTrigger: event.target.value as "selection" | "menu",
            },
          })
        }
      >
        <option value="selection">选中文字 → 自动翻译（推荐）</option>
        <option value="menu">必须右键 → 翻译（不会自动）</option>
      </select>
    </label>
  );

  return (
    <div className="settings-modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <section
        className={`settings-modal ${IS_WEB_BUILD ? "is-web" : ""}`.trim()}
        ref={dialogRef}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            requestClose();
          }
          if (event.key === "Tab") {
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
              "button:enabled, input:enabled, select:enabled, summary, a[href]",
            )).filter((el) => el.getClientRects().length);
            const first = items[0], last = items[items.length - 1];
            if (event.shiftKey && (event.target === first || event.target === event.currentTarget)) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && event.target === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
        role="dialog"
        aria-modal="true"
        aria-label="连接设置"
      >
        <header className="settings-modal-header">
          <h2>{IS_WEB_BUILD ? "API 设置" : "设置"}</h2>
          <button type="button" className="secondary-button" onClick={requestClose} disabled={isSaving}>
            关闭
          </button>
        </header>

        <div className="settings-modal-body" inert={isSaving}>
          <div className="settings-grid">
            <div className="settings-field settings-field-wide">
              <div className="settings-provider-label">
                <label htmlFor="connection-provider">{IS_WEB_BUILD ? "API 服务提供方" : "服务提供方"}</label>
                {IS_WEB_BUILD && (activeProvider === "cloud" || activeProvider === "sjtu") && (
                  <button type="button" className="link-action"
                    onClick={() => onChange({ ...settings, activeProvider: activeProvider === "cloud" ? "sjtu" : "cloud" })}>
                    {activeProvider === "cloud" ? "切换至 SJTU API" : "切换至知交订阅"}
                  </button>
                )}
              </div>
              <select
                id="connection-provider"
                aria-label="Connection provider"
                value={settings.activeProvider}
                onChange={(event) =>
                  onChange({
                    ...settings,
                    activeProvider: event.target.value as ConnectionSettings["activeProvider"],
                  })
                }
              >
                {PROVIDER_GROUPS.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
            {currentSection}
          </div>

          <details className="settings-reading">
            <summary>更多阅读设置 <span aria-hidden="true">▸</span></summary>
            {triggerField}
            <div className="settings-auto-guide">
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  checked={settings.preferences.autoGuide === true}
                  onChange={(event) => onChange({
                    ...settings,
                    preferences: { ...settings.preferences, autoGuide: event.target.checked },
                  })}
                />
                打开 PDF 后自动生成导读卡
              </label>
              <p className="settings-section-hint">
                开启后，新打开的论文加载完成时会将文件名和提取的文字发送给当前模型，并消耗额度。已有导读时优先读取缓存。
              </p>
            </div>
          </details>

          {!IS_WEB_BUILD && (
            <details className="settings-reading">
              <summary>批注与 Obsidian 笔记 <span aria-hidden="true">▸</span></summary>
              <div className="settings-grid settings-notes-grid">
                <div className="settings-section-header">
                  <p className="panel-kicker">PDF 批注</p>
                  <p className="settings-section-hint">
                    添加批注时使用的作者名，会显示在批注卡片上并写入 PDF 文件（WPS / Adobe 可见）。默认使用电脑用户名。
                  </p>
                </div>
                <label className="settings-field settings-field-wide">
                  <span>批注作者</span>
                  <input
                    aria-label="Annotation author"
                    placeholder="你的名字"
                    value={settings.annotations?.author ?? ""}
                    onChange={(event) =>
                      onChange({
                        ...settings,
                        annotations: {
                          ...settings.annotations,
                          author: event.target.value,
                        },
                      })
                    }
                  />
                </label>
              </div>
              <div className="settings-grid settings-notes-grid">
                <div className="settings-section-header">
                  <div className="settings-section-title-row">
                    <p className="panel-kicker">Obsidian 笔记</p>
                    <label className="settings-toggle">
                      <input
                        type="checkbox"
                        aria-label="Enable Obsidian notes"
                        checked={settings.notes.enabled}
                        onChange={(event) =>
                          onChange({
                            ...settings,
                            notes: {
                              ...settings.notes,
                              enabled: event.target.checked,
                            },
                          })
                        }
                      />
                      <span>{settings.notes.enabled ? "已启用" : "未启用"}</span>
                    </label>
                  </div>
                  <p className="settings-section-hint">
                    {settings.notes.enabled
                      ? "在 PDF 选区上右键可将原文（可选含译文）追加到 vault 内的 markdown 文件。跨设备同步由 Obsidian 自身负责。"
                      : "默认关闭。如需把选中的段落保存进 Obsidian vault，请勾选启用并填写下方路径。"}
                  </p>
                </div>
                {settings.notes.enabled ? (
                  <>
                    <label className="settings-field settings-field-wide">
                      <span>Vault 绝对路径</span>
                      <input
                        aria-label="Obsidian vault path"
                        placeholder="/Users/you/Documents/ObsidianVault"
                        value={settings.notes.vaultPath}
                        onChange={(event) =>
                          onChange({
                            ...settings,
                            notes: {
                              ...settings.notes,
                              vaultPath: event.target.value,
                            },
                          })
                        }
                      />
                    </label>
                    <label className="settings-field">
                      <span>子目录</span>
                      <input
                        aria-label="Obsidian notes subdir"
                        value={settings.notes.subdir}
                        onChange={(event) =>
                          onChange({
                            ...settings,
                            notes: {
                              ...settings.notes,
                              subdir: event.target.value,
                            },
                          })
                        }
                      />
                    </label>
                    <label className="settings-field settings-field-checkbox">
                      <input
                        type="checkbox"
                        aria-label="Include timestamp"
                        checked={settings.notes.includeTimestamp}
                        onChange={(event) =>
                          onChange({
                            ...settings,
                            notes: {
                              ...settings.notes,
                              includeTimestamp: event.target.checked,
                            },
                          })
                        }
                      />
                      <span>包含时间戳</span>
                    </label>
                  </>
                ) : null}
              </div>
            </details>
          )}

          <p className="settings-key-hint">
            {IS_WEB_BUILD
              ? activeProvider === "cloud"
                ? "订阅码只存于本浏览器。选段、追问和相关对话经网关发给模型，导读还会发送文件名与提取的文字。PDF 文件留在本机。"
                : "模型服务商会收到选段、追问及相关对话，生成导读时还会收到文件名和提取的论文文字。PDF 文件本身留在本机。"
              : "连接设置保存在本机。翻译和追问会发送选段与相关对话，导读还会发送文件名及提取的文字给所选模型。PDF 文件留在本机。"}
          </p>
        </div>
        <footer className="settings-modal-footer">
          <div className="settings-test-result" role="status" data-failed={testFailed || undefined}>
            {status}
          </div>
          <div className="settings-actions">
            {changed && closeRequested && (
              <button type="button" className="link-action settings-discard" disabled={isSaving} onClick={onClose}>
                放弃修改
              </button>
            )}
            <button type="button" className="secondary-button" onClick={onTest} disabled={isTesting || isSaving}>
              {isTesting ? "测试中…" : "测试连接"}
            </button>
            <button type="button" className="primary-button" onClick={() => onSave()}
              disabled={isSaving || blocked}>
              {isSaving ? "保存中…" : "保存并关闭"}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
