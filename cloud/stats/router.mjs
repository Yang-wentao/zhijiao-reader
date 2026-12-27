import express from "express";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { AuthThrottle } from "../ratelimit.mjs";
import { matchesPassword, passwordFile, readVerifier } from "./password.mjs";
import { change, InvalidChange, issue, report } from "./usage.mjs";

const lifetime = 2 * 60 * 60 * 1000;
const idle = 30 * 60 * 1000;
const root = fileURLToPath(new URL("./", import.meta.url));

export function statsRouter({ db, clientIp, file = passwordFile, now = Date.now }) {
  const router = express.Router();
  const origin = "https://zhijiao-reader.com";
  const cookieName = "__Host-zj-stats";
  const cookie = { httpOnly: true, secure: true, sameSite: "strict", path: "/" };
  const sessions = new Map();
  const throttle = new AuthThrottle({ maxFailures: 5, windowMs: 300000 });
  const globalThrottle = new AuthThrottle({ maxFailures: 30, windowMs: 300000 });
  let pending = 0;
  let verifier;

  router.use((req, res, next) => {
    res.set({
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
    });
    if (req.get("host") !== "zhijiao-reader.com" || req.get("x-forwarded-proto") !== "https") {
      return res.sendStatus(404);
    }
    const current = readVerifier(file);
    if (verifier?.hash !== current?.hash) sessions.clear();
    verifier = current;
    if (!current) return res.sendStatus(404);
    if (req.method === "POST" &&
        (req.get("origin") !== origin || !req.is("application/json") || req.get("x-zj-panel") !== "1")) {
      return res.status(403).json({ error: "请从管理台页面操作。" });
    }
    next();
  });
  router.get("/", (req, res) => {
    if (!req.originalUrl.split("?")[0].endsWith("/")) return res.redirect(302, "/stats/");
    res.sendFile("index.html", { root, cacheControl: false });
  });
  for (const name of ["panel.js", "panel.css"]) {
    router.get("/" + name, (_req, res) => res.sendFile(name, { root, cacheControl: false }));
  }
  router.use(express.json({ limit: "4kb", inflate: false }));
  router.use("/api", (req, res, next) => {
    const t = now();
    for (const [id, session] of sessions) {
      if (t >= session.until || t - session.last >= idle) sessions.delete(id);
    }
    const entry = (req.get("cookie") || "").split(";").map(c => c.trim()).find(c => c.startsWith(cookieName + "="));
    res.locals.sid = entry?.slice(cookieName.length + 1);
    next();
  });
  router.post("/api/login", async (req, res) => {
    const ip = clientIp(req);
    throttle.sweep(now());
    if (pending >= 2 || throttle.isBlocked(ip, now()) || globalThrottle.isBlocked("all", now())) {
      return res.status(429).json({ error: "登录尝试过多，请稍后再试。" });
    }
    const snapshot = verifier;
    pending++;
    try {
      if (!await matchesPassword(req.body?.password, snapshot) || readVerifier(file)?.hash !== snapshot.hash) {
        throttle.recordFailure(ip, now());
        globalThrottle.recordFailure("all", now());
        return res.status(401).json({ error: "密码不正确。" });
      }
    } finally { pending--; }
    throttle.recordSuccess(ip);
    sessions.delete(res.locals.sid);
    if (sessions.size >= 12) sessions.delete(sessions.keys().next().value);
    const id = randomBytes(32).toString("hex");
    sessions.set(id, { until: now() + lifetime, last: now() });
    res.cookie(cookieName, id, { ...cookie, maxAge: lifetime });
    res.json({ ok: true });
  });
  router.post("/api/logout", (_req, res) => {
    sessions.delete(res.locals.sid);
    res.clearCookie(cookieName, cookie);
    res.json({ ok: true });
  });
  router.use("/api", (req, res, next) => {
    const session = sessions.get(res.locals.sid);
    if (!session) return res.status(401).json({ error: "请重新登录。" });
    session.last = now();
    if (req.method === "POST" && (!req.body || Array.isArray(req.body))) {
      return res.status(400).json({ error: "请求内容无效。" });
    }
    next();
  });
  router.get("/api/report", (req, res) => {
    res.json(report(db.db, req.query.days === "30" ? 30 : 7, new Date(now())));
  });
  router.post("/api/issue", (req, res) => {
    res.json({ codes: issue(db, req.body, new Date(now())) });
  });
  router.post("/api/change", (req, res) => {
    res.json(change(db, req.body, new Date(now())));
  });
  router.use((_req, res) => res.sendStatus(404));
  router.use((err, _req, res, _next) => {
    if (err instanceof InvalidChange) return res.status(400).json({ error: err.message });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: "请求格式无效。" });
    console.error("[知交管理台] 请求失败", err.code || err.name);
    res.status(500).json({ error: "暂时无法完成操作，请刷新确认。" });
  });
  return router;
}
