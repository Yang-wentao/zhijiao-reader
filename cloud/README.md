# 知交订阅（zhijiao-cloud）

给「知交文献阅读」订阅用户使用的 API 网关：**订阅码鉴权 → 每月额度检查 → 转发 DeepSeek → 用量入账**。跑在自己的机器上（当前：Mac mini + Cloudflare Tunnel），API key 只存在服务器端，客户端里没有任何秘密。

- 技术形态：零构建、近零依赖（Express + Node 内置 `node:sqlite` / `fetch`），`node server.mjs` 直接跑
- SSE 事件协议与桌面端 `/api/*/stream` 完全一致（status / delta / done / error）
- 客户端断开立即中止上游请求，不为看不到的输出付费
- Prompt 与桌面端 `server/prompts.ts` 保持同步（见 `prompts.mjs` 头部的 SYNC NOTE）

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/health` | 健康检查（无需鉴权） |
| GET | `/v1/me` | 查询本码额度与用量 |
| GET | `/v1/public-code` | 当前可发放的公开试用码（无需鉴权），网页版设置页展示用；没有时返回 `{code: null}` |
| POST | `/v1/translate/stream` | 翻译（SSE），`{selectionText, pageNumber}` |
| POST | `/v1/ask/stream` | 追问（SSE），`{selectionText, pageNumber, question, history}` |

鉴权：`Authorization: Bearer ZJ-XXXX-XXXX-XXXX`。错误码：401 无效码 / 402 额度用完 / 400 参数问题。

## 首次部署（Mac mini）

前置：cloudflared 已登录、`~/.cloudflared/config.yml` 指向本机 8787（见仓库根 README 的隧道章节）。

```bash
git clone https://github.com/Yang-wentao/zhijiao-reader.git ~/zhijiao-reader
cd ~/zhijiao-reader/cloud
npm install
cp .env.example .env
nano .env                    # 填 DEEPSEEK_API_KEY
node --test                  # 跑测试（可选但建议）
sudo bash deploy/setup-mini.sh
```

脚本会把隧道和网关装成两个 launchd 常驻服务（`com.zhijiao.tunnel` / `com.zhijiao.cloud`），开机自启、崩溃自动拉起，并做本机 + 公网双重健康检查。

## 日常运维

```bash
cd ~/zhijiao-reader/cloud

# 发一个订阅码（默认每月 300 万 tokens）
node admin.mjs create --label 张三 --quota 3000000

# 看所有码和用量
node admin.mjs list

# 发一批公开试用码：备注以「公开试用」开头的码会自动出现在网页版设置页，
# 访客随机分到其中一个（按剩余额度加权），过期 / 停用 / 用完后自动不再展示
node admin.mjs create --label 公开试用 --quota 3000000 --days 2

# 某个码的明细 / 停用 / 恢复 / 调额度
node admin.mjs usage   ZJ-XXXX-XXXX-XXXX
node admin.mjs disable ZJ-XXXX-XXXX-XXXX
node admin.mjs enable  ZJ-XXXX-XXXX-XXXX
node admin.mjs quota   ZJ-XXXX-XXXX-XXXX 5000000

# 更新部署（拉代码 + 重启网关）
bash deploy/update.sh

# 看日志
tail -f ~/Library/Logs/zhijiao/cloud.log
tail -f ~/Library/Logs/zhijiao/tunnel.log

# 手动重启 / 停止
sudo launchctl kickstart -k system/com.zhijiao.cloud
sudo launchctl bootout system/com.zhijiao.cloud
```

数据库在 `cloud/data/zhijiao-cloud.db`（SQLite 单文件，备份 = 拷走这个文件）。`.env` 与 `data/` 均已被 git 忽略。

## 卸载

```bash
sudo launchctl bootout system/com.zhijiao.tunnel
sudo launchctl bootout system/com.zhijiao.cloud
sudo rm /Library/LaunchDaemons/com.zhijiao.{tunnel,cloud}.plist
```

## 落地页与网页版（site/）

仓库根目录的 `site/` 是产品介绍与下载页（纯静态，无构建），`site/app/` 是网页版（React 应用的浏览器构建，产物已提交进仓库）。网关把整个 `site/` 挂在根路径上，所以 `zhijiao-reader.com` 和 `api.zhijiao-reader.com` 由同一个进程提供服务：

- `/` → `site/index.html`（介绍 + 下载）
- `/app/` → `site/app/`（网页版，直连同源 `/v1/*`，无需 CORS）
- `/v1/*` → 订阅 API
- `/admin` → 管理台

首次部署需要在 mini 上给隧道加一条根域名规则，见仓库根 `docs/landing-page.md`（网页版的构建与更新流程也在那里）。

## 远程订阅管理

管理台入口为 [知交订阅管理](https://zhijiao-reader.com/stats/)。只接受主域名的 HTTPS 回源，使用独立密码。原有 `/admin` 与 `ADMIN_TOKEN` 仍留在本机，香港 Caddy 继续拦截公网访问原管理台。

### 首次启用

在正式 Mac mini 的仓库拉取新版后，使用平时运行知交的账户执行下列命令。

```bash
cd "$HOME/zhijiao-reader/cloud"
bash stats/enable.sh
```

设置至少 15 个字符的独立密码，建议由密码管理器生成并保存。输入时不回显。脚本检测到密码文件时会沿用它。接下来会通过 sudo 重启知交网关，可能打断正在生成的回答，建议在使用较少时操作。最后检查官网阅读器、登录页和未登录时的数据访问限制。无需构建网页或调整香港 DNS。

- 在 `cloud/` 运行 `node stats/password.mjs` 可重置密码。旧会话在下次请求时失效，不必重启网关。
- 暂停远程入口可把 `data/stats-password.json` 移到该机只有你能访问的备份目录，再重启知交网关使全部旧会话失效。不要把密码、密钥、验证文件或数据库上传到 GitHub。
- 密码文件不存在或不可读时返回 404。仅保存 scrypt 的随机盐和验证值。登录会话只存在单进程内存中，最长 2 小时，连续 30 分钟无后台请求会失效。5 分钟内同一来源失败 5 次或全局失败 30 次会暂时限流。
- 香港 Caddy 应保留请求 Host、设置 X-Forwarded-Proto 为 https，并用访问者地址覆盖 CF-Connecting-IP。Node 只监听回环地址。不要让客户端直接访问网关端口。

### 使用范围

概览展示北京时间的 7 天或 30 天用量、按功能分类的请求、去重来源 IP 数和最近 8 次记账。IP 数无法代表人数。统计包含中断请求的估算用量，不含直接使用自备 API 的调用。额度按网关所在时区的自然月重置，剩余额度不含已停用和已过期的码。

订阅码支持筛选、查看、复制、停用或恢复、调整月额度和截止日期。点击遮挡的码可查看完整内容。一次可发 1 到 50 个码，默认个人专用。公开试用码须指定截止日期且自动参加阅读器设置页的分配。所选日期全天按北京时间计入有效期，次日零时到期。调低额度不会清除已记账用量。一个密码对应全部管理权限，请勿发给试用者。

密码存储参数和会话 Cookie 属性参考 OWASP 的[密码存储指南](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)与[会话管理指南](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)。
