"use strict";
// 仅使用本地虚构数据。原型的模板回复和固定回放场景不连接模型或外部网站。
const e = escapeHTML;
const selector = byId("selector");
const intentBox = byId("intent");
const modal = byId("modal");
const key = "re-anchor:prototype:v2";
const clone = (value) => structuredClone(value);
const uid = () => crypto.randomUUID();
const timeText = (t) => new Date(t).toLocaleString("zh-CN", { hour12: false });
const intents = {
  group: "匹配此包裹内所有商品的编辑按钮，包含新增商品，排除收货信息。",
  one: "只匹配当前订单、当前包裹中指定商品的编辑按钮。",
  address: "只匹配当前订单的收货信息编辑按钮。",
};
const product = { kind: "product", order: targetId, parcel: parcelId, item: products[0].id };
const tidySteps = (list) =>
  list.map((s) => ({
    ...s,
    intent: stepLabel(s),
    fingerprint: s.fingerprint || {
      action: s.type,
      anchor: String(s.value ?? ""),
      unique: true,
      ...(s.type === "menu" && scenario === "menu"
        ? { path: '[data-order-row="' + s.value + '"] [data-command="expand"]' }
        : {}),
    },
  }));
function fingerprint(target, intent, scope, css, path) {
  return {
    intent,
    scope,
    selector: css,
    target: clone(target),
    steps: tidySteps(path),
    attributes: target.kind === "other" ? { path: target.path } : { role: "button", text: "编辑" },
    boundary: { page: "履约订单", roots: ["document"] },
    exclude: target.kind === "product" ? ["收货信息"] : [],
    allowNewRows: scope === "group",
    context: target.kind === "product" ? "订单详情 / 包裹明细 / 商品行" : "履约工作台",
    rule: scope === "group" ? "每行商品各命中一个编辑按钮，排除收货信息" : "仅命中指定对象一次",
    time: Date.now(),
  };
}
function task(name, fp) {
  return {
    id: uid(),
    name,
    versions: [fp],
    logs: [],
    interval: "month",
    next: 0,
    pending: false,
    authorized: false,
  };
}
function environment(name) {
  return { id: uid(), name, online: true, tasks: [], current: "" };
}
function defaults() {
  const initial = environment("店铺环境 A");
  const demo = task(
    "示例 · 包裹内商品编辑",
    fingerprint(product, intents.group, "group", '[data-package="package-1"] .item-edit', demoSteps),
  );
  initial.tasks.push(demo);
  initial.current = demo.id;
  return { envs: [initial, environment("店铺环境 B")], current: initial.id, snapshots: [] };
}
function readData() {
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved?.envs?.length) return saved;
  } catch {}
  return defaults();
}
const db = readData();
function persist() {
  if (mockOnly) return;
  try {
    localStorage.setItem(key, JSON.stringify(db));
  } catch {
    notify("浏览器未能保存数据，当前更改仅在本页有效。");
  }
}
const env = () => db.envs.find((item) => item.id === db.current);
const active = () => env().tasks.find((t) => t.id === env().current);
const latest = () => active()?.versions.at(-1);
const setText = (id, text) => {
  byId(id).textContent = text;
};
const show = (id, visible) => {
  byId(id).hidden = !visible;
};
const html = (id, content) => {
  byId(id).innerHTML = content;
};
const btn = (action, label, primary = false, disabled = false) =>
  `<button type="button" class="button ${primary ? "button-primary" : ""}" data-do="${action}" ${disabled ? "disabled" : ""}>${label}</button>`;
const empty = (text) => `<p class="hint">${e(text)}</p>`;
let toastTimer;
function notify(msg) {
  clearTimeout(toastTimer);
  setText("toast", msg);
  show("toast", true);
  toastTimer = setTimeout(() => show("toast", false), 2800);
}
function dialog(title, body) {
  setText("modal-title", title);
  html("modal-body", body);
  if (!modal.open) modal.showModal();
}
byId("modal-close").onclick = () => modal.close();
let view = "capture",
  target = null,
  preview = null,
  scope = "",
  initialIntent = "",
  shield = false,
  editingId = "",
  editingRevision = 0;
let operating = null,
  run = null,
  proposal = null,
  stop = false,
  paused = false,
  taskBusy = false;

const sessionPages = new Map();
const suggestions = () =>
  target?.kind === "product"
    ? [
        ["group", "包裹内所有商品"],
        ["one", "仅 " + target.item],
      ]
    : target?.kind === "address"
      ? [["address", "收货信息的编辑按钮"]]
      : [["single", "只匹配这个元素"]];
