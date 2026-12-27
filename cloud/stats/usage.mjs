import { PUBLIC_CODE_LABEL_PREFIX } from "../db.mjs";

const dayMs = 86400000;
const beijingDate = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);

export function report(db, days, now = new Date()) {
  const today = beijingDate(+now);
  const dates = Array.from({ length: days }, (_, i) => beijingDate(+now - (days - 1 - i) * dayMs));
  const since = new Date(dates[0] + "T00:00:00+08:00").toISOString();
  const until = now.toISOString();
  const daily = db.prepare(`
    SELECT date(ts,'+8 hours') AS day, COUNT(*) AS calls,
           SUM(kind='translate') AS translate, SUM(kind='guide') AS guide, SUM(kind='ask') AS ask,
           SUM(input_tokens+output_tokens) AS tokens
    FROM usage_log WHERE ts BETWEEN ? AND ? GROUP BY 1
  `).all(since, until);
  const series = dates.map(day => daily.find(r => r.day === day) ||
    { day, calls: 0, translate: 0, guide: 0, ask: 0, tokens: 0 });
  const { sources } = db.prepare(`
    SELECT COUNT(DISTINCT NULLIF(ip,'')) AS sources FROM usage_log WHERE ts BETWEEN ? AND ?
  `).get(since, until);
  // Match the subscription gateway's local-month quota rollover, without updating codes.
  const period = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
  const codes = db.prepare("SELECT rowid AS id, * FROM codes ORDER BY created_at DESC, rowid DESC").all().map(r => {
    const used = r.period === period ? r.used_tokens : 0;
    const expired = !!r.expires_at && Date.parse(r.expires_at) <= +now;
    return {
      id: r.id, label: r.label, masked: r.code.length >= 10 ? "••••-" + r.code.slice(-4) : "••••",
      public: r.label.startsWith(PUBLIC_CODE_LABEL_PREFIX), active: !!r.active,
      expired, expiresAt: r.expires_at, quota: r.quota_tokens, used,
      available: !!r.active && !expired && used < r.quota_tokens,
    };
  });
  const recent = db.prepare(`
    SELECT ts, kind, input_tokens+output_tokens AS tokens, c.rowid AS codeId
    FROM usage_log u LEFT JOIN codes c ON c.code=u.code ORDER BY u.id DESC LIMIT 8
  `).all();
  return { asOf: until, today, series, sources, codes, recent, period };
}

export class InvalidChange extends Error {}

function quota(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 1000000000) {
    throw new InvalidChange("每码月额度须为 1 到 10 亿之间的整数。");
  }
  return value;
}

// The chosen date is included in full. Store the next midnight in China as an exclusive bound.
function daysUntilEnd(date, isPublic, now) {
  if (date === "" && !isPublic) return 0;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new InvalidChange("请填写有效截止日期。");
  const start = Date.parse(date + "T00:00:00+08:00");
  if (!Number.isFinite(start) || beijingDate(start) !== date || start + dayMs <= +now || date > "2099-12-31") {
    throw new InvalidChange("截止日期必须是今天或以后的有效日期。");
  }
  return (start + dayMs - now.getTime()) / dayMs;
}

export function issue(db, body, now = new Date()) {
  const { count, label, isPublic, expiresOn } = body;
  if (typeof isPublic !== "boolean" || !Number.isInteger(count) || count < 1 || count > 50) {
    throw new InvalidChange("每次可发放 1 到 50 个订阅码。");
  }
  if (typeof label !== "string" || !label.trim() || label.length > 60 || /[\x00-\x1f]/.test(label)) {
    throw new InvalidChange("请填写 1 至 60 个字符的备注。");
  }
  if (!isPublic && label.trim().startsWith(PUBLIC_CODE_LABEL_PREFIX)) {
    throw new InvalidChange("个人码的备注不能以“公开试用”开头。");
  }
  const name = isPublic ? PUBLIC_CODE_LABEL_PREFIX + "-" + label.trim() : label.trim();
  const quotaTokens = quota(body.quota);
  const expiresInDays = daysUntilEnd(expiresOn, isPublic, now);
  const result = [];
  db.db.exec("BEGIN IMMEDIATE");
  try {
    for (let i = 1; i <= count; i++) {
      const tag = count === 1 ? name : name + "-" + i;
      const row = db.createCode({ label: tag, quotaTokens, expiresInDays, now });
      result.push(row.code);
    }
    db.db.exec("COMMIT");
    return result;
  } catch (err) {
    db.db.exec("ROLLBACK");
    throw err;
  }
}

export function change(db, body, now = new Date()) {
  if (!Number.isSafeInteger(body.id) || body.id < 1) throw new InvalidChange("无效的订阅码编号。");
  const row = db.db.prepare("SELECT code, label FROM codes WHERE rowid=?").get(body.id);
  if (!row) throw new InvalidChange("订阅码已不存在，请刷新。");
  switch (body.action) {
    case "reveal": return { code: row.code };
    case "active":
      if (typeof body.active !== "boolean") throw new InvalidChange("状态无效。");
      db.setActive(row.code, body.active);
      break;
    case "quota":
      db.setQuota(row.code, quota(body.quota));
      break;
    case "expiry":
      db.setExpiry(row.code, daysUntilEnd(body.expiresOn, row.label.startsWith(PUBLIC_CODE_LABEL_PREFIX), now), now);
      break;
    default: throw new InvalidChange("操作无效。");
  }
  return { ok: true };
}
