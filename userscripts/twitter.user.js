// ==UserScript==
// @name         X 精简版(Minimal × Pake 合并)
// @namespace    https://github.com/typefully/minimal-twitter
// @version      2.1.7
// @description  适配 2026 新版 X 界面:无边框时间线、左侧栏悬停展开并与内容整体居中、时间线切换合并为单个图标、去广告与抽屉。
// @author       Minimal Theme (Typefully, MIT) × Pake (tw93, GPL-3.0) 合并精简
// @license      MIT
// @match        https://x.com/*
// @match        https://twitter.com/*
// @run-at       document-start
// @noframes
// @grant        GM_addStyle
// ==/UserScript==

/* 2.1.7 修复记录
 * [fix-4] 左侧栏加载时闪动/跳动,共有四个来源,一并处理:
 *         a) `nav { padding-top: 0 }` 是裸选择器,把左侧栏的 nav 也顶了 → 收窄成 nav:has([role=tablist])
 *         b) 切换按钮先克隆「历史」再改成「为你推荐」,中间态可见
 *            → 插入前一次画好(换 svg + 改标签),并加 visibility 闸门(data-ready)
 *         c) X 替换 nav 后靠 300ms 去抖重建,空档肉眼可见 → 改 rAF 合帧 + 幂等 ensure()
 *         d) document.querySelector("nav") 早期可能拿到时间线的 nav → 只认 nav[aria-label="主要"]
 *
 * 2.1.6 修复记录
 * [fix-1] @run-at document-start 时 document.body 仍为 null,
 *         observe(document.body) 会抛 TypeError 并中断脚本后续所有逻辑
 *         (去广告observer 建立失败、样式自愈逻辑根本没注册、后续代码不再执行)。
 *         现在统一用 whenBody() 等 body 出现后再跑依赖 DOM 的部分。
 * [fix-2] inject() 在 documentElement 都还没有时不再抛错。
 * [fix-3] 各功能块加上 safe() 包裹,单块失败不会再拖垮整体。
 * [note]  CFG.centerLayout 目前没有被任何代码读取(仅配置项),改了不会有变化。
 */