function possibleIntent(which) {
  return which === "single"
    ? "只匹配当前选定的页面元素"
    : which === "one"
      ? intents.one.replace("指定商品", target.item)
      : intents[which];
}
function defaultCSS(t, which, modern = false) {
  if (t.kind === "address") return `[data-order="${t.order}"] .address-edit`;
  if (t.kind === "other") return t.path;
  const prefix = which === "group" ? "" : `[data-order="${t.order}"] `;
  const item = which === "group" ? "" : ` [data-item="${t.item}"]`;
  const action = modern ? 'button[data-command="edit-product"]' : ".item-edit";
  return `${prefix}[data-package="${t.parcel}"]${item} ${action}`;
}
function alternateCSS(t, which) {
  if (t.kind !== "product") return t.alt || `[data-order="${t.order}"] .address-card button`;
  return defaultCSS(t, which)
    .replace(".item-edit", ".product-row button[data-op=edit-item]")
    .replace(/(\[data-item="[^"]+"\]) \.product-row/, "$1");
}
function possibleMatches(t, which) {
  if (t.kind === "other") return queryPage(t.path);
  if (t.kind === "address") return queryPage(`[data-order="${t.order}"] .address-card .address-edit`);
  const base = which === "group" ? "" : `[data-order="${t.order}"] `;
  return queryPage(`${base}[data-package="${t.parcel}"] [data-item] button`).filter(
    (n) => which === "group" || n.closest("[data-item]").dataset.item === t.item,
  );
}
function check(text, t, which) {
  let hits;
  try {
    hits = queryPage(text);
  } catch (error) {
    return { hits: [], error: "CSS 语法错误 · " + error.message };
  }
  const expected = possibleMatches(t, which);
  const wrong = hits.filter((n) => !expected.includes(n)).length;
  const missed = expected.filter((n) => !hits.includes(n)).length;
  const ok = expected.length > 0 && !wrong && !missed && (which === "group" || hits.length === 1);
  return { hits, expected, wrong, missed, ok };
}
function highlight(hits) {
  clearPreview();
  hits.forEach((n) => n.classList.add("match-highlight"));
  hits[0]?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
function detailSteps(list, index = -1, done = 0, fail = -1) {
  return list
    .map(
      (s, i) =>
        `<li class="step-item ${index === i ? "is-busy" : ""}" data-status="${fail === i ? "失败" : ""}"><span class="step-index">${i + 1}</span><span>${e(stepLabel(s))}</span><small>${fail === i ? "失败" : i === index ? "执行中" : i < done ? "完成" : view === "replay" && run ? "未执行" : "需唯一命中"}</small></li>`,
    )
    .join("");
}
function paintCapture() {
  if (mockOnly) return;
  header();
  const recording = phase !== "idle";
  const picking = phase === "capture";
  pageLayers.forEach((layer) => layer.classList.toggle("capture-mode", picking));
  setText("start-recording", recording ? "取消录制" : "开始录制");
  byId("mark-target").disabled = !recording || page.tableLoading || page.detailLoading;
  setText("mark-target", picking ? "取消点选" : "点选目标");
  byId("load-demo").disabled = recording;
  setText("step-state", `${recording ? "录制中 · " : ""}${steps.length} 步`);
  const next = demoSteps[steps.length];
  const hint = steps.every((s, i) => demoSteps[i]?.type === s.type && demoSteps[i].value === s.value) && next;
  setText(
    "guide",
    picking
      ? "点选页面上的目标。这次点击仅做标记，不会触发业务操作。"
      : recording
        ? hint
          ? "示例下一步 · " + stepLabel(next)
          : "目标出现后，点击「点选目标」并在页面上选中它。"
        : target
          ? "已标记目标。复验止于目标出现，不点击目标本身。"
          : "从订单列表开始录制，或载入示例，直接体验七步操作后的商品点选。",
  );
  show("step-details", steps.length > 0);
  html("steps", detailSteps(steps));
  show("intent-section", !scope);
  show("plan-section", !!scope);
  if (!scope) {
    setText(
      "intent-note",
      target
        ? "你想匹配哪些元素？选择建议或输入意图，再确认范围。"
        : "点选后，AI 会根据元素和所在区域推荐意图。有歧义时会继续追问。",
    );
    html(
      "suggestions",
      target
        ? suggestions()
            .map(([id, label]) => `<button class="choice" data-choice="${id}">${e(label)}</button>`)
            .join("")
        : "",
    );
    show("intent", !!target);
    show("intent-confirm", !!target);
  }
  library();
}
function blankDraft() {
  clearPreview();
  preview = null;
  steps = [];
  phase = "idle";
  target = null;
  scope = "";
  editingId = "";
  initialIntent = "";
  intentBox.value = "";
  selector.value = "";
  byId("ai-input").value = "";
  setText("ai-feedback", "");
  byId("step-details").open = false;
}
function shieldRefresh() {
  queryPage(".shield-hit").forEach((n) => n.classList.remove("shield-hit"));
  if (!shield || view !== "capture" || !latest()) return;
  const fp = latest();
  const result = check(fp.selector, fp.target, fp.scope);
  const hits = result.ok ? result.hits : localFallback(fp, result)?.hits || [];
  hits.forEach((n) => n.classList.add("shield-hit"));
}
function releaseShield() {
  shield = false;
  shieldRefresh();
}
async function userStep(step) {
  if (replaying || view !== "capture" || page.tableLoading || page.detailLoading || phase === "capture") return;
  invalidate();
  if (phase === "recording") steps.push(step);
  const pending = applyStep(step);
  paintCapture();
  const error = await pending;
  if (error && error !== "页面已重置") notify(error);
  if (view === "capture") {
    paintCapture();
    shieldRefresh();
  }
}
function changeScenario(value) {
  if (replaying) return;
  scenario = value;
  if (phase !== "idle") blankDraft();
  invalidate();
  resetPage();
  renderScenarioSelect();
  paintCapture();
  notify("已切换到" + scenarios[scenario] + "，回到列表起点");
}
function captureTarget(hit) {
  const node = hit.closest("button, a") || hit;
  const order = node.closest("[data-order]")?.dataset.order;
  if (node.dataset.op === "edit-item" || node.dataset.op === "edit-v2")
    target = {
      kind: "product",
      order,
      parcel: node.closest("[data-package]").dataset.package,
      item: node.dataset.value,
    };
  else if (node.dataset.op === "edit-address") target = { kind: "address", order };
  else target = { kind: "other", path: domPath(node), alt: domPath(node) + ":not([hidden])" };
  phase = "idle";
  highlight([node]);
  paintCapture();
  byId("intent-section").scrollIntoView({ block: "nearest" });
  if (matchMedia("(max-width: 760px)").matches) collapse(false);
}
function setupExample() {
  blankDraft();
  releaseShield();
  if (scenario === "missing") scenario = "baseline";
  resetPage();
  renderScenarioSelect();
  Object.assign(page, {
    number: 2,
    tab: "ready",
    store: "north",
    order: targetId,
    detailTab: "packages",
    parcel: parcelId,
  });
  generation++;
  renderOrders();
  renderDrawer();
  steps = clone(demoSteps);
  captureTarget(drawer.querySelector("[data-item] button"));
  notify("示例已定位第一件商品的编辑按钮，请确认意图");
}
byId("load-demo").onclick = setupExample;
byId("start-recording").onclick = () => {
  const start = phase === "idle";
  blankDraft();
  releaseShield();
  resetPage();
  if (start) phase = "recording";
  paintCapture();
  if (start && matchMedia("(max-width:760px)").matches) collapse(true);
};
byId("mark-target").onclick = () => {
  phase = phase === "capture" ? "recording" : "capture";
  paintCapture();
  if (phase === "capture" && matchMedia("(max-width:760px)").matches) collapse(true);
};
byId("reset-page").onclick = () => changeScenario(scenario);
byId("suggestions").onclick = (ev) => {
  const which = ev.target.dataset.choice;
  if (!which) return;
  intentBox.value = possibleIntent(which);
  setText("intent-note", "已填入建议，可继续修改。");
};
function invalidate() {
  clearPreview();
  preview = null;
  byId("save-selector").disabled = true;
  setText("preview-result", "请重新预览当前页面。");
  document.querySelectorAll(".plan b").forEach((el) => (el.textContent = "待预览"));
}
function clarify(message) {
  scope = "";
  invalidate();
  paintCapture();
  setText("intent-note", message);
  intentBox.focus();
}
function resolveIntent() {
  const text = intentBox.value.trim();
  if (!text || !target) return clarify("请先填写想要匹配的对象。");
  if (!initialIntent) initialIntent = text;
  if (target.kind === "product") {
    const group = /所有|每[一件个行]|全部|整组|同类|各行/.test(text);
    const one = /只选|指定|仅|这一件|单个|当前商品|这件/.test(text) || text.includes(target.item);
    if (
      one === group ||
      /在售|下架|售价|价格|库存|运费|删除/.test(text) ||
      (/收货|地址/.test(text) && !/排除|不要|不含|不包括/.test(text))
    ) {
      return clarify(
        "当前示例能区分商品和收货信息。你希望只选这件商品，还是包含未来新增的同包裹商品？请选择或改写意图。",
      );
    }
    scope = group ? "group" : "one";
  } else scope = target.kind === "address" ? "address" : "single";
  paintCapture();
  setText("summary-intent", text);
  const modern = !!drawer.querySelector('[data-command="edit-product"]');
  const primary = defaultCSS(target, scope, modern);
  const options = [
    primary,
    modern && target.kind === "product"
      ? primary.replace('button[data-command="edit-product"]', ".line-operation button")
      : alternateCSS(target, scope),
  ];
  html(
    "plans",
    options
      .map((css, i) => {
        const r = check(css, target, scope);
        return `<button data-css="${e(css)}" class="plan"><span>${i ? "结构与交互属性" : "优先路径"}<b>${r.hits.length} 项</b></span><code>${e(css)}</code></button>`;
      })
      .join(""),
  );
  selector.value = options.find((css) => check(css, target, scope).ok) || options[0];
  previewSelector();
  byId("plan-section").scrollIntoView({ block: "nearest" });
}
byId("intent-confirm").onclick = resolveIntent;
byId("edit-intent").onclick = () => clarify("可以修改意图并重新确认。");
byId("plans").onclick = (ev) => {
  const button = ev.target.closest("[data-css]");
  if (!button) return;
  selector.value = button.dataset.css;
  previewSelector();
};
function previewSelector() {
  const text = selector.value.trim();
  clearPreview();
  const result = check(text, target, scope);
  highlight(result.hits);
  preview = { ...result, text };
  document.querySelectorAll(".plan").forEach((p) => {
    p.setAttribute("aria-pressed", String(p.dataset.css === text));
    p.querySelector("b").textContent = check(p.dataset.css, target, scope).hits.length + " 项";
  });
  const report = byId("preview-result");
  report.className = "result-card " + (result.ok ? "is-success" : result.error ? "is-error" : "is-warning");
  report.textContent =
    result.error ||
    `命中 ${result.hits.length} 项 · ${result.ok ? "高亮符合预期吗？请核对后确认保存。" : result.expected.length ? "误命中 " + result.wrong + "，漏命中 " + result.missed + "。请调整方案。" : "请先回到目标所在页面。"}`;
  byId("save-selector").disabled = !result.ok;
}
selector.oninput = invalidate;
byId("preview-selector").onclick = previewSelector;
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    notify("已复制");
  } catch {
    dialog("手动复制", `<textarea readonly rows="6">${e(text)}</textarea>`);
    $("#modal-body textarea").select();
  }
}
byId("copy-selector").onclick = () => copyText(selector.value.trim());
byId("ask-ai").onclick = () => {
  const box = byId("ai-input"),
    msg = box.value.trim();
  if (!msg) return;
  box.value = "";
  if (/修复|改版|恢复/.test(msg)) {
    selector.value = defaultCSS(target, scope, scenario === "redesign");
    previewSelector();
    setText("ai-feedback", "已按当前页面调整路径，请核对高亮。");
    return;
  }
  intentBox.value = msg;
  clarify("已将调整写入意图草稿。确认意图后将重新生成候选并预览。");
};
byId("ai-input").onkeydown = (ev) => {
  if (ev.key === "Enter" && !ev.isComposing) byId("ask-ai").click();
};
byId("save-selector").onclick = () => {
  const text = selector.value.trim();
  if (!preview?.ok || text !== preview.text || !check(text, target, scope).ok) return invalidate();
  const fp = fingerprint(target, intentBox.value.trim(), scope, text, steps);
  fp.originalIntent = initialIntent;
  fp.sampleCount = preview.hits.length;
  const current = active();
  const name =
    scope === "group"
      ? "包裹商品 · 整组编辑"
      : scope === "one"
        ? target.item + " · 商品编辑"
        : fp.intent.slice(0, 20);
  if (current && current.id === editingId) {
    if (current.versions.length !== editingRevision) {
      return notify("指纹已换版，请从指纹库重新载入最新版本再编辑。");
    }
    current.name = name;
    updateVersion(current, fp, "手动调整");
  } else {
    const item = task(name, fp);
    env().tasks.unshift(item);
    env().current = item.id;
    editingId = item.id;
  }
  editingRevision = active().versions.length;
  persist();
  shieldRefresh();
  library();
  notify("指纹已保存。可体验屏蔽、保存现场或回放。");
  byId("library").scrollIntoView({ block: "nearest" });
};

function options(list, selected) {
  return list
    .map((o) => `<option value="${e(o.id)}" ${o.id === selected ? "selected" : ""}>${e(o.name)}</option>`)
    .join("");
}
function taskList() {
  return `<div class="task-line"><select data-field="task" aria-label="选择已保存的任务" ${taskBusy ? "disabled" : ""}>${options(env().tasks, env().current)}</select><b class="dim">V${active().versions.length}</b></div>`;
}
function updateVersion(item, fp, reason) {
  const prev = item.versions.at(-1);
  if (JSON.stringify(prev.steps) !== JSON.stringify(fp.steps)) {
    item.authorized = false;
    item.pending = false;
    item.next = 0;
  }
  item.versions.push({ ...clone(fp), reason, time: Date.now() });
  proposal = null;
}
function library() {
  const fp = latest();
  html(
    "library",
    `<div class="row"><h2>指纹库</h2><span class="subtle">当前环境 · ${env().tasks.length} 个任务</span></div>` +
      (!fp
        ? empty("保存第一份指纹后，即可体验实时屏蔽和复验。")
        : `${taskList()}<p class="hint">${e(fp.intent)}</p>
    <div class="actions">${btn("inspect", "查看指纹")}${btn("shield", shield ? "关闭屏蔽" : "体验屏蔽", shield)}${btn("snapshot", "保存现场")}</div>
    ${shield ? empty("斜纹按钮已受保护。重新展开包裹，再点击商品和收货信息的编辑按钮对比。") : ""}
    ${btn("goto-run", "进入回放与自愈 →").replace('class="button', 'class="button wide')}`),
  );
  paintTimers();
}
function manage() {
  const current = env();
  dialog(
    "管理浏览器环境",
    `<p class="hint">此处模拟业务网站登录状态。环境内保存任务与版本，原型不读取真实 Cookie。</p>
    <label class="caption" for="env-name">当前环境名称</label><input id="env-name" maxlength="28" value="${e(current.name)}">
    <div class="actions">${btn("rename", "保存名称")}${btn("login", current.online ? "模拟登录过期" : "模拟重新登录")}${btn("remove-env", "删除空环境", false, db.envs.length < 2 || current.tasks.length > 0)}</div>
    <label class="caption" for="new-env">新环境</label><input placeholder="例如，独立测试环境" id="new-env" maxlength="28">
    <div class="actions">${btn("create-env", "创建并切换", true)}</div><div class="hint" id="env-status"></div>`,
  );
}
function header() {
  html("env", options(db.envs, db.current));
  byId("env").disabled = taskBusy || phase !== "idle" || page.tableLoading || page.detailLoading;
  byId("env-manage").disabled = byId("env").disabled;
  setText(
    "screen-mode",
    view === "replay" ? "回放现场 · 只读" : env().online ? "内置浏览器 · 模拟" : "模拟登录过期",
  );
  setText(
    "location",
    view === "replay"
      ? scenarios[scenario] + " / " + (active()?.name || "未选择任务")
      : "fulfillment.example / orders",
  );
  for (const b of document.querySelectorAll("[data-view]")) {
    b.setAttribute("aria-pressed", String(b.dataset.view === view));
    b.disabled = taskBusy && b.dataset.view !== view;
  }
  show("collapse", view === "capture");
}
function changeEnvironment(id) {
  if (taskBusy || phase !== "idle") return;
  if (view !== "capture") switchView("capture");
  sessionPages.set(env().id, { page: clone(page), scenario });
  blankDraft();
  releaseShield();
  db.current = id;
  const snapshot = sessionPages.get(id);
  scenario = snapshot?.scenario || "baseline";
  resetPage();
  if (snapshot) {
    page = { ...snapshot.page, tableLoading: false, detailLoading: false };
    renderOrders();
    renderDrawer();
  }
  renderScenarioSelect();
  header();
  paintCapture();
  persist();
}
byId("env").onchange = (ev) => changeEnvironment(ev.target.value);
byId("env-manage").onclick = manage;
function collapse(closed) {
  byId("shell").classList.toggle("collapsed", closed);
  setText("collapse", closed ? "‹ 展开采集" : "收起面板 ›");
  byId("collapse").setAttribute("aria-expanded", String(!closed));
}
byId("collapse").onclick = () => collapse(!byId("shell").classList.contains("collapsed"));
function switchView(to) {
  if (taskBusy || view === to || mockOnly) return;
  if (phase !== "idle" || page.tableLoading || page.detailLoading)
    return notify("请结束录制或等待页面加载完成。");
  if (view === "capture") {
    operating = {
      page: clone(page),
      scenario,
      hadPreview: !!preview,
      orderScroll: $(".board-scroll").scrollTop,
    };
    clearPreview();
  }
  view = to;
  document.body.dataset.mode = to;
  collapse(false);
  show("shell", to !== "lab");
  show("lab", to === "lab");
  show("capture-panel", to === "capture");
  show("run-panel", to === "replay");
  mock.inert = to !== "capture";
  standby();
  if (to === "capture") {
    page = operating.page;
    scenario = operating.scenario;
    renderOrders();
    renderDrawer();
    renderScenarioSelect();
    paintCapture();
    $(".board-scroll").scrollTop = operating.orderScroll;
    if (operating.hadPreview && scope) previewSelector();
    shieldRefresh();
  } else if (to === "lab") {
    window.caseLab.open(
      byId("lab"),
      db.snapshots.filter((s) => s.env === env().id),
    );
  } else {
    scenario = operating.scenario;
    run = null;
    proposal = null;
    resetPage(true);
    paintRun();
    tick();
  }
  header();
  byId("panel").scrollTop = 0;
  byId("shell").scrollTop = 0;
}
window.openWorkspace = () => switchView("capture");
byId("workspaces").onclick = (ev) => {
  const b = ev.target.closest("[data-view]");
  if (b) switchView(b.dataset.view);
};
function exportExample(fp) {
  const { intent, scope, selector, attributes, boundary, exclude, allowNewRows, context, rule } = fp;
  const target = scope === "group" ? { kind: "product", parcel: fp.target.parcel } : fp.target;
  return { intent, scope, selector, target, attributes, boundary, exclude, allowNewRows, context, rule };
}
function inspection() {
  const fp = latest();
  dialog(
    "元素指纹 · V" + active().versions.length,
    `<p class="hint">${e(fp.intent)}</p><strong>${e(fp.rule)}</strong>
  <p class="hint">示例指纹不含前置操作。当前任务另存 ${fp.steps.length} 个步骤的独立指纹。</p><pre>${e(JSON.stringify(exportExample(fp), null, 2))}</pre><details><summary>任务的前置步骤</summary><pre>${e(JSON.stringify(fp.steps, null, 2))}</pre></details><div class="actions">${btn("copy-fp", "复制示例 JSON")}${btn("edit-fp", "载入采集面板", true)}</div>`,
  );
}
function snapshotDialog() {
  const fp = latest();
  if (!page.parcel || fp?.target.kind !== "product") return notify("请先展开包裹，并选中已保存的商品指纹。");
  const root = drawer.querySelector(".drawer-panel");
  const local = root.cloneNode(true);
  local
    .querySelectorAll(".detail-summary, .address-card p, .drawer-tabs, .parcel-toggle")
    .forEach((n) => n.remove());
  local.querySelectorAll("*").forEach((n) => n.classList.remove("match-highlight", "shield-hit"));
  const keys = [];
  local.querySelectorAll("button").forEach((b) => {
    b.dataset.key = b.closest("[data-item]")?.dataset.item || "收货信息";
    keys.push(b.dataset.key);
  });
  const wanted = possibleMatches(fp.target, fp.scope).map((b) => b.closest("[data-item]")?.dataset.item);
  const snaps = db.snapshots.filter((s) => s.env === env().id);
  dialog(
    "保存局部现场",
    `<p class="hint">仅保留本机模拟包裹的局部结构。已移除收货人、电话与金额摘要。静态快照只验证局部匹配。</p>
    <label class="caption" for="append-id">保存到</label><select id="append-id"><option value="">新建现场用例</option>${options(snaps, "")}</select>
    <label class="caption" for="case-name">用例名</label><input id="case-name" value="${e(active().name)}" maxlength="50">
    <label class="caption" for="case-note">问题描述</label><input id="case-note" placeholder="例如，改版后漏选最后一行">
    <p class="hint">请独立标注预期对象，未选中的按钮视为应排除。</p>
    ${keys.map((k) => `<label class="check"><input type="checkbox" value="${e(k)}" ${wanted.includes(k) ? "checked" : ""}>${e(k)} · 编辑</label>`).join("")}
    <div class="actions"><button id="store-local" class="button button-primary">确认保存至测试用例集</button></div>`,
  );
  byId("append-id").onchange = (ev) => {
    byId("case-name").disabled = !!ev.target.value;
  };
  byId("store-local").onclick = () => {
    let group = snaps.find((s) => s.id === byId("append-id").value);
    if (!group) {
      group = { id: uid(), name: byId("case-name").value.trim() || active().name, env: env().id, versions: [] };
      db.snapshots.push(group);
    }
    group.versions.push({
      time: Date.now(),
      note: byId("case-note").value,
      scenario: scenarios[scenario],
      intent: fp.intent,
      selector: fp.selector,
      fp: clone(fp),
      actual: check(fp.selector, fp.target, fp.scope).hits.map(
        (n) => n.closest("[data-item]")?.dataset.item || (n.matches(".address-edit") ? "收货信息" : "其他"),
      ),
      html: local.outerHTML,
      expected: [...modal.querySelectorAll("input:checked")].map((n) => n.value),
    });
    modal.close();
    persist();
    notify("已保存现场 V" + group.versions.length + " · 可在测试用例集中核对");
  };
}
const cycles = { month: "每月", week: "每周", day: "每天", custom: "自定义天数", debug: "调试 · 30 秒" };
function nextDate(item) {
  const d = new Date();
  if (item.interval === "month") {
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + 1);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  } else if (item.interval === "debug") d.setSeconds(d.getSeconds() + 30);
  else d.setDate(d.getDate() + (item.interval === "week" ? 7 : item.interval === "custom" ? item.days : 1));
  return +d;
}
function paintTimers() {
  const item = active();
  const waiting = env().tasks.filter((x) => x.pending).length;
  show("due-badge", waiting > 0);
  setText("due-badge", waiting);
  html(
    "timer-mini",
    item?.authorized
      ? `<div class="row"><h2>定时检查</h2>${btn("advance", "模拟到期")}</div>` +
          empty(
            item.pending
              ? "等待执行 · 进入回放与自愈后只补一次"
              : cycles[item.interval] + " · 下次 " + timeText(item.next),
          )
      : "",
  );
  if (view !== "replay") return;
  html(
    "schedule",
    item
      ? `<div class="row"><h2>定时健康检查</h2>${btn("schedule-toggle", item.authorized ? "停止检查" : "授权并开启", false, taskBusy)}</div>
    <div class="task-line"><select aria-label="检查周期" data-field="cycle" ${taskBusy || item.authorized ? "disabled" : ""}>${options(
      Object.entries(cycles).map(([id, name]) => ({ id, name })),
      item.interval,
    )}</select>
    ${btn("advance", "模拟到期", false, taskBusy || !item.authorized)}</div>
    ${item.interval === "custom" ? `<label class="caption">间隔天数 <input type="number" value="${item.days || 14}" min="1" max="365" data-field="days" ${item.authorized || taskBusy ? "disabled" : ""}></label>` : ""}
    ${empty(item.authorized ? (item.pending ? "等待执行 · 同一任务仅补一次" : "下次 " + timeText(item.next) + " · 仅在此工作区执行") : "默认每月一次。运营期间只排队，错过多次只补一次。")}`
      : "",
  );
}
function tick() {
  if (mockOnly) return;
  let dirty = false;
  for (const item of env().tasks)
    if (item.authorized && !item.pending && item.next <= Date.now()) {
      item.pending = true;
      dirty = true;
    }
  if (dirty) {
    persist();
    paintTimers();
  }
  if (view !== "replay" || taskBusy || modal.open || !env().online || proposal) return;
  const item = env().tasks.find((t) => t.authorized && t.pending);
  if (item) {
    env().current = item.id;
    item.pending = false;
    item.next = nextDate(item);
    persist();
    executeRun("定时");
  }
}
function authorize(kind) {
  const recurring = kind === "定时";
  const fp = latest();
  const pathRisk =
    kind === "候选验证" && proposal?.stepIndex != null
      ? "前置步骤 " + (proposal.stepIndex + 1) + " 的定位依据发生变化，需重新核对和授权。"
      : "";
  if (!env().online) return notify("登录已过期，请在环境管理中模拟重新登录。");
  dialog(
    recurring ? "授权定时执行" : "本次回放授权",
    `<p class="hint">${e(env().name)} · ${e(active().name)} · V${active().versions.length}</p>
    <ol class="steps">${detailSteps(fp.steps) || "无前置步骤"}</ol>
    <div class="result-card">${e(pathRisk)}模拟风险检查 · ${fp.steps.some((s) => s.type === "search") ? "包含输入操作，请确认搜索内容与执行影响。" : "示例路径为浏览操作。"} 实际影响请自行核对。不会点击最终目标。</div>
    <label class="check"><input type="checkbox" id="accept">已检查上述操作，允许${recurring ? "以后按设定周期执行该路径" : "仅本次执行"}。</label>
    <div class="actions">${btn("dismiss", "取消")}<button class="button button-primary" id="permit" disabled>${recurring ? "确认开启" : "确认执行"}</button></div>`,
  );
  byId("accept").onchange = (ev) => {
    byId("permit").disabled = !ev.target.checked;
  };
  byId("permit").onclick = () => {
    if (!byId("accept").checked) return;
    modal.close();
    if (recurring) {
      const item = active();
      item.authorized = true;
      item.next = nextDate(item);
      persist();
      paintTimers();
    } else executeRun(kind);
  };
}

