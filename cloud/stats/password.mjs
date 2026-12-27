import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { CLOUD_DIR, loadEnv } from "../env.mjs";

export const passwordFile = join(CLOUD_DIR, "data", "stats-password.json");
const derive = promisify(scrypt);
const options = { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };

export function readVerifier(path) {
  try {
    const { version, salt, hash } = JSON.parse(readFileSync(path, "utf8"));
    if (version === 1 && /^[0-9a-f]{32}$/.test(salt) && /^[0-9a-f]{64}$/.test(hash)) {
      return { salt, hash };
    }
  } catch { /* Unconfigured or unreadable: keep all remote routes closed. */ }
  return null;
}

export async function matchesPassword(password, verifier) {
  if (typeof password !== "string" || password.length > 256 || !password) return false;
  const actual = await derive(password, verifier.salt, 32, options);
  return timingSafeEqual(actual, Buffer.from(verifier.hash, "hex"));
}

export async function setPassword(password, path = passwordFile) {
  if (typeof password !== "string" || [...password].length < 15 || password.length > 256 ||
      password !== password.trim() || /[\x00-\x1f\x7f]/.test(password)) {
    throw new Error("请用至少 15 个字符，首尾不含空白，最长 256 个字符。");
  }
  if ([process.env.ADMIN_TOKEN, process.env.DEEPSEEK_API_KEY].includes(password)) {
    throw new Error("请另设独立密码，不复用本机管理密钥或 API Key。");
  }
  const salt = randomBytes(16).toString("hex");
  const hash = (await derive(password, salt, 32, options)).toString("hex");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + randomBytes(8).toString("hex");
  writeFileSync(temp, JSON.stringify({ version: 1, salt, hash }) + "\n", { mode: 0o600, flag: "wx" });
  renameSync(temp, path);
}

async function setup() {
  loadEnv();
  if (!process.stdin.isTTY || process.argv.length !== 2) throw new Error("请在 Mac mini 终端交互设置，不接受命令行密码。");
  const rl = createInterface({
    input: process.stdin, terminal: true, historySize: 0,
    output: new Writable({ write(_data, _enc, done) { done(); } }),
  });
  rl.on("SIGINT", () => rl.close());
  let password, repeat;
  try {
    console.log("知交远程管理 · 设置或重置密码。重置后，旧会话将全部失效。");
    process.stdout.write("新密码（至少 15 个字符，输入不显示） ");
    password = await rl.question("");
    process.stdout.write("\n再次输入 ");
    repeat = await rl.question("");
  } finally {
    rl.close();
    console.log();
  }
  if (password !== repeat) throw new Error("两次输入不一致，未修改。");
  await setPassword(password);
  console.log("管理密码已保存。网关运行新版后，可访问 https://zhijiao-reader.com/stats/");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  setup().catch(error => { console.error(error.message); process.exitCode = 1; });
}
