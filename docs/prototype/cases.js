/* The test workspace owns its fixtures and answers. It never modifies a captured task. */
(() => {
  "use strict";
  const escape = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  const clock = (t) => new Date(t).toLocaleTimeString("zh-CN", { hour12: false });
  const timeText = (v) => (Number.isFinite(+new Date(v)) ? clock(v) : String(v || ""));
  const elapsed = (n) => (n < 0.1 ? "<0.1 ms" : n.toFixed(1) + " ms");
  const selector = '[data-package="package-1"] .item-edit';
  const repaired = '[data-package="package-1"] button[data-command="edit-product"]';
  const intent = "识别包裹 01 内所有商品的编辑按钮，包含以后新增的商品。";
  const firstThree = ["CB-201", "CH-065", "PO-110"];
  const fixtures = [
    {
      id: "move",
      name: "换行后仍找同一件商品",
      category: "单项匹配",
      expected: ["CB-201"],
      intent: "只识别商品 CB-201 的编辑按钮。",
      selector: '[data-item="CB-201"] .item-edit',
      note: "商品从首行移至末行。核对业务标识，避免选中现在的第一行。",
    },
    {
      id: "wrong",
      name: "数量相同，误选了收货信息",
      category: "同名干扰",
      selector: ".old-edit",
      note: "旧样式同时用于收货信息与两件商品。旧选择器仍命中 3 项，实际有一错一漏。可试用修正版。",
      fix: selector,
    },
    {
      id: "grow",
      name: "同包裹新增第 4 件商品",
      category: "整组匹配",
      expected: [...firstThree, "AD-008"],
      note: "原有 3 件，现有 4 件。整组意图涵盖新增商品，全部命中应通过。",
    },
    {
      id: "local",
      name: "L1 · 局部结构变动",
      category: "本地自适应",
      note: "样式类已移除，商品行和按钮语义仍在。示例按商品行与按钮名称恢复，不写回原指纹。",
    },
    {
      id: "review",
      name: "L2 · 改版后人工确认",
      category: "模拟 AI 建议",
      note: "原有行结构及样式已变。可先试跑模拟 AI 候选，再决定是否更新此用例的测试版本。",
      fix: repaired,
    },
    {
      id: "missing",
      name: "前置回放找不到订单",
      category: "回放中断",
      note: "模拟筛选与翻页后的订单列表。第 4 步应在订单 SO-20261128-1042 缺失时停止，保留未执行状态。",
    },
    {
      id: "live",
      name: "异步出现后立即屏蔽",
      category: "交互检查",
      note: "局部样例异步插入并替换商品行。监听 DOM 后禁用目标，尝试点击所有编辑按钮，收货信息应仍可操作。",
    },
    {
      id: "frame",
      name: "双层 iframe → Open Shadow",
      category: "同源嵌套",
      note: "动态创建两层同源 iframe，进入最内层的开放 Shadow Root，再执行选择器。",
    },
    {
      id: "shadow",
      name: "Open Shadow → iframe",
      category: "同源嵌套",
      note: "在开放 Shadow Root 内插入同源 iframe，在它的文档内执行选择器。",
    },
    {
      id: "churn",
      name: "千行干扰与连续更新",
      category: "结构压力样例",
      note: "含 1,000 行其他包裹的同名按钮，替换目标区 20 次。统计全部轮次，耗时包含构建与查询，不能代表真实站点性能。",
    },
  ].map((f) => ({ expected: firstThree, intent, selector, ...f, key: "demo:" + f.id }));

  const state = { source: "demo", selected: { demo: fixtures[0].key }, saved: [], busy: false };
  const config = new Map();
  const runs = new Map();
  let root;
  const list = () => (state.source === "demo" ? fixtures : state.saved);
  const current = () => list().find((f) => f.key === state.selected[state.source]) || list()[0];
  const isSnapshot = (f) => Boolean(f.versions);
  const params = (f) => {
    const versions = f.versions;
    const latest = versions ? versions.length - 1 : 0;
    let c = config.get(f.key);
    if (!c) {
      c = { baseline: 0, target: latest, custom: null, accepted: false };
      config.set(f.key, c);
    }
    const base = versions ? versions[c.baseline] : f;
    const target = versions ? versions[c.target] : f;
    const original = c.accepted ? repaired : String(base.selector || "");
    const version =
      (versions ? `V${c.baseline + 1} → V${c.target + 1}` : c.accepted ? "V2" : "V1") +
      (c.custom != null && c.custom !== original ? " 试跑" : "");
    return { base, target, original, css: c.custom ?? original, version, c };
  };
  const getRuns = (f) => runs.get(f.key) || [];
  const last = (f) => {
    const r = getRuns(f)[0];
    if (!r) return null;
    const p = params(f);
    return r.css === p.css && r.version === p.version ? r : null;
  };
  const keys = (nodes) =>
    nodes.map((node, i) => node.getAttribute("data-key") || `无标识 ${node.localName} #${i + 1}`);
  function compare(expected, actual) {
    const missed = [...expected];
    const extra = [];
    for (const key of actual) {
      const pos = missed.indexOf(key);
      if (pos < 0) extra.push(key);
      else missed.splice(pos, 1);
    }
    const correct = [...expected];
    for (const k of missed) correct.splice(correct.indexOf(k), 1);
    return { actual, missed, extra, correct };
  }

  // Keep fixture markup and the expected object lists independent of one another.
  function fixtureHTML(id) {
    const items = id === "move" ? ["CH-065", "PO-110", "CB-201"] : ["CB-201", "CH-065", "PO-110"];
    if (id === "grow") items.push("AD-008");
    const products = items.map((sku, i) => {
      if (id === "review")
        return `<section><span>${sku}</span><span><button data-key="${sku}" data-command="edit-product">编辑</button></span></section>`;
      const cls = id === "local" ? "action" : "item-edit" + (i < 2 ? " old-edit" : "");
      return `<div data-item="${sku}">${sku}<span><button class="${cls}" data-key="${sku}">编辑</button></span></div>`;
    });
    return `<header>收货信息<button class="old-edit" data-key="收货信息">编辑</button></header>
      <main data-package="package-1">${products.join("")}</main>`;
  }
  function nestedRoot(container, id) {
    if (id === "frame") {
      const a = container.appendChild(document.createElement("iframe"));
      const doc = a.contentDocument;
      const b = doc.body.appendChild(doc.createElement("iframe"));
      b.contentDocument.body.attachShadow({ mode: "open" });
      return a.contentDocument.querySelector("iframe").contentDocument.body.shadowRoot;
    }
    if (id === "shadow") {
      container.attachShadow({ mode: "open" }).appendChild(document.createElement("iframe"));
      return container.shadowRoot.querySelector("iframe").contentDocument.body;
    }
    return container;
  }
  async function shieldCheck(box, css) {
    const touched = [];
    const blocked = [];
    const latency = [];
    let inserted;
    box.addEventListener("click", (e) => touched.push(e.target.dataset.key));
    const observer = new MutationObserver(() => {
      for (const button of box.querySelectorAll(css)) button.disabled = true;
      latency.push(performance.now() - inserted);
    });
    box.querySelectorAll(css); // Surface syntax errors before registering the observer.
    observer.observe(box, { childList: true, subtree: true });
    try {
      for (let round = 0; round < 2; round++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        box.innerHTML = fixtureHTML("live");
        inserted = performance.now();
        await Promise.resolve();
        const buttons = [...box.querySelectorAll("button")];
        for (const b of buttons) b.click();
        blocked.push(keys(buttons.filter((b) => b.disabled)));
      }
    } finally {
      observer.disconnect();
    }
    return {
      ok: touched.length === 2 && touched.every((k) => k === "收货信息"),
      note: `两次渲染分别禁用 ${blocked.map((r) => r.length).join("、")} 个按钮，插入至禁用用时 ${latency.map(elapsed).join("、")}。模拟点击回调触发 ${touched.length} 次，来自${touched.join("、") || "无"}。`,
    };
  }
  async function execute(f) {
    const { base, target, css, version } = params(f);
    const result = {
      version,
      css,
      time: Date.now(),
      expected: [...target.expected],
      notes: [],
      status: "通过",
      pass: true,
      stage: "原始匹配",
    };
    const start = performance.now();
    const mount = document.createElement("div");
    mount.hidden = true;
    try {
      let scope;
      if (isSnapshot(f)) {
        // Parsed in an inert template. Never insert saved HTML into the host page.
        const tpl = document.createElement("template");
        tpl.innerHTML = String(target.html || "");
        scope = tpl.content;
        if (base.intent !== target.intent)
          result.notes.push("版本间的意图有变化，按验证版本所标注的预期对象比对。");
      } else {
        if (f.id === "frame" || f.id === "shadow") document.body.appendChild(mount);
        scope = nestedRoot(mount, f.id);
        if (f.id === "missing") {
          result.stage = "前置回放";
          scope.innerHTML = '<div data-order="SO-20261128-1041"><button>更多</button></div>';
          const more = scope.querySelector('[data-order="SO-20261128-1042"] button');
          result.pass = !more;
          result.status = more ? "未按预期停止" : "按预期停止";
          result.notes.push(
            more ? "意外找到目标订单。" : "第 4 步「更多」失败。未找到订单 SO-20261128-1042，未执行目标匹配。",
          );
          return result;
        }
        if (f.id === "churn") {
          const unrelated = Array.from(
            { length: 1000 },
            (_, i) => `<div><button class="item-edit" data-key="其他-${i}">编辑</button></div>`,
          ).join("");
          scope.innerHTML = `<aside data-package="package-2">${unrelated}</aside><section></section>`;
          const targetBox = scope.querySelector("section");
          let accurate = 0;
          for (let i = 0; i < 20; i++) {
            targetBox.id = "detail-" + i;
            targetBox.innerHTML = fixtureHTML(i % 2 ? "move" : "baseline");
            const check = compare(result.expected, keys([...scope.querySelectorAll(css)]));
            if (!check.extra.length && !check.missed.length) accurate++;
          }
          result.pass = accurate === 20;
          result.notes.push(`连续更新 20 次，${accurate} 次完全一致。对象明细取最后一轮。`);
        } else if (f.id === "live") {
          const shield = await shieldCheck(scope, css);
          result.notes.push(shield.note);
          result.pass = shield.ok;
        } else {
          scope.innerHTML = fixtureHTML(f.id);
          if (f.id === "frame" || f.id === "shadow") {
            // Matchable decoy outside the intended boundary.
            mount.insertAdjacentHTML(
              "afterbegin",
              '<div data-package="package-1"><button data-key="外层干扰" class="item-edit">编辑</button></div>',
            );
          }
        }
      }
      let nodes = [...scope.querySelectorAll(css)];
      if (f.id === "local" && !isSnapshot(f) && !nodes.length && css === selector) {
        result.raw = compare(result.expected, []);
        result.stage = "L1 自适应";
        nodes = [...scope.querySelectorAll('[data-package="package-1"] [data-item] button')].filter(
          (n) => n.textContent.trim() === "编辑",
        );
        result.notes.push(`原 CSS 命中 0 项。L1 通过商品行与按钮名称找回 ${nodes.length} 项，沿用 V1。`);
      } else if (f.id === "review" && !isSnapshot(f) && css === repaired) {
        result.raw = compare(result.expected, keys([...scope.querySelectorAll(selector)]));
        result.stage = "L2 修复验证";
        result.notes.push(
          params(f).c.accepted
            ? "已更新此用例测试版本，其他工作区不受影响。"
            : "本次只验证候选。确认前仍保留原测试版本。",
        );
      }
      Object.assign(result, compare(result.expected, keys(nodes)));
      result.pass = result.pass && !result.extra.length && !result.missed.length;
      if (!result.pass) result.status = !isSnapshot(f) && f.id === "review" ? "需人工确认" : "未通过";
    } catch (e) {
      result.pass = false;
      result.status = e.name === "SyntaxError" ? "CSS 语法错误" : "执行失败";
      result.notes.push(e.message);
    } finally {
      mount.remove();
      result.duration = performance.now() - start;
    }
    return result;
  }

  async function run(all) {
    const group = all ? list() : [current()];
    if (state.busy || !group.length || !group[0]) return;
    state.busy = true;
    render();
    try {
      for (const f of group) {
        const r = await execute(f);
        runs.set(f.key, [r, ...getRuns(f)].slice(0, 30));
      }
    } finally {
      state.busy = false;
      render();
    }
  }
  const tag = (r) =>
    `<span class="lab-tag lab-${r ? (r.pass ? "pass" : "fail") : "idle"}">${r ? escape(r.status) : "未运行"}</span>`;
  const button = (id, text, primary = false, disabled = false) =>
    `<button type="button" class="button${primary ? " button-primary" : ""}" data-lab-action="${id}" ${disabled || state.busy ? "disabled" : ""}>${text}</button>`;
  function summary(items) {
    const all = items.map(last).filter(Boolean);
    const checked = all.filter((r) => r.actual);
    const sum = (k) => (checked.length ? checked.reduce((n, r) => n + r[k].length, 0) : "—");
    const stats = [
      ["已运行", all.length + " / " + items.length],
      ["通过", all.filter((r) => r.pass).length],
      ["未通过", all.filter((r) => !r.pass).length],
      ["误命中", sum("extra")],
      ["漏命中", sum("missed")],
      ["总耗时", all.length ? elapsed(all.reduce((n, r) => n + r.duration, 0)) : "—"],
    ];
    const accurate = checked.filter((r) => !r.missed.length && !r.extra.length).length;
    const rate = checked.length ? ((100 * accurate) / checked.length).toFixed(1) + "%" : "—";
    const stages = ["原始匹配", "L1 自适应", "L2 修复验证"]
      .map((stage) => {
        const tests = checked
          .map((r) => (stage === "原始匹配" ? r.raw || r : r.stage === stage ? r : null))
          .filter(Boolean);
        return tests.length
          ? stage + " " + tests.filter((r) => !r.missed.length && !r.extra.length).length + "/" + tests.length
          : "";
      })
      .filter(Boolean);
    return `<div class="lab-summary" aria-live="polite">${stats
      .map(
        ([label, n], i) =>
          `<div><span>${label}</span><strong class="${i === 1 ? "lab-green" : i > 1 && i < 5 && n > 0 ? "lab-red" : ""}">${escape(n)}</strong></div>`,
      )
      .join("")}
      <p class="lab-rate">对象集合准确率 <b>${rate}</b>（${accurate} / ${checked.length}） · 未执行匹配 ${items.length - checked.length}
      ${stages.length ? "　|　" + stages.join("　·　") : ""}</p></div>`;
  }
  function sidebar(items) {
    return `<nav class="lab-sidebar" aria-label="测试用例">
      <div class="lab-tabs">${[
        ["demo", "内置模拟", fixtures.length],
        ["snap", "现场快照", state.saved.length],
      ]
        .map(
          ([key, label, n]) =>
            `<button type="button" data-lab-source="${key}" aria-pressed="${state.source === key}" ${state.busy ? "disabled" : ""}>${label} <small>${n}</small></button>`,
        )
        .join("")}</div>
      <div class="lab-list">${
        items
          .map(
            (
              f,
              i,
            ) => `<button type="button" data-lab-index="${i}" aria-current="${current() === f}" ${state.busy ? "disabled" : ""}>
        <strong>${escape(f.name)}</strong><span>${escape(f.category || f.versions.length + " 个版本")}${tag(last(f))}</span></button>`,
          )
          .join("") || '<p class="lab-empty">还没有保存现场快照。</p>'
      }</div>
    </nav>`;
  }
  function versionPicker(f, name, label, index) {
    return `<label>${label}<select data-lab-version="${name}" ${state.busy ? "disabled" : ""}>${f.versions
      .map(
        (v, i) =>
          `<option value="${i}" ${index === i ? "selected" : ""}>V${i + 1} · ${escape(v.scenario)} ${escape(timeText(v.time))}</option>`,
      )
      .join("")}</select></label>`;
  }
  const pills = (items, style = "") =>
    items?.length
      ? items
          .slice(0, 12)
          .map((k) => `<span class="lab-pill ${style}">${escape(k)}</span>`)
          .join("") +
        (items.length > 12
          ? `<details><summary>另 ${items.length - 12} 项</summary>${items.slice(12).map(escape).join("、")}</details>`
          : "")
      : "—";
  const row = (label, items, style) =>
    `<div class="lab-row"><span>${label}</span><div>${pills(items, style)}</div></div>`;
  function results(r, target) {
    return `<section class="lab-results" aria-label="比对结果">
      <div class="lab-line"><h3>对象比对</h3>${r ? `<span class="lab-outcome">${tag(r)} ${escape(elapsed(r.duration))}</span>` : ""}</div>
      ${row("预期 · " + target.expected.length, target.expected)}
      ${
        !r
          ? '<p class="lab-hint">运行后按对象标识逐项比对。未执行匹配时不统计错漏。</p>'
          : `${
              r.actual
                ? row("命中 · " + r.actual.length, r.actual) +
                  row("正确 · " + r.correct.length, r.correct, "lab-blue") +
                  row("误命中 · " + r.extra.length, r.extra, "lab-pink") +
                  row("漏命中 · " + r.missed.length, r.missed, "lab-pink")
                : ""
            }
          ${r.raw ? `<p class="lab-hint">原始匹配命中 ${r.raw.actual.length} 项，误命中 ${r.raw.extra.length} 项，漏命中 ${r.raw.missed.length} 项。上方为 ${r.stage} 结果。</p>` : ""}
          ${r.notes.map((n) => `<p class="lab-hint">${escape(n)}</p>`).join("")}`
      }
    </section>`;
  }
  function history(f) {
    const rows = getRuns(f);
    if (!rows.length) return "";
    return `<section class="lab-history"><div class="lab-line"><h3>运行记录</h3><small>当前会话 · 最近 30 次</small></div>
      <div class="lab-table"><table><thead><tr><th>时间</th><th>版本</th><th>结果</th><th>命中</th><th>误命中</th><th>漏命中</th><th>耗时</th></tr></thead>
      <tbody>${rows
        .map(
          (r) => `<tr><td>${clock(r.time)}</td><td>${escape(r.version)}</td><td>${tag(r)}</td>
        <td>${r.actual?.length ?? "—"}</td><td>${r.extra?.length ?? "—"}</td><td>${r.missed?.length ?? "—"}</td>
        <td>${escape(elapsed(r.duration))}</td></tr>
        <tr><td colspan="7"><details><summary>${r.stage} · 查看本次选择器与对象</summary><code>${escape(r.css)}</code>
        ${r.raw ? row("原始漏命中", r.raw.missed) : ""}
        ${row("预期", r.expected)}${r.actual ? row("命中", r.actual) + row("误命中", r.extra) + row("漏命中", r.missed) : ""}
        ${r.notes.map(escape).join(" ")}</details></td></tr>`,
        )
        .join("")}</tbody></table></div></section>`;
  }
  function detail(f) {
    if (!f)
      return `<div class="lab-blank"><h2>把现场问题留作回归用例</h2>
      <p>在「浏览与采集」中保存脱敏快照。追加新版本后，可用原指纹中的 CSS 检查新结构。</p>
      ${button("workspace", "去履约工作台", true)}</div>`;
    const { base, target, css, c, version } = params(f);
    const r = last(f);
    const review = !isSnapshot(f) && f.id === "review";
    const stopped = !isSnapshot(f) && f.id === "missing";
    return `<div class="lab-line"><h2>${escape(f.name)}</h2>${button("one", "运行此用例", true)}</div>
      ${
        isSnapshot(f)
          ? `<p class="lab-hint">仅验证本地静态片段。片段之外的对象、回放和实时屏蔽不在比对范围内。</p>
        <div class="lab-versions">${versionPicker(f, "baseline", "指纹来源", c.baseline)}${versionPicker(f, "target", "验证快照", c.target)}</div>
        ${target.note ? `<p class="lab-hint">问题描述 · ${escape(target.note)}</p>` : ""}
        ${target.actual ? row("采集时命中", target.actual) : ""}
        <details class="lab-source"><summary>查看脱敏片段与路径</summary>
          <p>已记录 ${target.fp?.steps?.length ?? 0} 个前置步骤，本次不会执行。</p>
          ${target.fp?.steps?.length ? `<ol>${target.fp.steps.map((s) => `<li>${escape(s.intent || s.type)}</li>`).join("")}</ol>` : ""}
          <code>${escape(target.html)}</code></details>`
          : `<p class="lab-hint">${escape(f.note)}</p>`
      }
      <div class="lab-intent"><span>匹配意图</span>${escape(base.intent)}</div>
      ${
        stopped
          ? ""
          : `<div class="lab-code"><label for="lab-selector">${escape(version)} · 指纹 CSS</label>
        <textarea id="lab-selector" rows="2" spellcheck="false" ${state.busy ? "disabled" : ""}>${escape(css)}</textarea>
        <div class="lab-actions">${button("reset", "还原 CSS")}${f.fix && !c.accepted ? button("candidate", review ? "试跑模拟 AI 候选" : "试跑修正版") : ""}
        ${review && !c.accepted && css === repaired && r?.pass ? button("accept", "确认更新测试版本", true) : ""}
        ${review && c.accepted ? button("rollback", "回退到 V1") : ""}
        <small>修改仅对当前用例生效</small></div></div>`
      }
      ${results(r, target)}
      ${
        f.id === "live" && !isSnapshot(f) && r?.actual
          ? `<section class="lab-live">
        <div class="lab-line"><h3>尝试点击</h3>${button("shield", "关闭屏蔽")}</div>
        <p class="lab-hint" role="status">已屏蔽本次命中的按钮。点击未屏蔽的按钮可查看回调。</p>
        <div class="lab-actions">${["收货信息", "CB-201", "CH-065", "PO-110"]
          .map(
            (k) =>
              `<button class="button" data-lab-probe="${k}" ${r.actual.includes(k) ? "disabled" : ""}>${k} · 编辑</button>`,
          )
          .join("")}</div>
      </section>`
          : ""
      }
      ${history(f)}`;
  }
  function render() {
    const items = list();
    const scroll = root.querySelector(".lab-list")?.scrollTop || 0;
    const contentScroll = root.querySelector(".lab-detail")?.scrollTop || 0;
    root.innerHTML = `<div class="lab-inner">
      <div class="lab-line lab-bar"><div><h1>测试用例集</h1>
        <p>汇总当前来源下各用例的最近结果。耗时为本机样例执行时间。</p></div>
        <div class="lab-actions">${items.length ? button("workspace", "去履约工作台") : ""}${button("batch", state.busy ? "运行中…" : "批量运行 · " + items.length, true, !items.length)}</div>
      </div>${summary(items)}
      <div class="lab-columns">${sidebar(items)}<article class="lab-detail">${detail(current())}</article></div>
      <p class="lab-foot">内置样例使用虚构数据和局部规则。嵌套示例仅验证同源 iframe 和 Open Shadow DOM，未验证跨域或 Closed Shadow DOM。</p>
    </div>`;
    root.querySelector(".lab-list").scrollTop = scroll;
    root.querySelector(".lab-detail").scrollTop = contentScroll;
  }
  function click(e) {
    const b = e.target.closest("button");
    if (!b || state.busy) return;
    const f = current();
    const { labAction, labIndex, labSource } = b.dataset;
    if (b.dataset.labProbe) {
      root.querySelector(".lab-live p").textContent = b.dataset.labProbe + " 的编辑回调已触发。";
      return;
    }
    if (labAction === "shield") {
      const on = b.textContent === "开启屏蔽";
      b.textContent = on ? "关闭屏蔽" : "开启屏蔽";
      root.querySelectorAll("[data-lab-probe]").forEach((btn) => {
        btn.disabled = on && last(f).actual.includes(btn.dataset.labProbe);
      });
      root.querySelector(".lab-live p").textContent = on
        ? "已按最新匹配结果恢复屏蔽。"
        : "已解除屏蔽，可尝试点击所有按钮。";
      return;
    }
    if (labAction === "workspace") return window.openWorkspace?.();
    if (labAction === "batch") return run(true);
    if (labAction === "one") return run(false);
    if (labSource || labIndex != null) {
      if (labSource) state.source = labSource;
      else state.selected[state.source] = list()[Number(labIndex)].key;
      root.querySelector(".lab-detail").scrollTop = 0;
      if (labSource) root.querySelector(".lab-list").scrollTop = 0;
    } else if (f) {
      const { c } = params(f);
      if (labAction === "reset") c.custom = null;
      if (labAction === "candidate") {
        c.custom = f.fix;
        return run(false);
      }
      if (labAction === "accept" || labAction === "rollback") {
        c.accepted = labAction === "accept";
        c.custom = null;
        return run(false);
      }
    }
    render();
  }
  function change(e) {
    const name = e.target.dataset.labVersion;
    if (!name || state.busy) return;
    const { c } = params(current());
    c[name] = Number(e.target.value);
    c.custom = null;
    render();
  }
  function edit(e) {
    if (e.target.id !== "lab-selector") return;
    const f = current();
    params(f).c.custom = e.target.value;
    const { version, target } = params(f);
    root.querySelector(".lab-summary").outerHTML = summary(list());
    root.querySelector(".lab-list [aria-current=true] .lab-tag").outerHTML = tag(last(f));
    root.querySelector(".lab-code label").textContent = version + " · 指纹 CSS";
    root.querySelector(".lab-results").outerHTML = results(last(f), target);
    root.querySelector(".lab-live")?.remove();
    root.querySelector('[data-lab-action="accept"]')?.remove();
  }
  window.caseLab = {
    open(host, snapshots = []) {
      if (root !== host) {
        root = host;
        root.classList.add("lab-root");
        root.addEventListener("click", click);
        root.addEventListener("change", change);
        root.addEventListener("input", edit);
      }
      state.saved = snapshots
        .filter((s) => s.versions?.length)
        .map((s) => {
          const key = "snap:" + s.id;
          const saved = { ...s, key };
          const c = config.get(key);
          if (c && c.count !== s.versions.length) {
            c.target = s.versions.length - 1;
            c.baseline = Math.min(c.baseline, c.target);
            c.custom = null;
          }
          params(saved).c.count = s.versions.length;
          return saved;
        });
      render();
    },
  };
})();
