import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { defaultWebSettings, loadWebSettings, saveWebSettings } from "./lib/webApi";

vi.mock("./lib/appMode", () => ({ IS_WEB_BUILD: true }));
vi.mock("./components/PdfPane", () => ({ PdfPane: () => null }));
vi.mock("./lib/paperRegistry", async (original) => ({
  ...await original<typeof import("./lib/paperRegistry")>(),
  waitForPaperDoc: vi.fn(async () => ({ numPages: 1 })),
}));
vi.mock("./lib/paperText", async (original) => ({
  ...await original<typeof import("./lib/paperText")>(),
  extractPaper: async () => ["sample text ".repeat(70)],
  buildGuideInput: () => ({ text: "sample text ".repeat(70), pageCount: 1, truncated: false }),
}));

const request = vi.fn(async (url: string, init?: RequestInit) => {
  if (url === "/v1/public-code") return Response.json({ code: "trial" });
  if (url === "/v1/me") return Response.json({ model: "demo", remainingTokens: 100, quotaTokens: 100 });
  if (url === "/deepseek-v4-report.pdf") return new Response("pdf");
  if (url.startsWith("https://models.sjtu.edu.cn/") && init?.method === "POST") {
    return new Response('data: {"choices":[{"delta":{"content":"导读已生成"}}]}\n\ndata: [DONE]\n\n');
  }
  throw new Error("unexpected request");
});
const sample = () => request.mock.calls.filter(([url]) => url === "/deepseek-v4-report.pdf");
const sjtu = () => request.mock.calls.filter(([url]) => url.startsWith("https://models.sjtu.edu.cn/"));
const button = (name: string) => screen.getByRole("button", { name });
function visit(demo = false) {
  if (demo) sessionStorage.setItem("zhijiao-start-demo", "1");
  return render(<StrictMode><App /></StrictMode>);
}

beforeEach(() => {
  sessionStorage.clear();
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("URL", { createObjectURL: () => "blob:test", revokeObjectURL: vi.fn() });
});
afterEach(() => {
  cleanup();
  request.mockClear();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

it("opens API settings for an unconfigured browser without starting a sample on a normal visit", async () => {
  visit();
  await screen.findByRole("dialog");
  expect(screen.getByLabelText("Connection provider")).toHaveValue("cloud");
  fireEvent.click(await screen.findByText("一键填入"));
  fireEvent.click(button("保存并关闭"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(loadWebSettings()).toMatchObject({ activationCode: "trial", publicTrial: true });
  expect(sample()).toHaveLength(0);
  fireEvent.click(button("API 设置"));
  expect(await screen.findByRole("dialog")).toBeVisible();
});

it("defers the homepage demo until save, tests the draft and runs exactly once with SJTU", async () => {
  visit(true);
  await screen.findByRole("dialog");
  expect(sessionStorage.getItem("zhijiao-start-demo")).toBeNull();
  expect(sample()).toHaveLength(0);
  fireEvent.click(button("切换至 SJTU API"));
  expect(screen.getByLabelText("API key")).toHaveAttribute("type", "password");
  expect(button("保存并关闭")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "test-only" } });
  fireEvent.click(button("测试连接"));
  await screen.findByText(/连接成功，保存后将打开示例论文并生成导读卡/);
  expect(loadWebSettings().sjtu.apiKey).toBe("");
  expect(sample()).toHaveLength(0);
  fireEvent.click(button("保存并关闭"));
  await waitFor(() => expect(sjtu()).toHaveLength(2));
  expect(loadWebSettings().activeProvider).toBe("sjtu");
  expect(sample()).toHaveLength(1);
  expect(sjtu().map(([, init]) => JSON.parse(String(init?.body)).stream)).toEqual([false, true]);
  expect(request.mock.calls.some(([url]) => url.includes("/v1/guide"))).toBe(false);
});

it("does not resume a dismissed demo on a later manual save", async () => {
  visit(true);
  await screen.findByRole("dialog");
  fireEvent.click(button("关闭"));
  fireEvent.click(button("API 设置"));
  fireEvent.click(await screen.findByText("一键填入"));
  fireEvent.click(button("保存并关闭"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sample()).toHaveLength(0);
});

it("preserves the key on incidental close without spending tokens on a guide", async () => {
  visit(true);
  await screen.findByRole("dialog");
  fireEvent.click(button("切换至 SJTU API"));
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "test-only" } });
  fireEvent.click(button("关闭"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(loadWebSettings().activeProvider).toBe("sjtu");
  expect(sample()).toHaveLength(0);
  expect(sjtu()).toHaveLength(0);
});

it("keeps a returning user's provider, including the one-shot demo on a later visit", async () => {
  saveWebSettings({ ...defaultWebSettings(), activeProvider: "sjtu", sjtu: { apiKey: "test-only", model: "deepseek-chat" } });
  const existing = visit();
  await screen.findByText("V4 Flash");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sample()).toHaveLength(0);
  existing.unmount();
  visit(true);
  await waitFor(() => expect(sample()).toHaveLength(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(request.mock.calls.some(([url]) => url === "/v1/public-code")).toBe(false);
});

it("keeps the first setup open on a rejected key and lets a corrected key be tested", async () => {
  visit(true);
  await screen.findByText("一键填入");
  fireEvent.click(button("切换至 SJTU API"));
  const field = screen.getByLabelText("API key");
  fireEvent.change(field, { target: { value: "rejected" } });
  request.mockResolvedValueOnce(Response.json({}, { status: 401 }));
  fireEvent.click(button("测试连接"));
  await waitFor(() => expect(button("测试连接")).toBeEnabled());
  expect(button("保存并关闭")).toBeDisabled();
  expect(sample()).toHaveLength(0);
  expect(loadWebSettings().sjtu.apiKey).toBe("");
  fireEvent.change(field, { target: { value: "test-only" } });
  fireEvent.click(button("测试连接"));
  await screen.findByText(/连接成功/);
  expect(button("保存并关闭")).toBeEnabled();
});
