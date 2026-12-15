// The settings modal in the web build: the 公开试用码 box appears only when
// the gateway offers a code, and 一键填入 puts it into the code field.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConnectionSettingsModal } from "./ConnectionSettingsModal";
import { buildWebConnectionSettings, defaultWebSettings } from "../lib/webApi";

vi.mock("../lib/appMode", () => ({ IS_WEB_BUILD: true }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderModal(activationCode: string, onChange = vi.fn()) {
  const settings = buildWebConnectionSettings({
    ...defaultWebSettings(),
    activationCode,
    translationTrigger: "selection",
    annotationAuthor: "",
  });
  render(
    <ConnectionSettingsModal
      isOpen
      settings={settings}
      isSaving={false}
      isTesting={false}
      testResult={null}
      onClose={vi.fn()}
      onChange={onChange}
      onSave={vi.fn()}
      onTest={vi.fn()}
    />,
  );
  return onChange;
}

function offerCode(code: string | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ code, expiresAt: code ? "2026-10-31T07:00:00.000Z" : null }),
    }),
  );
}

describe("ConnectionSettingsModal (web) public trial code", () => {
  it("shows the offered code and fills it in on click", async () => {
    offerCode("ZJ-PUB-1");
    const onChange = renderModal("");
    expect(await screen.findByText("ZJ-PUB-1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "一键填入" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].cloud.activationCode).toBe("ZJ-PUB-1");
  });

  it("marks the code as filled once it is in the field", async () => {
    offerCode("ZJ-PUB-1");
    renderModal("ZJ-PUB-1");
    expect(await screen.findByRole("button", { name: "已填入" })).toBeDisabled();
  });

  it("offers other providers without a QR code when no trial is available", async () => {
    offerCode(null);
    renderModal("");
    expect(await screen.findByText(/填入体验码后/)).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByText("今日公开试用码")).not.toBeInTheDocument();
  });
});

describe("ConnectionSettingsModal (web) providers", () => {
  it("offers activation codes and browser API providers", async () => {
    offerCode(null);
    renderModal("");
    const select = screen.getByRole("combobox", { name: "Connection provider" });
    const values = Array.from((select as HTMLSelectElement).options).map((option) => option.value);
    expect(values).toEqual(["cloud", "sjtu", "deepseek", "custom"]);
    await screen.findByText(/填入体验码后/);
  });

  it("shows a key field and no Base URL for a BYOK provider", () => {
    offerCode("ZJ-PUB-1");
    const settings = buildWebConnectionSettings({ ...defaultWebSettings(), activeProvider: "deepseek" });
    render(
      <ConnectionSettingsModal
        isOpen
        settings={settings}
        isSaving={false}
        isTesting={false}
        testResult={null}
        onClose={vi.fn()}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onTest={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("API key")).toBeInTheDocument();
    expect(screen.queryByLabelText("Base URL")).not.toBeInTheDocument();
    expect(screen.getByText(/不经过知交的服务器/)).toBeInTheDocument();
    expect(screen.queryByText("今日公开试用码")).not.toBeInTheDocument();
  });
});

describe("web settings dialog", () => {
  function setup() {
    offerCode(null);
    const settings = buildWebConnectionSettings({ ...defaultWebSettings(), activeProvider: "sjtu" });
    const props = {
      isOpen: true, settings, isSaving: false, isTesting: false, testResult: null,
      onClose: vi.fn(), onSave: vi.fn(), onChange: vi.fn(), onTest: vi.fn(),
    };
    const view = render(<ConnectionSettingsModal {...props} />);
    const editKey = () => view.rerender(<ConnectionSettingsModal {...props}
      settings={{ ...settings, sjtu: { ...settings.sjtu, apiKey: "test-only" } }} />);
    return { ...view, props, editKey };
  }

  it("keeps the actions outside the scroller and puts preferences inside closed details", () => {
    const { container } = setup();
    const body = container.querySelector(".settings-modal-body")!;
    const more = screen.getByText(/更多阅读设置/).closest("details");
    expect(more).not.toHaveAttribute("open");
    expect(more).toContainElement(screen.getByLabelText("Translation trigger"));
    expect(more).toContainElement(screen.getByLabelText("打开 PDF 后自动生成导读卡"));
    expect(body).toContainElement(screen.getByText("上海交大师生免费获取方式"));
    expect(screen.getByRole("link", { name: /申请说明/ })).toHaveAttribute("target", "_blank");
    for (const name of ["关闭", "测试连接", "保存并关闭"]) {
      expect(body).not.toContainElement(screen.getByRole("button", { name }));
    }
  });

  it.each(["关闭", "遮罩"])("saves an edited key on %s and keeps the dialog open until saved", (where) => {
    const { props, editKey } = setup();
    editKey();
    const dialog = screen.getByRole("dialog");
    fireEvent.click(dialog);
    expect(props.onSave).not.toHaveBeenCalled();
    fireEvent.click(where === "关闭" ? screen.getByRole("button", { name: "关闭" }) : dialog.parentElement!);
    expect(props.onSave).toHaveBeenCalledOnce();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("offers a way out if the new provider is incomplete", () => {
    const { props, rerender } = setup();
    rerender(<ConnectionSettingsModal {...props} settings={{ ...props.settings, activeProvider: "custom" }} />);
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(props.onSave).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(props.onClose).toHaveBeenCalledOnce();
  });
});
