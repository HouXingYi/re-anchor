"use strict";

const $ = (selector) => document.querySelector(selector);
const byId = (id) => document.getElementById(id);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escapeHTML = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character],
  );
const money = (value) =>
  `¥${value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const clock = (time) => new Date(time).toLocaleTimeString("zh-CN", { hour12: false });

const targetId = "SO-20261128-1042";
const parcelId = "package-1";
const pageSize = 6;
const stores = { north: "北岸直营店", east: "东屿生活馆", outlet: "云桥折扣店" };
const statuses = { all: "全部订单", ready: "待发货", pending: "待付款", shipped: "已发货", closed: "已关闭" };
const scenarios = {
  baseline: "基准版",
  drift: "轻微改动",
  redesign: "页面改版",
  wrong: "同数错配",
  menu: "前置按钮改版",
  count: "数量变化",
  missing: "订单缺失",
};
const storeOptions = [
  { value: "all", label: "全部店铺" },
  ...Object.entries(stores).map(([value, label]) => ({ value, label })),
];
const scenarioOptions = [
  { value: "baseline", label: "基准版" },
  { value: "drift", label: "轻微改动" },
  { value: "menu", label: "前置按钮改版" },
  { value: "wrong", label: "同数错配" },
  { value: "redesign", label: "页面改版" },
  { value: "count", label: "命中数量变化" },
  { value: "missing", label: "订单缺失" },
];
const products = [
  { id: "CB-201", name: "编织快充线", spec: "岩灰色 · 1.5 米", price: 39, icon: "线" },
  { id: "CH-065", name: "65W 氮化镓充电器", spec: "珍珠白 · 双口", price: 129, icon: "充" },
  { id: "PO-110", name: "旅行收纳包", spec: "雾蓝色 · 标准款", price: 29, icon: "包" },
  { id: "AD-008", name: "USB-C 转接头", spec: "银色 · USB 3.0", price: 19, icon: "转" },
];
const orderRows = [
  ["1128-1098", "north", "杨女士", "67", "编织快充线", 78, "ready", "官网商城"],
  ["1128-1096", "east", "周先生", "10", "旅行收纳包", 58, "ready", "平台店铺"],
  ["1128-1091", "north", "许先生", "21", "65W 氮化镓充电器", 129, "ready", "移动商城"],
  ["1128-1088", "outlet", "唐女士", "76", "编织快充线", 39, "pending", "平台店铺"],
  ["1128-1081", "north", "宋女士", "07", "旅行收纳包", 87, "ready", "官网商城"],
  ["1128-1079", "east", "林先生", "68", "USB-C 转接头", 19, "shipped", "平台店铺"],
  ["1128-1074", "north", "蔡先生", "32", "编织快充线", 39, "ready", "移动商城"],
  ["1128-1070", "north", "郑女士", "53", "65W 氮化镓充电器", 258, "ready", "官网商城"],
  ["1128-1064", "outlet", "魏先生", "25", "迷你扩展坞", 159, "ready", "平台店铺"],
  ["1128-1060", "north", "赵女士", "86", "桌面理线夹", 38, "ready", "移动商城"],
  ["1128-1059", "north", "李先生", "71", "旅行收纳包", 58, "ready", "官网商城"],
  ["1128-1054", "east", "陈女士", "64", "旅行收纳包", 29, "closed", "平台店铺"],
  ["1128-1048", "north", "王先生", "17", "迷你扩展坞", 159, "ready", "平台店铺"],
  ["1128-1042", "north", "陈女士", "25", "编织快充线等 3 件商品", 197, "ready", "官网商城"],
  ["1128-1039", "north", "黄先生", "58", "编织快充线", 78, "ready", "官网商城"],
  ["1128-1035", "east", "高先生", "16", "旅行收纳包", 58, "ready", "移动商城"],
  ["1128-1021", "north", "何女士", "03", "USB-C 转接头", 38, "shipped", "移动商城"],
  ["1128-1016", "outlet", "邓先生", "55", "编织快充线", 39, "closed", "平台店铺"],
  ["1128-1011", "north", "顾女士", "70", "旅行收纳包", 29, "pending", "官网商城"],
].map(([number, store, customer, tail, item, total, status, channel], index) => ({
  id: `SO-2026${number}`,
  store,
  customer,
  phone: `138 **** ${number.slice(-2)}${tail}`,
  item,
  total,
  status,
  channel,
  time: `${String(15 - Math.floor(index / 4)).padStart(2, "0")}:${String(55 - index * 3).padStart(2, "0")}`,
}));

const mock = byId("mock-surface");
const workspace = byId("mock-workspace");
const drawer = byId("drawer");
const pageLayers = [workspace, drawer];
const mockAntd = window.mockAntd;
const selectState = new Map();
const mockOnly = new URLSearchParams(location.search).get("view") === "mock";
let scenario = "baseline";
let generation = 0;
let page;
let phase = "idle";
let steps = [];
let replaying = false;
const demoSteps = [
  { type: "tab", value: "ready" },
  { type: "store", value: "north" },
  { type: "page", value: 2 },
  { type: "menu", value: targetId, open: true },
  { type: "details", value: targetId },
  { type: "detail-tab", value: "packages" },
  { type: "package", value: parcelId, open: true },
];

function allOrders() {
  if (scenario === "missing")
    return orderRows.map((order) =>
      order.id === targetId
        ? { ...order, id: "SO-20261128-1041", customer: "黎女士", item: "旅行收纳包", total: 58 }
        : order,
    );
  if (scenario === "count")
    return orderRows.map((order) =>
      order.id === targetId
        ? { ...order, item: "编织快充线等 4 件商品", total: order.total + products[3].price }
        : order,
    );
  return orderRows;
}

function filteredOrders() {
  const query = page.query.trim().toUpperCase();
  const matching = allOrders().filter(
    (order) =>
      (page.tab === "all" || order.status === page.tab) &&
      (page.store === "all" || order.store === page.store) &&
      (!query || `${order.id} ${order.customer} ${order.item}`.toUpperCase().includes(query)),
  );
  return page.sort === "oldest" ? matching.reverse() : matching;
}

function visibleOrders() {
  const start = (page.number - 1) * pageSize;
  const rows = filteredOrders().slice(start, start + pageSize);
  return page.reordered ? rows.reverse() : rows;
}

function renderMockSelect(host, props) {
  const previous = selectState.get(host);
  if (previous?.value === props.value && previous.disabled === props.disabled) return;
  selectState.set(host, props);
  mockAntd.renderSelect(byId(host), props);
}

function renderStoreFilter() {
  renderMockSelect("store-filter-host", {
    id: "store-filter",
    label: "店铺筛选",
    className: "mock-store-select",
    value: page.store,
    options: storeOptions,
    disabled: replaying || page.tableLoading,
    onChange: (value) => userStep({ type: "store", value }),
  });
}

function renderScenarioSelect() {
  renderMockSelect("scenario-host", {
    id: "scenario",
    label: "测试场景",
    className: "mock-scenario-select",
    value: scenario,
    options: scenarioOptions,
    disabled: replaying,
    onChange: changeScenario,
  });
}

function renderOrders() {
  const counts = allOrders().reduce((result, order) => {
    result[order.status] = (result[order.status] || 0) + 1;
    return result;
  }, {});
  byId("order-tabs").innerHTML = Object.entries(statuses)
    .map(
      ([key, name]) =>
        `<button type="button" class="tab-button${key === page.tab ? " is-active" : ""}" data-op="tab" data-value="${key}" aria-pressed="${key === page.tab}">${name}<span>${key === "all" ? orderRows.length : counts[key]}</span></button>`,
    )
    .join("");
  renderStoreFilter();
  byId("order-search").value = page.query;
  const sort = byId("sort-orders");
  (sort.querySelector("span:last-child") || sort).textContent =
    page.sort === "oldest" ? "最早下单" : "最新下单";
  mockAntd.renderOrders(byId("orders-host"), {
    orders: visibleOrders(),
    statuses,
    stores,
    targetId,
    menuId: page.menu,
    loading: page.tableLoading,
    money,
  });
  workspace.querySelectorAll(".row-more").forEach((button) => {
    if (scenario === "menu") button.dataset.command = "expand";
    else delete button.dataset.command;
    button.setAttribute("aria-label", button.dataset.value + (scenario === "menu" ? " 展开操作" : " 更多操作"));
  });
  const total = filteredOrders().length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  byId("table-summary").textContent = page.tableLoading
    ? "正在加载订单…"
    : `共 ${total} 条 · 第 ${page.number} / ${pageCount} 页`;
  byId("pagination").innerHTML = Array.from(
    { length: pageCount },
    (_, index) =>
      `<button type="button" class="page-button${index + 1 === page.number ? " is-active" : ""}" data-op="page" data-value="${index + 1}" aria-label="第 ${index + 1} 页"${index + 1 === page.number ? ' aria-current="page"' : ""}>${index + 1}</button>`,
  ).join("");
}

function renderDrawer() {
  const order = allOrders().find((entry) => entry.id === page.order);
  drawer.hidden = !order;
  workspace.inert = Boolean(order);
  const itemCount = scenario === "count" && order?.id === targetId ? 4 : 3;
  mockAntd.renderDrawer(drawer, {
    order: order && { ...order, statusName: statuses[order.status], storeName: stores[order.store] },
    detailLoading: page.detailLoading,
    generation,
    detailTab: page.detailTab,
    openParcelId: page.parcel,
    scenario,
    money,
    parcels: [
      { id: parcelId, name: "包裹 01 · 主包裹", entries: products.slice(0, itemCount) },
      { id: "package-2", name: "包裹 02 · 补发包裹", entries: [products[3]] },
    ],
    onClose: () => {
      if (phase !== "capture") userStep({ type: "close-details" });
    },
  });
  // React 可能在两个工作区复用行节点，每次都重置模拟变体，避免回放样式污染运营页。
  const edits = drawer.querySelectorAll("[data-item] button");
  const wrong = scenario === "wrong" && edits.length > 0;
  edits.forEach((button, i) => {
    button.dataset.op = scenario === "redesign" ? "edit-v2" : "edit-item";
    button.classList.toggle(
      "item-edit",
      scenario !== "drift" && scenario !== "redesign" && !(wrong && i === edits.length - 1),
    );
  });
  drawer.querySelector(".address-edit")?.classList.toggle("item-edit", wrong);
  const address = drawer.querySelector(".address-card");
  if (wrong) address?.setAttribute("data-package", page.parcel);
  else address?.removeAttribute("data-package");
}

function resetPage(reordered = false) {
  page = {
    tab: "all",
    store: "all",
    query: "",
    number: 1,
    sort: "newest",
    menu: null,
    order: null,
    parcel: null,
    detailTab: "overview",
    tableLoading: false,
    detailLoading: false,
    reordered,
  };

  renderOrders();
  renderDrawer();
}

function stepLabel(step) {
  switch (step.type) {
    case "tab":
      return `切换到「${statuses[step.value]}」`;
    case "store":
      return `筛选店铺 · ${stores[step.value] || "全部店铺"}`;
    case "search":
      return step.value ? `搜索「${step.value}」` : "清除订单搜索";
    case "sort":
      return step.value === "oldest" ? "按最早下单排序" : "按最新下单排序";
    case "page":
      return `翻到第 ${step.value} 页`;
    case "menu":
      return `${step.open ? "打开" : "关闭"}订单 ${step.value} 的「更多」`;
    case "details":
      return "点击「查看详情」";
    case "close-details":
      return "关闭订单详情";
    case "detail-tab":
      return `切换到「${step.value === "packages" ? "包裹明细" : "订单概览"}」`;
    case "package":
      return `${step.open ? "展开" : "收起"}${step.value === parcelId ? "包裹 01" : "包裹 02"}`;
    default:
      return step.type;
  }
}

async function applyStep(step) {
  const { type, value } = step;
  const currentPage = page;
  if (["tab", "store", "search", "page", "sort"].includes(type)) {
    if (type === "page") {
      if (value > Math.ceil(filteredOrders().length / pageSize)) return `结果中没有第 ${value} 页`;
      page.number = value;
    } else {
      page[type === "search" ? "query" : type] = value;
      page.number = 1;
    }
    page.menu = null;
    page.tableLoading = true;
    renderOrders();
    await wait(replaying ? 210 : 280);
    if (currentPage !== page) return "页面已重置";
    page.tableLoading = false;
    renderOrders();
  } else if (type === "menu") {
    if (!visibleOrders().some((order) => order.id === value)) return `当前页找不到订单 ${value}`;
    page.menu = step.open ? value : null;
    renderOrders();
  } else if (type === "details") {
    if (page.menu !== value) return `订单 ${value} 的「更多」菜单未打开`;
    page.menu = null;
    page.order = value;
    page.detailTab = "overview";
    page.parcel = null;
    page.detailLoading = true;
    generation += 1;
    renderOrders();
    renderDrawer();
    await wait(replaying ? 280 : 420);
    if (currentPage !== page) return "页面已重置";
    page.detailLoading = false;
    renderDrawer();
  } else if (type === "close-details") {
    page.order = null;
    renderDrawer();
  } else if (type === "detail-tab") {
    if (!page.order || page.detailLoading) return "订单详情尚未打开";
    page.detailTab = value;
    page.parcel = null;
    renderDrawer();
  } else if (type === "package") {
    if (page.detailTab !== "packages") return "尚未进入包裹明细";
    page.parcel = step.open ? value : null;
    renderDrawer();
  }
  return null;
}

function queryPage(selectorText) {
  return pageLayers.flatMap((layer) => [...layer.querySelectorAll(selectorText)]);
}

function clearPreview() {
  for (const node of queryPage(".match-highlight")) node.classList.remove("match-highlight");
}

function domPath(node) {
  const parts = [];
  for (let current = node; current && current !== mock; current = current.parentElement) {
    if (current.id && !current.id.startsWith("detail-")) {
      parts.unshift(`#${CSS.escape(current.id)}`);
      break;
    }
    const matches = Array.from(current.parentElement.children).filter(
      (sibling) => sibling.tagName === current.tagName,
    );
    parts.unshift(
      `${current.tagName.toLowerCase()}${matches.length > 1 ? `:nth-of-type(${matches.indexOf(current) + 1})` : ""}`,
    );
  }
  return parts.join(" > ");
}