function standby() {
  show("standby", view === "replay" && !run);
  show("mock-surface", view !== "replay" || !!run);
  if (view !== "replay" || run) return;
  const fp = latest();
  html(
    "standby",
    `<section class="standby-card">
    <span class="local-chip">运营页面已隐藏 · 回放待命</span>
    <h2>${fp ? "检查即将执行的路径" : "当前环境暂无指纹"}</h2>
    ${empty(fp ? "开始后，此处将显示只读的回放过程。完成或终止后才能返回运营页面。" : "请返回浏览与采集，或切换到已有任务的环境。")}
    ${fp ? `<ol>${detailSteps(fp.steps)}</ol><div class="result-card">仅识别，不执行目标操作<br><strong>${e(fp.intent)}</strong></div>` : ""}
  </section>`,
  );
}
function paintRun() {
  standby();
  const t = active(),
    fp = latest();
  html(
    "run-config",
    !t
      ? empty("当前环境没有任务。请先在浏览与采集中保存指纹。") + btn("back", "返回采集")
      : `<div class="row"><h2>回放任务</h2><span class="subtle">只运行已确认版本</span></div>${taskList()}
    ${empty(fp.intent)}<label for="version-type" class="caption">回放页面场景</label>
    <select id="version-type" data-field="scenario" ${taskBusy ? "disabled" : ""}>${options(
      Object.entries(scenarios).map(([id, name]) => ({ id, name })),
      scenario,
    )}</select>
    <div class="actions">${taskBusy ? btn("pause", paused ? "继续" : "暂停") + btn("stop", "终止回放") : btn("run", "手动复验", true, !env().online) + btn("inspect-run", "查看版本")}</div>
    ${!env().online ? empty("登录已过期，任务暂停。返回浏览与采集后恢复业务登录。") : ""}`,
  );
  paintExecution();
  paintTimers();
  html(
    "run-versions",
    t
      ? `<div class="row"><h2>指纹版本</h2><span class="subtle">生效中 · V${t.versions.length}</span></div>` +
          t.versions
            .map(
              (
                v,
                i,
              ) => `<details><summary>V${i + 1} · ${e(v.reason || "首次确认")} · ${timeText(v.time)}</summary>
      ${empty(v.intent)}<code class="code">${e(v.selector)}</code><div class="actions">${i === t.versions.length - 1 ? "" : btn("restore-" + i, "回退到此版本", false, taskBusy)}</div></details>`,
            )
            .reverse()
            .join("")
      : "",
  );
  html(
    "history",
    t
      ? `<h2>运行记录</h2>` +
          (t.logs
            .map(
              (log, i) =>
                `<div class="run-card"><div class="row"><b>${e(log.kind)} · ${e(log.scene)} · V${log.version}</b><button class="link" data-log="${i}">详情</button></div>${e(log.result)}<div class="log-time">${timeText(log.time)}</div></div>`,
            )
            .join("") || empty("本任务还没有复验记录。"))
      : "",
  );
  header();
}
function paintExecution() {
  const r = run;
  html(
    "execution",
    !r
      ? ""
      : `<div class="row"><h2>${e(r.kind)} · ${paused ? "暂停" : taskBusy ? "执行中" : "本次结果"}</h2><span class="subtle">${r.done} / ${r.steps.length} 步</span></div>
    ${r.result ? `<div class="result-card ${r.ok ? "is-success" : "is-warning"}">${e(r.result)}</div>` : ""}
    ${
      proposal
        ? `<div class="result-card"><strong>L2 · AI 修复建议</strong>${empty(proposal.explanation)}<label for="candidate" class="caption">建议路径，可手动调整</label>
    <textarea rows="2" id="candidate" ${taskBusy ? "disabled" : ""}>${e(proposal.css)}</textarea>
    ${empty(proposal.verified ? "已验证候选。确认后才会生成新版本。" : "当前生效版本未变，请先复验候选。")}
    <div class="actions">${btn("test-fix", "验证候选", false, taskBusy)}${btn("publish", "确认修复", true, taskBusy || !proposal.verified)}${btn("reject", "拒绝", false, taskBusy)}</div></div>`
        : ""
    }
    <ol class="steps">${detailSteps(r.steps, r.index, r.done, r.failed)}</ol>`,
  );
  if (taskBusy) $(".step-item.is-busy")?.scrollIntoView({ block: "nearest" });
}
function localFallback(fp, result) {
  // 本原型仅在直接路径零命中时尝试第二条证据，冲突命中留给用户复核。
  if (result.error || result.hits.length || fp.target.kind !== "product") return null;
  const fallback = check(alternateCSS(fp.target, fp.scope), fp.target, fp.scope);
  return fallback.ok ? fallback : null;
}
function evaluateRun(fp, candidate) {
  const result = check(
    candidate && proposal.stepIndex == null ? proposal.css : fp.selector,
    fp.target,
    fp.scope,
  );
  highlight(result.hits);
  if (result.error) return result.error;
  if (!result.expected.length) return "待复核 · 缺少目标对象，不能仅凭 0 命中判断改版。";
  if (result.ok) {
    run.ok = true;
    if (candidate) {
      proposal.verified = true;
      return `候选验证通过 · 命中 ${result.hits.length} 项，尚未发布。`;
    }
    return `正常 · 命中 ${result.hits.length} 项，符合意图。${scenario === "count" && fp.scope === "group" ? "新增商品已包含。" : ""}无需 AI。`;
  }
  if (!candidate) {
    const fallback = localFallback(fp, result);
    if (fallback) {
      highlight(fallback.hits);
      run.ok = true;
      return `L1 · 原路径命中 ${result.hits.length} 项，按商品行和按钮属性找回 ${fallback.hits.length} 项。版本不变。`;
    }
  }
  const reason = `命中 ${result.hits.length} 项 · 误命中 ${result.wrong}，漏命中 ${result.missed}。`;
  if (candidate) return "候选未通过 · " + reason;
  if (fp.target.kind === "product") {
    const modern = !!drawer.querySelector('[data-command="edit-product"]');
    proposal = {
      css: modern ? defaultCSS(fp.target, fp.scope, true) : alternateCSS(fp.target, fp.scope),
      verified: false,
      explanation: modern
        ? "编辑按钮已移入操作容器。按商品编辑指令查找。"
        : "收紧到商品行的编辑操作，排除地址区的同名按钮。",
    };
    return "定位异常 · " + reason;
  }
  return "待复核 · " + reason + "请重新采集。";
}
async function executeRun(kind) {
  if (view !== "replay" || !latest() || !env().online || taskBusy) return;
  const candidate = kind === "候选验证";
  if (candidate && !proposal) return;
  if (candidate) proposal.verified = false;
  else proposal = null;
  const item = active(),
    fp = latest();
  taskBusy = true;
  stop = false;
  paused = false;
  replaying = true;
  run = {
    time: Date.now(),
    kind,
    scene: scenarios[scenario],
    steps: clone(fp.steps),
    version: item.versions.length,
    index: -1,
    done: 0,
    failed: -1,
    durations: [],
    ok: false,
    result: "",
  };
  resetPage(true);
  paintRun();
  byId("panel").scrollTop = 0;
  const waitPause = async () => {
    while (paused && !stop) await wait(60);
  };
  try {
    for (const [i, step] of run.steps.entries()) {
      await waitPause();
      if (stop) break;
      run.index = i;
      paintExecution();
      const start = performance.now();
      if (step.type === "menu" && scenario === "menu") {
        const path = candidate && proposal.stepIndex === i ? proposal.css : step.fingerprint?.path;
        const correctPath = '[data-order-row="' + step.value + '"] [data-command="expand"]';
        const nodes = path ? queryPage(path) : [];
        if (
          nodes.length !== 1 ||
          nodes[0].dataset.command !== "expand" ||
          nodes[0].dataset.value !== step.value
        ) {
          run.failed = i;
          run.result = "前置第 " + (i + 1) + " 步定位异常 · 未能唯一定位原订单的操作菜单。目标未验证。";
          if (!candidate)
            proposal = {
              css: correctPath,
              verified: false,
              stepIndex: i,
              explanation:
                "「更多」已改成图标。仍按原订单号查找展开操作。验证前请重新授权，采纳后须重新开启定时检查。",
            };
          run.durations.push(Math.round(performance.now() - start));
          break;
        }
        step.fingerprint.path = path;
      }
      const error = await applyStep(step);
      run.durations.push(Math.round(performance.now() - start));
      if (error) {
        run.failed = i;
        run.result = `前置第 ${i + 1} 步失败 · ${error}。目标未验证，未更改指纹。`;
        break;
      }
      run.done++;
      await wait(160);
    }
    await waitPause();
    if (stop) run.result = "已终止 · 未继续执行，目标未验证。";
    else if (!run.result) run.result = evaluateRun(fp, candidate);
  } catch (error) {
    run.result = "待复核 · " + error.message;
  } finally {
    run.index = -1;
    item.logs.unshift(clone(run));
    item.logs = item.logs.slice(0, 40);
    replaying = false;
    taskBusy = false;
    paused = false;
    persist();
    paintRun();
    byId("execution").scrollIntoView({ block: "nearest" });
  }
}
function resetReplay() {
  proposal = null;
  run = null;
  resetPage(true);
  paintRun();
}
byId("panel").oninput = (ev) => {
  if (ev.target.id === "candidate") {
    proposal.verified = false;
    proposal.css = ev.target.value;
    $('[data-do="publish"]').disabled = true;
    clearPreview();
  }
};
byId("panel").onchange = (ev) => {
  if (taskBusy) return;
  const value = ev.target.value;
  switch (ev.target.dataset.field) {
    case "task":
      releaseShield();
      env().current = value;
      persist();
      if (view === "replay") resetReplay();
      else library();
      break;
    case "cycle":
      active().interval = value;
      active().days ||= 14;
      persist();
      paintTimers();
      break;
    case "days":
      active().days = Math.min(365, Math.max(1, Math.floor(Number(value)) || 1));
      persist();
      paintTimers();
      break;
    case "scenario":
      scenario = value;
      resetReplay();
      break;
  }
};
document.addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-do],button[data-log]");
  if (!b || b.disabled) return;
  if (b.dataset.log !== undefined) {
    const log = active().logs[Number(b.dataset.log)];
    return dialog(
      "历史记录 · " + timeText(log.time),
      empty(log.kind + " · " + log.scene + " · V" + log.version) +
        empty(log.result) +
        log.steps
          .map((s, i) =>
            empty(
              `${i + 1}. ${stepLabel(s)} · ${log.durations[i] === undefined ? "未执行" : (log.failed === i ? "失败 · " : "") + log.durations[i] + " ms"}`,
            ),
          )
          .join(""),
    );
  }
  const action = b.dataset.do,
    item = active();
  if (action.startsWith("restore-")) {
    const i = Number(action.slice(8));
    return dialog(
      "确认回退至 V" + (i + 1) + "？",
      empty("将创建新版本并保留历史记录。如果路径变化，需要重新授权。") +
        btn("rollback-" + i, "确认回退", true),
    );
  }
  if (action.startsWith("rollback-")) {
    const i = Number(action.slice(9));
    updateVersion(item, item.versions[i], "回退自 V" + (i + 1));
    modal.close();
    persist();
    resetReplay();
    return;
  }
  switch (action) {
    case "dismiss":
      modal.close();
      break;
    case "inspect":
      inspection();
      break;
    case "copy-fp":
      copyText(JSON.stringify(exportExample(latest()), null, 2));
      break;
    case "edit-fp": {
      modal.close();
      if (phase !== "idle") return notify("请先结束录制。");
      blankDraft();
      releaseShield();
      const fp = latest();
      steps = clone(fp.steps);
      target = clone(fp.target);
      editingId = item.id;
      editingRevision = item.versions.length;
      initialIntent = fp.originalIntent || fp.intent;
      intentBox.value = fp.intent;
      resolveIntent();
      if (scope) {
        selector.value = fp.selector;
        previewSelector();
      }
      break;
    }
    case "shield":
      if (phase !== "idle") return notify("请先结束录制。");
      shield = !shield;
      shieldRefresh();
      library();
      break;
    case "snapshot":
      snapshotDialog();
      break;
    case "goto-run":
      switchView("replay");
      break;
    case "back":
      switchView("capture");
      break;
    case "inspect-run":
      byId("run-versions").scrollIntoView({ block: "start" });
      byId("run-versions").querySelector("details").open = true;
      break;
    case "run":
      authorize("手动");
      break;
    case "schedule-toggle":
      if (item.authorized) {
        item.authorized = false;
        item.next = 0;
        item.pending = false;
        persist();
        paintTimers();
      } else authorize("定时");
      break;
    case "advance":
      if (item?.authorized) {
        item.next = Date.now() - 1;
        tick();
        paintTimers();
      }
      break;
    case "pause":
      paused = !paused;
      paintRun();
      break;
    case "stop":
      stop = true;
      paused = false;
      notify("正在终止，等待当前操作结束");
      break;
    case "test-fix":
      authorize("候选验证");
      break;
    case "reject":
      proposal = null;
      run.result += " 已拒绝候选，保留原版本。";
      item.logs[0].result = run.result;
      persist();
      paintRun();
      break;
    case "publish":
      if (!proposal?.verified) return;
      if (proposal.stepIndex != null) {
        const fp = clone(latest());
        fp.steps[proposal.stepIndex].fingerprint.path = proposal.css;
        updateVersion(item, fp, "L2 修复前置步骤");
      } else updateVersion(item, { ...latest(), selector: proposal.css }, "L2 人工确认");
      run.result = "已确认修复 · V" + item.versions.length + " 生效";
      item.logs[0].result += " 已采纳。";
      persist();
      paintRun();
      break;
    case "rename":
    case "create-env": {
      const create = action === "create-env";
      const name = byId(create ? "new-env" : "env-name").value.trim();
      if (!name || db.envs.some((x) => x.name === name))
        return setText("env-status", "请填写不重复的环境名称。");
      modal.close();
      if (create) {
        const added = environment(name);
        db.envs.push(added);
        changeEnvironment(added.id);
      } else {
        env().name = name;
        persist();
        header();
      }
      break;
    }
    case "remove-env": {
      if (env().tasks.length || db.envs.length < 2) return;
      modal.close();
      const old = env().id;
      changeEnvironment(db.envs.find((x) => x.id !== old).id);
      db.envs = db.envs.filter((x) => x.id !== old);
      sessionPages.delete(old);
      persist();
      header();
      break;
    }
    case "login":
      if (view === "replay" && !env().online) {
        modal.close();
        notify("请返回浏览与采集，再恢复业务登录");
        break;
      }
      env().online = !env().online;
      modal.close();
      persist();
      header();
      if (view === "replay") paintRun();
      notify(env().online ? "业务登录已恢复" : "模拟登录已过期，复验已暂停");
      break;
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || modal.open || view !== "capture") return;
  if (phase === "capture") {
    phase = "recording";
    paintCapture();
  } else if (page.menu) userStep({ type: "menu", value: page.menu, open: false });
});
document.body.classList.toggle("mock-only", mockOnly);
const requested = new URLSearchParams(location.search).get("scenario");
if (Object.hasOwn(scenarios, requested)) scenario = requested;
resetPage();
renderScenarioSelect();
if (!mockOnly) {
  persist();
  header();
  paintCapture();
  tick();
  setInterval(tick, 1000);
}
