"use strict";
const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString("zh-CN");
const units = n => n >= 1e6 ? (n/1e6).toFixed(2) + "M" : n >= 1e4 ? (n/1e3).toFixed(1) + "K" : fmt(n);
const chinaTime = iso => new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ");
const kinds = { translate: "翻译", guide: "导读", ask: "追问" };
let data, days = 7, sessionTimer, toastTimer, submitAction, page = "overview", generation = 0;
const el = (name, text, cls) => {
  const node = document.createElement(name);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const button = (text, click, cls = "edit") => {
  const b = el("button", text, cls);
  b.type = "button";
  b.onclick = click;
  return b;
};
function notify(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 2600);
}
function lock(message = "") {
  generation++;
  clearTimeout(sessionTimer);
  $("editor").close();
  $("fields").replaceChildren();
  $("context").textContent = $("summary").textContent = "";
  $("password").value = $("search").value = "";
  $("panel").hidden = $("toast").hidden = true;
  $("gate").hidden = false;
  $("loginError").textContent = message;
  for (const id of ["metrics","chart","legend","dayDetails","latest","codeRows","count","updated","panelError"]) $(id).replaceChildren();
  submitAction = data = null;
  page = "overview";
  $("filter").value = "all";
}
async function request(path, body) {
  const start = generation;
  const response = await fetch("/stats/api/" + path, {
    // WebKit sends Origin: null on same-origin POSTs under the page's no-referrer policy.
    // Keep the API same-origin and let it receive the origin required by the CSRF check.
    mode: "same-origin", referrerPolicy: "same-origin",
    cache: "no-store", signal: AbortSignal.timeout(18000),
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json", "X-ZJ-Panel": "1" },
      body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => ({}));
  if (start !== generation) throw new Error("请重新登录。");
  if (response.status === 401 && path !== "login") lock(data ? "登录已过期，请重新输入密码。" : "");
  if (!response.ok) throw new Error(result.error || "暂时无法访问管理台。");
  if (path !== "logout") {
    clearTimeout(sessionTimer);
    sessionTimer = setTimeout(() => lock("登录已超时。"), 30 * 60 * 1000);
  }
  return result;
}
function show(target) {
  page = target;
  const overview = page === "overview";
  $("title").textContent = overview ? "用量概览" : "订阅码管理";
  $("overview").hidden = !overview;
  $("codes").hidden = overview;
  $("showOverview").setAttribute("aria-pressed", overview);
  $("showCodes").setAttribute("aria-pressed", !overview);
}
function metric(label, value, hint) {
  const block = el("div", undefined, "surface");
  block.append(el("p", label), el("strong", value), el("p", hint));
  return block;
}
function plot() {
  const {series, codes, sources} = data;
  const sum = field => series.reduce((n, r) => n + r[field], 0);
  const today = series.at(-1);
  const open = codes.filter(c => c.active && !c.expired);
  const available = open.filter(c => c.available);
  const remaining = rows => rows.reduce((n,c) => n + Math.max(0, c.quota-c.used), 0);
  const trials = available.filter(c=>c.public);
  $("metrics").replaceChildren(
    metric("今日调用", fmt(today.calls), fmt(today.tokens) + " Tokens"),
    metric("近 " + days + " 天调用", fmt(sum("calls")), fmt(sum("tokens")) + " Tokens"),
    metric("近 " + days + " 天来源 IP", fmt(sources), "按地址去重，非用户数"),
    metric("本月剩余 Tokens", units(remaining(open)), "公开码 " + trials.length + " 个 · 剩 " + units(remaining(trials)))
  );
  $("week").setAttribute("aria-pressed", days===7);
  $("month").setAttribute("aria-pressed", days===30);
  $("legend").replaceChildren(...Object.entries(kinds).map(([kind, name]) => el("span", name+" "+fmt(sum(kind)), kind)));
  const peak = Math.max(1, ...series.map(r => r.calls));
  const chart = $("chart");
  chart.replaceChildren();
  const svgNS = "http://www.w3.org/2000/svg";
  for (const [index, r] of series.entries()) {
    const label = r.day.slice(5).replace("-", "/");
    const details = label + "　" + fmt(r.calls) + " 次　翻译 " + r.translate + " · 导读 " + r.guide +
      " · 追问 " + r.ask + "　" + fmt(r.tokens) + " Tokens";
    const pick = () => {
      for (const other of chart.children) other.setAttribute("aria-pressed", other === column);
      $("dayDetails").textContent = details;
    };
    const column = button("", pick, "");
    column.setAttribute("aria-label", details);
    column.onfocus = pick;
    column.onpointerenter = pick;
    const svg = document.createElementNS(svgNS,"svg");
    svg.setAttribute("viewBox","0 0 10 100");
    svg.setAttribute("preserveAspectRatio","none");
    svg.setAttribute("aria-hidden", "true");
    let y = 100;
    for (const kind of Object.keys(kinds)) {
      const h = 96*r[kind]/peak;
      y -= h;
      const rect = document.createElementNS(svgNS,"rect");
      for (const [attr,value] of Object.entries({ x:0, y, width:10, height:h, class:kind })) rect.setAttribute(attr,value);
      svg.append(rect);
    }
    column.append(svg);
    if (days === 7) {
      const count = el("span", fmt(r.calls), "bar-count");
      count.style.bottom = (100 - y) + "%";
      column.append(count);
    }
    if (days === 7 || [1,7,13,19,25,28].includes(index)) {
      column.append(el("small", days === 7 ? label : label.slice(-2) + "日"));
    }
    chart.append(column);
    if (index === series.length - 1) pick();
  }
  const names = new Map(codes.map(c=>[c.id,c.label || c.masked]));
  $("latest").replaceChildren();
  for (const r of data.recent) {
    const row = el("tr");
    for (const value of [chinaTime(r.ts).slice(5), kinds[r.kind] || "其他",names.get(r.codeId) || "已移除",fmt(r.tokens)]) {
      row.append(el("td",value));
    }
    $("latest").append(row);
  }
  if (!data.recent.length) empty("latest",4,"目前还没有调用记录。");
}
function empty(id,span,message) {
  const row = el("tr");
  const cell = el("td",message,"empty");
  cell.colSpan = span;
  row.append(cell);
  $(id).append(row);
}
function list() {
  const query = $("search").value.trim().toLowerCase();
  const filter = $("filter").value;
  const rows = data.codes.filter(c => {
    const matches = { all:true, public:c.public, private:!c.public, available:c.available, inactive:!c.active,
      expired:c.expired, empty:c.used>=c.quota };
    return matches[filter] && (c.label+" "+c.masked).toLowerCase().includes(query);
  });
  $("codeRows").replaceChildren();
  $("count").textContent = "显示 " + rows.length + " / " + data.codes.length + " 个";
  if (!rows.length) empty("codeRows",6,"暂无匹配的订阅码。");
  for (const c of rows) {
    const row = el("tr");
    const label = el("td",c.label || "未命名");
    label.title = c.label;
    label.append(el("small",c.public ? "公开试用" : "个人专用"));
    const code = el("td");
    const view = button(c.masked, async () => {
      view.disabled = true;
      try {
        const result = await request("change",{action:"reveal",id:c.id});
        showCodes([result.code]);
      } catch (e) { if (data) notify(e.message); }
      finally { view.disabled = false; }
    });
    view.title = "查看并复制订阅码";
    view.setAttribute("aria-label",view.title + " " + c.masked);
    code.append(view);
    const status = el("td");
    const text = !c.active ? "已停用" : c.expired ? "已过期" : !c.available ? "额度用尽" : "可用";
    status.append(el("span",text,"tag " + (c.available?"ok":c.active?"warn":"")));
    const usage = el("td",fmt(c.used)+" / "+fmt(c.quota));
    usage.title = fmt(c.used) + " / " + fmt(c.quota) + " Tokens";
    const progress = el("progress");
    progress.max = c.quota;
    progress.value = Math.min(c.quota,c.used);
    usage.append(progress);
    const actions = el("td");
    actions.append(button("调额",()=>adjust(c,"quota")),button("改有效期",()=>adjust(c,"expiry")),
      button(c.active ? "停用" : "启用",()=>adjust(c,"active")));
    row.append(label,code,status,usage,el("td",c.expiresAt ? chinaTime(c.expiresAt) : "长期有效"),actions);
    $("codeRows").append(row);
  }
}
async function refresh(range=days) {
  if ($("refresh").disabled) return;
  $("refresh").disabled = $("week").disabled = $("month").disabled = true;
  try {
    const result = await request("report?days="+range);
    days = range;
    data = result;
    plot();
    list();
    show(page);
    $("updated").textContent = "北京时间 · 更新于 " + chinaTime(data.asOf).slice(5);
    $("panelError").textContent = "";
    $("gate").hidden = true;
    $("panel").hidden = false;
  } catch (e) {
    if (data) $("panelError").textContent = "刷新失败，请再试一次。";
    else if (e.message !== "请重新登录。") lock("管理台暂时无法连接，请重试。");
  } finally { $("refresh").disabled = $("week").disabled = $("month").disabled = false; }
}
$("login").onsubmit = async e => {
  e.preventDefault();
  $("submitLogin").disabled = true;
  $("loginError").textContent = "";
  try {
    await request("login",{password:$("password").value});
    $("password").value = "";
    await refresh();
  } catch (err) { $("loginError").textContent = err.message; }
  finally { $("submitLogin").disabled = false; }
};
$("logout").onclick = async () => {
  try { await request("logout",{}); lock(); }
  catch { lock("网络异常，已锁定本页。请联网后再次退出。"); }
};
$("refresh").onclick = ()=>refresh();
$("week").onclick = ()=>refresh(7);
$("month").onclick = ()=>refresh(30);
$("toCodes").onclick = $("showCodes").onclick = ()=>show("codes");
$("showOverview").onclick = ()=>show("overview");
$("filter").onchange = $("search").oninput = list;
function modal(title, context, action, handler) {
  $("fields").replaceChildren();
  $("editorTitle").textContent = title;
  $("context").textContent = context;
  $("confirm").textContent = action;
  $("confirm").className = "primary";
  $("cancel").hidden = false;
  $("summary").textContent = $("changeError").textContent = "";
  submitAction = handler;
  if (!$("editor").open) $("editor").showModal();
}
function field(label, type, value, attrs={}) {
  const id = "field" + $("fields").childElementCount;
  const title = el("label",label);
  title.htmlFor = id;
  const control = el(type === "select" ? "select" : "input");
  if (type === "select") {
    for (const [key,text] of [["private","个人专用"],["public","公开试用 · 在阅读器中展示"]]) {
      const option=el("option",text);
      option.value=key;
      control.append(option);
    }
  } else control.type = type;
  Object.assign(control,{id,value,required:true},attrs);
  $("fields").append(title,control);
  return control;
}
function showCodes(codes) {
  modal(codes.length === 1 ? "查看订阅码" : "已发放 " + codes.length + " 个订阅码",
    "请妥善保存，仅分享给预定的使用者。", "复制", async () => {
      box.select();
      try { await navigator.clipboard.writeText(box.value); $("confirm").textContent="已复制"; }
      catch { $("changeError").textContent="请手动复制已选内容。"; }
    });
  const box = el("textarea");
  box.value = codes.join("\n");
  box.readOnly = true;
  box.rows = Math.min(codes.length,8);
  box.setAttribute("aria-label","完整订阅码");
  $("fields").append(box);
  $("cancel").textContent="关闭";
}
const amount = n => field("每码月额度（Tokens）","number",n,{min:1,max:1000000000,step:1});
const dateField = (value,required) => field("可使用至当日结束（北京时间）","date",value,
  {min:data.today,max:"2099-12-31",required});
$("openIssue").onclick = () => {
  modal("发放订阅码","每月重置额度。公开试用码会展示给所有访客。","确认发放",async()=>{
    const result = await request("issue",{
      isPublic:type.value==="public", label:label.value, count:Number(count.value),
      quota:Number(quota.value), expiresOn:end.value,
    });
    $("filter").value="all";
    $("search").value="";
    page="codes";
    showCodes(result.codes);
    await refresh();
  });
  const type=field("发放方式","select","private");
  const label=field("备注","text","",{maxLength:60,placeholder:"例如 冬季试读"});
  const count=field("数量（1 至 50）","number",1,{min:1,max:50,step:1});
  const quota=amount(3000000);
  const end=dateField("",false);
  const summary=()=>{
    const shared=type.value==="public";
    end.required=shared;
    $("summary").textContent=(shared?"公开发放，须指定截止日期。":"仅凭码使用，不填日期则长期有效。")+
      "本批合计每月 "+fmt(Number(count.value)*Number(quota.value))+" Tokens。";
    $("confirm").textContent=shared?"确认公开发放":"确认发放";
  };
  for(const control of [type,count,quota])control.oninput=summary;
  summary();
  label.focus();
};
function adjust(c, action) {
  const active=action==="active", changeQuota=action==="quota";
  const title=active ? (c.active?"停用":"启用") : changeQuota?"调整月额度":"修改有效期";
  modal(active ? title+"订阅码" : title,(c.label || "未命名")+" · "+c.masked, "确认"+title,async()=>{
    const payload={id:c.id,action};
    if(active) payload.active=!c.active;
    else if(changeQuota) payload.quota=Number(control.value);
    else payload.expiresOn=control.value;
    await request("change",payload);
    $("editor").close();
    notify("操作成功");
    await refresh();
  });
  let control;
  if(active) {
    if(c.active) $("confirm").classList.add("danger");
    $("summary").textContent=c.active?"停用后，该码将无法发起新请求。已产生的用量会保留。":
      "启用后仍受额度和有效期限制。"+(c.public?"可用时将自动公开展示。":"");
  } else if(changeQuota) {
    control=amount(c.quota);
    $("summary").textContent="本月已使用 "+fmt(c.used)+" Tokens。调整额度不会清零用量。";
  } else {
    const day=c.expiresAt ? chinaTime(new Date(Date.parse(c.expiresAt)-1).toISOString()).slice(0,10) : "";
    control=dateField(day,c.public);
    $("summary").textContent=c.public?"公开试用码必须有截止日期。":"留空表示长期有效。";
  }
}
$("editor").onclose = () => {
  $("fields").replaceChildren();
  $("cancel").textContent = "取消";
  submitAction = null;
};
$("close").onclick = $("cancel").onclick = ()=>$("editor").close();
$("editor").oncancel = e=>{ if ($("confirm").disabled) e.preventDefault(); };
$("change").onsubmit=async e=>{
  e.preventDefault();
  if($("confirm").disabled||!submitAction)return;
  $("confirm").disabled = $("close").disabled = $("cancel").disabled = true;
  $("changeError").textContent="";
  try { await submitAction(); }
  catch(err) {
    $("changeError").textContent=err.name==="TimeoutError"||err.name==="TypeError"?
      "响应中断，请关闭弹窗并刷新核实，避免重复操作。":err.message;
  } finally { $("confirm").disabled = $("close").disabled = $("cancel").disabled = false; }
};
window.addEventListener("pagehide",()=>lock());
window.addEventListener("pageshow",e=>{if(e.persisted)refresh();});
refresh();