(function () {
  "use strict";

  /* =====================================================
   * 配置区(改完保存刷新即生效)
   * ===================================================== */

  const CFG = {
    timelineWidth: 800,        // 时间线宽度(px)
    hideRightColumn: true,     // 隐藏整个右侧趋势栏
    floatingSearch: true,      // 搜索框浮到右上角(先收起成图标,聚焦展开)
    searchWidth: 260,          // 搜索展开宽度(px)
    sidebarHoverExpand: true,   // 左侧栏悬停时展开文字
    sidebarExpandedWidth: 250, // 展开宽度(px)
    sidebarWide: false,        // false = 左侧栏只显示图标(宽屏也不展开文字)
    feedSwitch: true,          // 把「为你推荐/正在关注」合并成侧栏一个图标
    centerLayout: true,        // 预留:当前压缩布局已由 CSS 完成,此项尚未接入
    hideCompose: true,         // 隐藏侧栏的「帖子」按钮
    hideFloating: true,        // 隐藏右下角 Grok / 聊天 悬浮球
    suppressTooltips: true,    // 侧栏展开时屏蔽重复的原生提示气泡
    hideAds: true,             // 去广告
    hideDrawers: true,         // 隐藏私信/Grok 抽屉
    breakpoint: 1024,          // 低于该宽度完全交给 X 原生布局
  };

  // 左侧导航显隐。可用 key:
  //   home explore notifications messages connect calls grok history studio
  //   articles bookmarks lists communities premium jobs topics verifiedOrgs
  const SHOWN_ITEMS = [];                            // 强制显示(优先于隐藏)
  const HIDDEN_ITEMS = [
  "connect", "messages", "calls", "studio", "articles",
  "lists", "premium", "bookmarks", "jobs", "communities", "topics", "verifiedOrgs",
]; // 隐藏(主页/探索/通知/历史/个人资料/Grok 保留)

  // 每个 key 对应的链接特征,写 href 里的一段即可
  const ITEM_HREF = {
    home: "/home",
    explore: "/explore",
    notifications: "/notifications",
    messages: "/i/chat",
    connect: "/i/connect_people",
    calls: "/i/calls",
    grok: "/i/grok",
    history: "/i/history",
    studio: "/i/jf/creators/studio",
    articles: "/compose/articles",
    bookmarks: "/i/bookmarks",
    lists: "/lists",
    communities: "/communities",
    premium: "/premium",
    jobs: "/jobs",
    topics: "/topics",
    verifiedOrgs: "/verified-orgs",
  };

  // 额外隐藏:没有对应 key 的杂项入口(全局生效,注意别误伤正文链接)
  const EXTRA_HIDDEN_SELECTORS = [
    'a[href*="quick_promote_web"]',
    'a[href*="supergrok"]',
    'a[href*="/settings/monetization"]',
  ];

  /* =====================================================
   * 以下为实现,一般不需要改动
   * ===================================================== */

  const BP = CFG.breakpoint;
  const RAIL = "div.grid.grow > div:first-child";
  const MAIN_COL = "div:has(> main)";

  const hiddenKeys = Object.keys(ITEM_HREF).filter(
    (k) => HIDDEN_ITEMS.includes(k) && !SHOWN_ITEMS.includes(k)
  );

  /* ---- 1. 左侧导航项隐藏(侧栏 + 弹出菜单,两处都要) ---- */

  const navHideCss = hiddenKeys
    .map((key) => {
      const href = ITEM_HREF[key];
      return [
        `${RAIL} nav a[href*="${href}"]`,
        `[role="menu"] a[href*="${href}"]`,
        `[role="dialog"] a[href*="${href}"]`,
      ].join(",\n");
    })
    .map((sels) => `${sels} { display: none !important; }`)
    .join("\n");

  /* ---- 2. 主样式 ---- */

  const layoutCss = `
    /* 侧栏悬浮:脱离栅格流,展开时不重排帖子 */
    div.grid.grow > div:first-child {
      position: fixed !important;
      top: 0 !important;
      left: var(--mt-rail-left, 80px) !important;
      width: 72px !important;
      height: 100vh !important;
      z-index: 40 !important;
    }
    div.grid.grow > div:first-child > div {
      height: 100vh !important;
    }
    /* 图标列垂直居中 */
    div.grid.grow > div:first-child div[class*="container-type"] {
      justify-content: center !important;
    }
    div.grid.grow > div:first-child nav {
      flex: 0 0 auto !important;
    }

    /* 左侧轨道宽度固定,悬停展开时只做覆盖,不挤压内容 */
    div.grid.grow { grid-template-columns: 72px minmax(0, 1fr) !important; }

    /* 去掉所有边框:X 给 main 自带左右 1px 竖线,帖子/发帖框还有分隔线 */
    main,
    main article,
    main ul > li > div,
    main div[class*="border-divider"],
    main div[class*="border-b"],
    main div[class*="border-t"] {
      border-width: 0 !important;
      outline: none !important;
    }
    main article:hover,
    main ul > li > div,
    main ul > li > div:hover {
      border-width: 0 !important;
      box-shadow: none !important;
      background-color: transparent !important;
    }

    /* 主列 800px,居中 */
    ${MAIN_COL} { grid-template-columns: minmax(0, 1fr) 0 !important; }
    main {
      /* 时间线内部容器用这个变量限制宽度,覆盖后内容才会真正撑满 */
      --x-timeline-max-width: ${CFG.timelineWidth}px;
      width: ${CFG.timelineWidth}px !important;
      max-width: ${CFG.timelineWidth}px !important;
      margin: 0 auto !important;
    }
  `;

  const sidebarWideCss = CFG.sidebarWide
    ? ""
    : `
    /* 左栏保持纯图标:X 用 --x-sidebar-wide 在宽屏展开文字 */
    div[class*="app-frame"] {
      --x-sidebar-wide: 0 !important;
    }
  `;

  const rightColumnCss = !CFG.hideRightColumn
    ? ""
    : !CFG.floatingSearch
      ? `
    /* 右栏整列移除,不留搜索浮层 */
    ${MAIN_COL} > aside {
      display: none !important;
    }
  `
      : `
    /* 右栏整体隐藏,只把搜索框单独浮出来 */
    ${MAIN_COL} > aside {
      visibility: hidden !important;
      position: relative !important;
      z-index: 70 !important;
    }
    ${MAIN_COL} > aside form[role="search"] {
      visibility: visible !important;
      position: fixed !important;
      top: 8px;
      right: 12px;
      width: 40px !important;
      z-index: 70 !important;
      overflow: hidden;
      border-radius: 9999px;
    }
    ${MAIN_COL} > aside form[role="search"]:hover,
    ${MAIN_COL} > aside form[role="search"]:focus-within {
      width: ${CFG.floatingSearch ? CFG.searchWidth : 304}px !important;
      overflow: visible;
      box-shadow: 0 6px 22px rgba(0, 0, 0, 0.14);
      backdrop-filter: blur(12px);
    }
  `;

  const sidebarCss = !CFG.sidebarHoverExpand
    ? ""
    : `
    /* 侧栏悬停:铺满白色底,借用 X 自己的 --x-sidebar-expanded 变量展开文字 */
    ${RAIL} {
      z-index: 40;
    }
    ${RAIL}:hover,
    ${RAIL}:hover * {
      --x-sidebar-expanded: 1 !important;
    }
    ${RAIL}:hover > div {
      width: ${CFG.sidebarExpandedWidth}px;
      background: var(--bg-primary, #fff);
    }
    ${RAIL} nav {
      background: var(--bg-primary, #fff);
      scrollbar-width: none;
    }
    ${RAIL} nav::-webkit-scrollbar {
      width: 0;
      height: 0;
    }
  `;

  const tooltipCss =
    !CFG.sidebarHoverExpand || !CFG.suppressTooltips
      ? ""
      : `
    /* 文字已展开时,原生 tooltip 属于重复信息;只掐掉纯提示类浮层,菜单不受影响 */
    html:has(${RAIL}:hover) div[role="presentation"][data-align]:not(:has(a, button)) {
      display: none !important;
    }
  `;

  const chromeCss = `
    /* 侧栏杂项:*更多* 按钮、发帖按钮、右下角悬浮球 */
    nav button[aria-label="更多菜单项"],
    [aria-label="管理时间线"] {
      display: none !important;
    }
    ${CFG.hideCompose ? "#sidebar-compose-post { display: none !important; }" : ""}
    ${CFG.hideFloating
      ? `div[class*="shadow-popup"]:has(button[aria-label="展开 Grok"]),
         div[class*="shadow-popup"]:has(button[aria-label="聊天"]),
         #x-rewind { display: none !important; }`
      : ""}
  `;

  const tabsCss = !CFG.feedSwitch
    ? ""
    : `
    /* 隐藏原有的文字切换栏 */
    header [role="tablist"],
    header div:has(> [role="tablist"]) {
      display: none !important;
    }
    /* 只清掉"装着切换栏的那个 nav"的上内边距。
       原来写成裸 nav,会连左侧栏一起顶动 —— 加载时整列上下跳一下就是这个。 */
    nav:has([role="tablist"]) {
      padding-top: 0 !important;
    }

    /* 用按钮实现,但外观沿用 X 原生菜单项的 class */
    .mt-feed-switch {
      cursor: pointer;
      appearance: none;
      background: transparent;
      border: 0;
      padding: 0;
      font: inherit;
      color: inherit;
      text-align: left;
      /* 内容画完之前先不显示:避免"先克隆出历史、再改成为你推荐"的中间态被看见。
         不再用 :has([role=tablist]) 做 display 开关,那会让按钮整体闪进闪出。 */
      visibility: hidden;
    }
    .mt-feed-switch[data-ready="1"] {
      visibility: visible;
    }
  `;

  const adCss = !CFG.hideAds
    ? ""
    : `
    /* 推广内容:旧版容器 + 新版通过 /i/ads 标注的帖子 */
    [data-testid="placementTracking"],
    article:has(a[href*="/i/ads"]) {
      display: none !important;
    }
  `;

  const drawerCss = !CFG.hideDrawers
    ? ""
    : `
    [data-testid="DMDrawer"],
    [data-testid="chat-drawer-root"],
    [data-testid="GrokDrawer"] {
      display: none !important;
    }
  `;

  const motionCss = `
    @media (prefers-reduced-motion: no-preference) {
      ${MAIN_COL} > aside form[role="search"] {
        transition: width 0.18s ease, box-shadow 0.18s ease;
      }
      ${RAIL} > div {
        transition: width 0.16s ease;
      }
    }
  `;

  const css = `
    @media (min-width: ${BP}px) {
      ${layoutCss}
      ${sidebarWideCss}
      ${tabsCss}
      ${rightColumnCss}
      ${sidebarCss}
      ${tooltipCss}
    }
    ${navHideCss}
    ${chromeCss}
    ${adCss}
    ${drawerCss}
    ${motionCss}
  `.replace(/\n\s*\n+/g, "\n").trim();

  /* =====================================================
   * [fix-1] DOM 就绪工具
   * document-start 阶段 document.body === null,
   * 对它调用 MutationObserver.observe() / 读 innerText 都会失败。
   * 所以:样式可以立刻注入,其余逻辑等 body 出现。
   * ===================================================== */

  function whenBody(fn) {
    if (document.body) {
      fn();
      return;
    }
    let called = false;
    let mo = null;
    const done = () => {
      if (called || !document.body) return;
      called = true;
      if (mo) {
        mo.disconnect();
        mo = null;
      }
      document.removeEventListener("DOMContentLoaded", done, false);
      fn();
    };
    if (document.documentElement) {
      mo = new MutationObserver(done);
      mo.observe(document.documentElement, { childList: true, subtree: true });
    }
    document.addEventListener("DOMContentLoaded", done, false);
  }

  function safe(name, fn) {
    try {
      fn();
    } catch (e) {
      console.warn("[mt-x] " + name + " 初始化失败:", e);
    }
  }

  /* ---- 3. 注入(带自愈:样式节点被移除后自动补回) ---- */

  const STYLE_ID = "mt-x-minimal";
  let styleEl = null;

  function inject() {
    if (styleEl && styleEl.isConnected) return;
    if (typeof GM_addStyle === "function") {
      styleEl = GM_addStyle(css);
      if (styleEl && styleEl.nodeType === 1 && !styleEl.id) {
        try { styleEl.id = STYLE_ID; } catch (_) {}
      }
      if (styleEl && styleEl.isConnected) return;
    }
    const host = document.head || document.documentElement;
    if (!host) return; // [fix-2] 极早期连 documentElement 都没有,等下一次观察回调
    const el = document.getElementById(STYLE_ID) || document.createElement("style");
    el.id = STYLE_ID;
    el.textContent = css;
    host.appendChild(el);
    styleEl = el;
  }

  inject();

  // 只观察 documentElement 的直接子节点变化,开销可忽略
  const watchRoot = () => {
    if (!document.documentElement) {
      whenBody(watchRoot);
      return;
    }
    new MutationObserver(inject).observe(document.documentElement, { childList: true });
  };
  watchRoot();

  /* ---- 3.5 悬浮侧栏的定位 ---- */

  function initRail() {
    const syncRailLeft = () => {
      const grid = document.querySelector("div.grid.grow");
      if (!grid) return;
      const left = Math.round(grid.getBoundingClientRect().left);
      document.documentElement.style.setProperty("--mt-rail-left", left + "px");
    };
    syncRailLeft();
    addEventListener("resize", syncRailLeft, { passive: true });
    new MutationObserver(syncRailLeft).observe(document.documentElement, { childList: true });
  }

  /* ---- 4. 时间线切换:放在左侧菜单最下面,样式沿用原生菜单项 ---- */

  function initFeedSwitch() {
    const ICON_FOR_YOU =
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.2c.35 4.9 2.2 7.35 7.6 8.05-5.4.7-7.25 3.15-7.6 8.05-.35-4.9-2.2-7.35-7.6-8.05 5.4-.7 7.25-3.15 7.6-8.05z"/><path d="M18.4 14.2c.15 2.1.95 3.15 3.3 3.45-2.35.3-3.15 1.35-3.3 3.45-.15-2.1-.95-3.15-3.3-3.45 2.35-.3 3.15-1.35 3.3-3.45z"/></svg>';
    const ICON_FOLLOWING =
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.6 3.4a3.7 3.7 0 110 7.4 3.7 3.7 0 010-7.4zm7.6 1.8a3 3 0 110 6 3 3 0 010-6zM8.6 12.4c4 0 7.1 2.2 7.1 5.6v1.2H1.5v-1.2c0-3.4 3.1-5.6 7.1-5.6zm7.6 1c2.9 0 5.3 1.8 5.3 4.4v1.4h-4.7v-1.2c0-1.9-.7-3.4-1.9-4.5.4-.1.9-.1 1.3-.1z"/></svg>';

    // 只认主导航。原来用 document.querySelector("nav"),加载早期可能拿到时间线那个 nav,
    // 按钮会被插进错误容器,随后整块被 X 换掉 —— 表现为"出现→消失→再出现"。
    const feedNav = () =>
      document.querySelector('nav[aria-label="主要"]') ||
      [...document.querySelectorAll("nav")].find((n) => n.querySelector('a[href="/home"]')) ||
      null;

    const activeKind = () => {
      const active = document.querySelector('[role="tablist"] [role="tab"][aria-selected="true"]');
      return active?.getAttribute("data-pinned-timeline") || "for-you";
    };

    // 只改内容、不动结构;状态没变就一行 DOM 都不写
    const paint = (item, kind) => {
      if (item.dataset.mtKind !== kind) {
        item.dataset.mtKind = kind;
        const forYou = kind !== "following";
        // X 的菜单项里有 2 个叠在一起的 svg(hover 淡入淡出用),要一起换,否则会残留旧图标
        const icon = forYou ? ICON_FOR_YOU : ICON_FOLLOWING;
        for (const s of [...item.querySelectorAll("svg")]) s.outerHTML = icon;
        const label = item.querySelector("[data-mt-label]");
        if (label) label.textContent = forYou ? "为你推荐" : "正在关注";
        const tip = forYou ? "当前:为你推荐 · 点击切换到正在关注" : "当前:正在关注 · 点击切换到为你推荐";
        item.title = tip;
        item.setAttribute("aria-label", tip);
      }
      if (item.dataset.ready !== "1") item.dataset.ready = "1";
    };

    const toggle = () => {
      const tabs = [...document.querySelectorAll('[role="tablist"] [role="tab"]')];
      if (!tabs.length) return;
      const cur = tabs.find((t) => t.getAttribute("aria-selected") === "true");
      const target = tabs.find((t) => t !== cur) || tabs[0];
      target.click();
      setTimeout(ensure, 120);
      setTimeout(ensure, 420);
    };

    const build = (nav) => {
      const template =
        nav.querySelector('a[href*="/i/history"]') ||
        nav.querySelector('a[href*="/i/grok"]') ||
        nav.querySelector('a[href^="/"]');
      if (!template) return null;
      const item = document.createElement("button");
      item.type = "button";
      item.className = template.className + " mt-feed-switch";
      item.innerHTML = template.innerHTML; // 只搬结构,不搬 <a>
      // 标出标签节点:取最后一个"有文字且没有子元素"的节点
      let label = null;
      for (const el of item.querySelectorAll("*")) {
        if (!el.children.length && el.textContent.trim()) label = el;
      }
      if (label) label.setAttribute("data-mt-label", "");
      item.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      });
      return item;
    };

    let nav = null;

    // 幂等:X 换掉 nav 才重建,只是重排就挪回末尾,内容没变则什么都不做
    function ensure() {
      const tabs = document.querySelector('[role="tablist"]');
      let item = document.querySelector(".mt-feed-switch");
      if (!tabs) {
        if (item) item.dataset.ready = "0"; // 没有切换栏时先藏,但保留占位不塌
        return;
      }
      if (!nav || !nav.isConnected) nav = feedNav();
      if (!nav) return;
      if (!item || !item.isConnected) item = nav.querySelector(".mt-feed-switch");
      if (!item) {
        item = build(nav);
        if (!item) return;
        nav.appendChild(item); // 菜单最下面
      } else if (item.parentElement !== nav || nav.lastElementChild !== item) {
        nav.appendChild(item); // 被 X 重排了,挪回末尾,不重建
      }
      paint(item, activeKind());
    }

    // 用事件委托:X 换掉节点后绑在节点上的监听会丢
    if (!window.__mtFeedSwitchBound) {
      window.__mtFeedSwitchBound = true;
      document.addEventListener(
        "click",
        (e) => {
          if (!e.target || !e.target.closest) return;
          if (e.target.closest(".mt-feed-switch")) {
            e.preventDefault();
            e.stopPropagation();
            toggle();
          }
        },
        true
      );
    }

    ensure();

    // rAF 合帧:比原来 300ms 去抖少一段肉眼可见的空档,又不会把回调堆起来
    let scheduled = false;
    new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        ensure();
      });
    }).observe(document.body, { childList: true, subtree: true });
  }

  /* ---- 5. 去广告:新版广告只靠"广告"角标识别,需要 JS 判断 ---- */

  function initAds() {
    const AD_EXACT = /^(广告|Ad|Promoted|推广|赞助内容|Sponsored)$/;
    const AD_FOOTER = /^来自.{0,24}的广告$/;

    const isAdArticle = (art) => {
      // 第二种版式:底部有一行「来自 xxx 的广告」,可能是被拆开的多个 span
      const text = art.innerText || "";
      if (text) {
        for (const line of text.split("\n")) {
          if (AD_FOOTER.test(line.trim())) return true;
        }
      }
      const top = art.getBoundingClientRect().top;
      for (const el of art.querySelectorAll("span, a, div")) {
        if (el.children.length) continue;
        const t = (el.textContent || "").trim();
        if (!t || t.length > 26) continue;
        if (AD_FOOTER.test(t)) return true;
        if (AD_EXACT.test(t) && el.getBoundingClientRect().top - top < 96) return true;
      }
      return false;
    };

    const prune = (node) => {
      if (!(node instanceof Element)) return;
      const arts = node.matches("article") ? [node] : [...node.querySelectorAll("article")];
      for (const art of arts) {
        if (art.dataset.mtAd === "1") continue;
        if (isAdArticle(art)) {
          art.dataset.mtAd = "1";
          (art.closest("li") || art).style.setProperty("display", "none", "important");
        }
      }
    };

    prune(document.body);

    let queue = [];
    let raf = 0;
    const flush = () => {
      raf = 0;
      const nodes = queue;
      queue = [];
      for (const n of nodes) prune(n);
    };
    new MutationObserver((ms) => {
      for (const m of ms) {
        for (const n of m.addedNodes) if (n.nodeType === 1) queue.push(n);
      }
      if (queue.length && !raf) raf = requestAnimationFrame(flush);
    }).observe(document.body, { childList: true, subtree: true });
  }

  /* ---- 6. 启动:等 body 就绪后再跑依赖 DOM 的部分 ---- */

  whenBody(() => {
    safe("rail", initRail);
    if (CFG.feedSwitch) safe("feedSwitch", initFeedSwitch);
    if (CFG.hideAds) safe("ads", initAds);
  });
})();
