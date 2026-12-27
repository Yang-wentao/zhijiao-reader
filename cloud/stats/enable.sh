#!/bin/bash
# Run on the production Mac mini as its usual login user, not with sudo.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$(uname -s)" != Darwin || "$(id -u)" == 0 ]]; then
  echo '请用 Mac mini 的日常账户运行此脚本，不要在脚本前加 sudo。' >&2
  exit 1
fi
node --input-type=module -e "import './server.mjs'; import { DatabaseSync } from 'node:sqlite';"
curl -fsS -m 5 http://127.0.0.1:8787/v1/health >/dev/null || {
  echo '本机网关尚未就绪，未修改密码。' >&2
  exit 1
}
if [[ ! -f data/stats-password.json ]]; then
  node stats/password.mjs
else
  echo '沿用已设的管理台密码。需要重置时，请在 cloud 目录运行 node stats/password.mjs。'
fi
node --input-type=module -e "import {readVerifier,passwordFile} from './stats/password.mjs'; if (!readVerifier(passwordFile)) throw Error('管理密码不可用，请先重置')"
echo '准备重启知交网关。sudo 提示时请输入 Mac mini 的系统密码。'
sudo launchctl kickstart -k system/com.zhijiao.cloud
ready=no
for n in {1..20}; do
  if curl -fs -m 3 http://127.0.0.1:8787/v1/health >/dev/null; then ready=yes; break; fi
  sleep 1
done
[[ "$ready" == yes ]] || { echo '网关启动尚未成功，请检查本机 cloud.log。' >&2; exit 1; }
base=https://zhijiao-reader.com
curl -fsS -m 15 --retry 2 "$base/v1/health" >/dev/null
curl -fsS -m 15 --retry 2 "$base/app/" >/dev/null
curl -fsS -m 15 --retry 2 "$base/stats/" | grep -F '登录管理台' >/dev/null || {
  echo '公网未读到登录页。请先检查网关版本和 HTTPS 回源，保留原有 /admin 限制。' >&2
  exit 1
}
status=$(curl -sS -m 15 --retry 2 -o /dev/null -w '%{http_code}' "$base/stats/api/report")
[[ "$status" == 401 ]] || { echo "未登录访问统计接口的预期状态是 401，实际为 $status。请检查部署。" >&2; exit 1; }
echo "网关、阅读器和登录页已响应，未登录无法读取报表。请打开 $base/stats/ 验证登录。"
