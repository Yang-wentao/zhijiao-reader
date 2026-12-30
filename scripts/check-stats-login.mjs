// Run with: node --test scripts/check-stats-login.mjs
// Requires the development Playwright browsers (Chromium + WebKit) and openssl.
// Use real HTTPS requests: hand-built test headers would mask a WebKit Origin regression.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { chromium, webkit } from "playwright";
import { CloudDb } from "../cloud/db.mjs";
import { statsRouter } from "../cloud/stats/router.mjs";
import { setPassword } from "../cloud/stats/password.mjs";

for (const engine of [chromium, webkit]) {
  test(engine.name() + " keeps the dashboard origin through login, refresh and logout", async t => {
    const dir = mkdtempSync(join(tmpdir(), "zj-stats-https-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const db = new CloudDb(":memory:");
    t.after(() => db.close());
    const file = join(dir, "verifier.json");
    const password = randomUUID();
    await setPassword(password, file);

    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", "/CN=127.0.0.1", "-keyout", "test.key", "-out", "test.crt",
    ], { cwd: dir, stdio: "ignore" });
    const app = express();
    const origins = [];
    let origin;
    // Simulate the reverse proxy. Translate only the fixture's exact origin.
    // A missing or null Origin must reach the original checks unchanged.
    app.use((req, res, next) => {
      if (req.method === "POST") origins.push(req.get("origin"));
      if (req.get("origin") === origin) req.headers.origin = "https://zhijiao-reader.com";
      req.headers.host = "zhijiao-reader.com";
      req.headers["x-forwarded-proto"] = "https";
      next();
    });
    app.use("/stats", statsRouter({ db, file, clientIp: req => req.ip }));
    const server = createServer({
      key: readFileSync(join(dir, "test.key")), cert: readFileSync(join(dir, "test.crt")),
    }, app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    origin = "https://127.0.0.1:" + server.address().port;

    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    page.setDefaultTimeout(8000);
    const submit = async (name, path) => {
      const response = page.waitForResponse(r => r.url() === origin + "/stats/api/" + path);
      await page.getByRole("button", { name, exact: true }).click();
      assert.equal((await response).status(), 200, path + " sent Origin " + origins.at(-1));
      assert.equal(origins.at(-1), origin);
    };
    await page.goto(origin + "/stats/");
    const input = page.getByLabel("管理密码");
    await input.fill(password);
    await submit("登录", "login");
    await page.getByText("今日调用", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("今日调用", { exact: true }).waitFor();
    await submit("退出登录", "logout");
    await input.waitFor();
  });
}