function isBusinessNode(node) {
  return pageLayers.some((layer) => layer.contains(node));
}

mock.addEventListener(
  "pointerdown",
  (event) => {
    if (phase === "capture" && isBusinessNode(event.target)) event.preventDefault();
  },
  true,
);
mock.addEventListener(
  "click",
  (event) => {
    if (!isBusinessNode(event.target)) return;
    if (event.target.closest(".shield-hit")) {
      event.preventDefault();
      event.stopPropagation();
      notify("已阻止这次编辑 · 屏蔽体验");
      return;
    }
    if (!replaying && phase !== "capture") return;
    event.preventDefault();
    event.stopPropagation();
    if (!replaying && !event.target.closest(".mock-drawer-mask")) captureTarget(event.target);
  },
  true,
);

mock.addEventListener("click", (event) => {
  if (!isBusinessNode(event.target)) return;
  const control = event.target.closest("[data-op]");
  if (!control) return;
  const type = control.dataset.op === "edit-v2" ? "edit-item" : control.dataset.op;
  if (type === "edit-item" || type === "edit-address") {
    notify(type === "edit-item" ? "已触发商品编辑" : "已触发收货信息编辑");
    return;
  }
  const raw = control.dataset.value;
  const value =
    type === "page" ? Number(raw) : type === "sort" ? (page.sort === "oldest" ? "newest" : "oldest") : raw;
  const step = { type, value };
  if (type === "menu") step.open = page.menu !== value;
  if (type === "package") step.open = page.parcel !== value;
  userStep(step);
});

byId("sort-orders").dataset.op = "sort";
byId("order-search").addEventListener("change", (event) =>
  userStep({ type: "search", value: event.target.value }),
);
byId("order-search").addEventListener("keydown", (event) => {
  if (event.key === "Enter") event.target.blur();
});
