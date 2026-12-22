// ==UserScript==
// @name         X 精简版(Minimal × Pake 合并)
// @version      3.0.0
// @description  双版本兼容:新版(2026 Tailwind 布局)与旧版(React Native Web 布局)自动识别、分别适配。含无边框时间线、侧栏悬停展开、时间线切换合并、去广告与抽屉、左侧菜单显隐配置。新版全量后删除脚本内标注「旧版兼容,待删除」的整段即可。
// @author       Minimal Theme (Typefully, MIT) × Pake (tw93, GPL-3.0) 合并精简
// @license      MIT
// @match        https://x.com/*
// @match        https://twitter.com/*
// @match        https://mobile.twitter.com/*
// @run-at       document-start
// @noframes
// @grant        GM_addStyle
// ==/UserScript==

/* 3.0.0 双版本兼容(2.1.7 之后全部变更合并)
 * 背景:X 同时灰度两代界面 —— 新版(Tailwind 类名布局,如 div.grid.grow、--x-timeline-max-width)
 *      与旧版(React Native Web,如 css- 与 r- 前缀哈希类、[data-testid=primaryColumn])。
 *      2.1.7 只适配新版,在旧版账号上选择器几乎全落空、整脚本形同未安装。
 * 改造(最终形态):
 *  - 两代彻底隔离、无共用样式块:识别到新 DOM 只加载 mt-x-new(2.1.7 规则集),
 *    旧 DOM 只加载 mt-x-old(v1.3.1 规则集),两份样式永不同时存在。
 *    >>> 新版全量铺开后,删除标注「旧版兼容,待删除」的三段即可 <<<
 *  - 时间线切换:仅新版主页把「为你推荐/正在关注」合并为侧栏按钮并隐藏原生栏
 *    (html[data-mt-route] 门控,搜索页/个人主页等标签栏不误伤);
 *    旧版保持原生标签栏原样,不隐藏、不生成按钮。
 *  - 旧版块只保留 v1.3.1 原版规则(去广告/抽屉用旧写法,导航隐藏走 banner
 *    范围,断点统一为 CFG.breakpoint);新版/共用规则一律不进旧版块。
 *  - 新版专属修复:main 定宽规则补 div.grid.grow 祖先作用域防误命中;
 *    媒体强制可见(opacity:1)防淡入丢失致 GIF/视频空白,仅新版生效。
 *  - 鲁棒性:样式注入失败自动回退手动注入并各自自愈(盯 <head> 子节点);
 *    EXTRA_HIDDEN_SELECTORS 接入生效;v1.3.1 的 SIDEBAR_REVEAL_DELAY 已移除。
 *  启动时控制台会打一行 `[mt-x] 界面代际: ...`,方便确认当前走的是哪一路。
 */

(function () {
  "use strict";

  /* =====================================================
   * 配置区(改完保存刷新即生效) —— 两版共用同一份配置
   * ===================================================== */

  const CFG = {
    timelineWidth: 800,        // 时间线宽度(px)
    hideRightColumn: true,     // 隐藏整个右侧趋势栏
    floatingSearch: true,      // 搜索框浮到右上角(先收起成图标,聚焦展开)
    searchWidth: 260,          // 搜索展开宽度(px)
    sidebarHoverExpand: true,  // 左侧栏悬停时展开文字
    sidebarExpandedWidth: 250, // 展开宽度(px,仅新版生效)
    sidebarWide: false,        // false = 左侧栏只显示图标(宽屏也不展开文字,仅新版有此变量)
    feedSwitch: true,          // 把「为你推荐/正在关注」合并成侧栏一个图标
    centerLayout: true,        // 预留:当前压缩布局已由 CSS 完成,此项尚未接入
    hideCompose: true,         // 隐藏侧栏的「帖子」按钮(旧版关时改为悬浮到右下角)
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

  // 每个 key 对应的链接特征,写 href 里的一段即可(两版共用同一映射:
  // 旧版 Premium 链接实际是 /i/premium_sign_up,含 /premium 子串,照样命中)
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
   * 【新版界面】2026 Tailwind 布局选择器(保留区,删旧版时留这里)
   * ===================================================== */

  const BP = CFG.breakpoint;
  const RAIL_NEW = "div.grid.grow > div:first-child";
  const MAIN_COL_NEW = "div:has(> main)";

  /* =====================================================
   * 【旧版界面】React Native Web 布局选择器
   * ★ 旧版兼容,待删除区(1/3):新版全量后删除本段常量、
   *   oldCss、armVariantWatch 的旧分支、whenBody 里的旧版启动分支。
   *   (旧版锚点已于 2026-12-22 在真实旧版页面上逐个实测命中)
   * ===================================================== */

  const OLD = {
    banner: 'header[role="banner"]',
    rightCol: '[data-testid="sidebarColumn"]',
    primaryCol: '[data-testid="primaryColumn"]',
  };

  // 旧版 banner 内额外杂项入口(取自 v1.3.1,只在旧版生效)
  const OLD_EXTRA_HIDDEN = [
    'header[role="banner"] a[data-testid="AppTabBar_Follow_Link"]',
    'header[role="banner"] a[href*="/i/history"][role="link"]',
    'header[role="banner"] a[href*="creators/studio"][role="link"]',
    'header[role="banner"] h1[role="heading"]',
    'header[role="banner"] a[href*="/i/verified-orgs-signup"][role="link"]',
    'header[role="banner"] a[href*="supergrok"][role="link"]',
    'header[role="banner"] a[href*="/i/grok/super"][role="link"]',
    'header[role="banner"] a[href*="/settings/monetization"][role="link"]',
    'header[role="banner"] a[href*="/i/premium_sign_up"][role="link"]',
  ];

  const hiddenKeys = Object.keys(ITEM_HREF).filter(
    (k) => HIDDEN_ITEMS.includes(k) && !SHOWN_ITEMS.includes(k)
  );

  /* ---- 1. 左侧导航项隐藏:按代际拆三路,各自跟随所属 CSS 块加载 ---- */

  // 弹出菜单 / 对话框:两代同构,常驻共用块
  const navHideSharedCss = hiddenKeys
    .map((key) =>
      [
        `[role="menu"] a[href*="${ITEM_HREF[key]}"]`,
        `[role="dialog"] a[href*="${ITEM_HREF[key]}"]`,
      ].join(",\n")
    )
    .map((sels) => `${sels} { display: none !important; }`)
    .join("\n");

  // 新版侧栏范围:只进 mt-x-new
  const navHideNewCss = hiddenKeys
    .map((key) => `${RAIL_NEW} nav a[href*="${ITEM_HREF[key]}"] { display: none !important; }`)
    .join("\n");

  // 旧版 banner 范围:只进 mt-x-old
  const navHideOldCss = hiddenKeys
    .map((key) => `${OLD.banner} nav a[href*="${ITEM_HREF[key]}"] { display: none !important; }`)
    .join("\n");

  const extraHideCss = EXTRA_HIDDEN_SELECTORS.map(
    (sel) => `${sel} { display: none !important; }`
  ).join("\n");

  /* ---- 2. 新版块的去广告/抽屉规则(原 2.1.7,随 mt-x-new 加载) ---- */

  const adCssNew = !CFG.hideAds
    ? ""
    : `
    /* 推广内容:容器本身隐藏(2.1.7 原样) */
    [data-testid="placementTracking"] {
      display: none !important;
    }
  `;

  const drawerCssNew = !CFG.hideDrawers
    ? ""
    : `
    [data-testid="DMDrawer"],
    [data-testid="chat-drawer-root"],
    [data-testid="GrokDrawer"] {
      display: none !important;
    }
  `;

  // 时间线切换按钮外观(仅新版生成按钮,随 mt-x-new 加载)
  const feedSwitchCss = `
    .mt-feed-switch {
      cursor: pointer;
      appearance: none;
      background: transparent;
      border: 0;
      padding: 0;
      font: inherit;
      color: inherit;
      text-align: left;
      /* 内容画完之前先不显示:避免"先克隆出历史、再改成为你推荐"的中间态被看见 */
      visibility: hidden;
    }
    .mt-feed-switch[data-ready="1"] {
      visibility: visible;
    }
  `.replace(/\n\s*\n+/g, "\n").trim();

  /* =====================================================
   * 【新版界面】专属样式(原 2.1.7,补了祖先作用域防旧版误命中)
   * ===================================================== */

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

    /* 主列居中:div:has(> main) 的作用域收进 div.grid.grow,
       否则在旧版也会命中 main 的父级(旧版无 grid 容器,该规则无效果但语义不干净) */
    div.grid.grow ${MAIN_COL_NEW} { grid-template-columns: minmax(0, 1fr) 0 !important; }
    div.grid.grow main {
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

  const rightColumnCssNew = !CFG.hideRightColumn
    ? ""
    : !CFG.floatingSearch
      ? `
    /* 右栏整列移除,不留搜索浮层 */
    div.grid.grow ${MAIN_COL_NEW} > aside {
      display: none !important;
    }
  `
      : `
    /* 右栏整体隐藏,只把搜索框单独浮出来 */
    div.grid.grow ${MAIN_COL_NEW} > aside {
      visibility: hidden !important;
      position: relative !important;
      z-index: 70 !important;
    }
    div.grid.grow ${MAIN_COL_NEW} > aside form[role="search"] {
      visibility: visible !important;
      position: fixed !important;
      top: 8px;
      right: 12px;
      width: 40px !important;
      z-index: 70 !important;
      overflow: hidden;
      border-radius: 9999px;
    }
    div.grid.grow ${MAIN_COL_NEW} > aside form[role="search"]:hover,
    div.grid.grow ${MAIN_COL_NEW} > aside form[role="search"]:focus-within {
      width: ${CFG.searchWidth}px !important;
      overflow: visible;
      box-shadow: 0 6px 22px rgba(0, 0, 0, 0.14);
      backdrop-filter: blur(12px);
    }
  `;

  const sidebarCssNew = !CFG.sidebarHoverExpand
    ? ""
    : `
    /* 侧栏悬停:铺满白色底,借用 X 自己的 --x-sidebar-expanded 变量展开文字 */
    ${RAIL_NEW} {
      z-index: 40;
    }
    ${RAIL_NEW}:hover,
    ${RAIL_NEW}:hover * {
      --x-sidebar-expanded: 1 !important;
    }
    ${RAIL_NEW}:hover > div {
      width: ${CFG.sidebarExpandedWidth}px;
      background: var(--bg-primary, #fff);
    }
    ${RAIL_NEW} nav {
      background: var(--bg-primary, #fff);
      scrollbar-width: none;
    }
    ${RAIL_NEW} nav::-webkit-scrollbar {
      width: 0;
      height: 0;
    }
  `;

  const tooltipCssNew =
    !CFG.sidebarHoverExpand || !CFG.suppressTooltips
      ? ""
      : `
    /* 文字已展开时,原生 tooltip 属于重复信息;只掐掉纯提示类浮层,菜单不受影响 */
    html:has(${RAIL_NEW}:hover) div[role="presentation"][data-align]:not(:has(a, button)) {
      display: none !important;
    }
  `;

  const tabsCssNew = !CFG.feedSwitch
    ? ""
    : `
    /* 隐藏原有的文字切换栏:仅主页生效 —— 用 html[data-mt-route="home"] 门控,
       否则搜索页筛选栏、个人主页标签等 header 内的 tablist 会被一并误杀。
       路由属性由 syncRouteAttr() 在启动时与每次 SPA 跳转时维护。 */
    html[data-mt-route="home"] header [role="tablist"],
    html[data-mt-route="home"] header div:has(> [role="tablist"]) {
      display: none !important;
    }
    /* 只清掉"装着切换栏的那个 nav"的上内边距(同样仅主页) */
    html[data-mt-route="home"] nav:has([role="tablist"]) {
      padding-top: 0 !important;
    }
  `;

  const chromeCssNew = `
    /* 侧栏杂项(新版):发帖按钮、右下角悬浮球 */
    ${CFG.hideCompose ? "#sidebar-compose-post { display: none !important; }" : ""}
    ${CFG.hideFloating
      ? `div[class*="shadow-popup"]:has(button[aria-label="展开 Grok"]),
         div[class*="shadow-popup"]:has(button[aria-label="聊天"]),
         #x-rewind { display: none !important; }`
      : ""}
  `;

  const motionCssNew = `
    @media (prefers-reduced-motion: no-preference) {
      div.grid.grow ${MAIN_COL_NEW} > aside form[role="search"] {
        transition: width 0.18s ease, box-shadow 0.18s ease;
      }
      ${RAIL_NEW} > div {
        transition: width 0.16s ease;
      }
    }
  `;

  const newCss = `
    /* 左侧导航项隐藏(新版侧栏范围,随 mt-x-new 一起加载) */
    ${navHideNewCss}
    /* 以下原共用块规则现只属新版:菜单/弹窗范围导航隐藏、
       杂项入口、管理时间线按钮、媒体防空白、去广告、抽屉、切换按钮外观 */
    ${navHideSharedCss}
    ${extraHideCss}
    [aria-label="管理时间线"] { display: none !important; }
    [data-testid="tweetPhoto"] img,
    [data-testid="tweetPhoto"] video,
    article video { opacity: 1 !important; }
    ${adCssNew}
    ${drawerCssNew}
    ${feedSwitchCss}
    @media (min-width: ${BP}px) {
      ${layoutCss}
      ${sidebarWideCss}
      ${tabsCssNew}
      ${rightColumnCssNew}
      ${sidebarCssNew}
      ${tooltipCssNew}
    }
    ${chromeCssNew}
    ${motionCssNew}
  `.replace(/\n\s*\n+/g, "\n").trim();

  /* =====================================================
   * 【旧版界面】专属样式 —— 兼容层,待删除区(2/3)
   * 取自 v1.3.1 旧版代码,逐条对齐上方 CFG:
   *  - 时间线宽度走 primaryColumn(旧版不消费 --x-timeline-max-width)
   *  - 断点由 v1.3.1 的 988/1000/1100 统一收敛到 CFG.breakpoint
   *  - 发帖按钮:hideCompose 时隐藏,否则保留旧版「悬浮到右下角」行为
   *  - 推广帖隐藏改为容器级(实测旧版 placementTracking 下已无 article 子层)
   * ===================================================== */

  const oldRightColCss = !CFG.hideRightColumn
    ? ""
    : !CFG.floatingSearch
      ? `
    /* 右栏整列移除 */
    ${OLD.rightCol} {
      display: none !important;
    }
  `
      : `
    /* 右栏整体收起(旧版靠 visibility + width:0,子元素 form 仍可浮出) */
    ${OLD.rightCol} {
      visibility: hidden;
      width: 0;
      margin: 0;
      padding: 0;
      z-index: 1;
    }
    ${OLD.rightCol} form[role="search"] {
      visibility: visible;
      position: fixed;
      top: 12px;
      right: 16px;
      width: auto;
      z-index: 70;
    }
    ${OLD.rightCol} form[role="search"] input[role="combobox"] {
      width: 150px;
    }
    /* 展开宽度收敛到 searchWidth,避免压住主内容(原 374px 会重叠) */
    ${OLD.rightCol} form[role="search"]:focus-within {
      width: ${CFG.searchWidth}px;
      backdrop-filter: blur(12px);
    }
    ${OLD.rightCol} form[role="search"] input:focus {
      width: 100% !important;
    }
    div[style*="left: -12px"] {
      left: unset;
    }
    div[style="left: -8px; width: 306px;"] {
      left: unset;
      width: ${CFG.searchWidth}px;
    }
  `;

  const oldHoverLabelCss = !CFG.sidebarHoverExpand
    ? ""
    : `
    /* 文字标签:默认透明占位,悬停整列时淡入 */
    ${OLD.banner} nav[role="navigation"] > * > div > div + div:last-child,
    [data-testid="SideNav_AccountSwitcher_Button"] > div:not(:first-child) {
      display: inline-block;
      opacity: 0;
      transition: 0.5s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    ${OLD.banner} nav[role="navigation"]:hover > * > div > div + div:last-child,
    [data-testid="SideNav_AccountSwitcher_Button"]:hover > div:not(:first-child) {
      opacity: 1;
    }
    ${OLD.banner} nav[role="navigation"]:hover > * > div {
      backdrop-filter: blur(12px);
    }
    /* 悬停热区:收回到链接内部,避免撑破 overflow 容器产生横向滚动条 */
    ${OLD.banner} nav[role="navigation"] > a {
      position: relative;
    }
    ${OLD.banner} nav[role="navigation"] > a::before {
      content: "";
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      left: 0;
    }
  `;

  const oldTooltipCss =
    !CFG.sidebarHoverExpand || !CFG.suppressTooltips
      ? ""
      : `
    html:has(${OLD.banner}:hover) div[role="presentation"][data-align]:not(:has(a, button)) {
      display: none !important;
    }
  `;

  const oldCss = `
    /* 左侧导航项隐藏(旧版 banner 范围,随 mt-x-old 一起加载) */
    ${navHideOldCss}
    /* 去广告/抽屉按旧版原版写法(v1.3.1),不与新版容器规则混用 */
    ${!CFG.hideAds ? `[data-testid="placementTracking"] article { display: none !important; }` : ""}
    ${!CFG.hideDrawers ? `[data-testid="DMDrawer"], [data-testid="chat-drawer-root"] { visibility: hidden !important; } [data-testid="GrokDrawer"] { display: none !important; }` : ""}
    /* 旧版 banner 内额外杂项入口 */
    ${OLD_EXTRA_HIDDEN.map((sel) => `${sel} { display: none !important; }`).join("\n")}

    @media (min-width: ${BP}px) {
      /* 时间线定宽居中(旧版锚点) */
      main[role="main"] {
        align-items: center;
        overflow-x: clip;
      }
      ${OLD.primaryCol} {
        width: ${CFG.timelineWidth}px !important;
        max-width: ${CFG.timelineWidth}px !important;
        margin: 0 auto;
      }
      ${OLD.primaryCol} > div > div:last-child,
      ${OLD.primaryCol} > div > div:last-child div:not([data-testid="dm-message-list-container"] *) {
        max-width: unset;
      }

      /* 切换栏:旧版保持原生「为你推荐/正在关注」标签原样,不隐藏、不合并到侧栏
         (feedSwitch 的合并行为仅新版启用,见 whenBody 的启动门控) */

      /* 左侧栏:固定定位 + 图标居中(悬停标签见 oldHoverLabelCss) */
      ${OLD.banner} {
        align-items: flex-start;
        position: fixed;
        left: 0;
      }
      ${OLD.banner} > div > div > div {
        justify-content: center !important;
        padding-top: 0;
        overflow-x: hidden;
      }
      ${OLD.banner} > div > div > div > div:last-child {
        margin-bottom: 0 !important;
      }
      [data-testid="SideNav_AccountSwitcher_Button"] {
        bottom: 12px;
      }
      ${OLD.banner} > div > div > div > div:first-child {
        flex-shrink: 1;
        overflow-y: auto;
      }
      ${oldHoverLabelCss}
      ${oldTooltipCss}

      ${oldRightColCss}

      /* 发帖按钮:hideCompose 时隐藏,否则沿用旧版悬浮到右下角 */
      ${CFG.hideCompose
        ? `[data-testid="SideNav_NewTweet_Button"] { display: none !important; }`
        : `[data-testid="SideNav_NewTweet_Button"] { position: fixed; right: 16px; bottom: 24px; }`}
    }

    /* 中间断点:导航固定后补回占位 */
    @media (min-width: ${BP}px) and (max-width: 1265px) {
      body {
        padding-left: 88px;
      }
    }

    /* 左侧栏:消除横向溢出(双保险) */
    ${OLD.banner} > div > div > div > div:first-child {
      overflow-x: hidden !important;
      overflow-y: auto !important;
      scrollbar-width: none !important;
    }
    ${OLD.banner} > div > div > div > div:first-child::-webkit-scrollbar {
      width: 0 !important;
      height: 0 !important;
      display: none !important;
    }

    /* 右下角悬浮球(旧版是裸 button,侧栏里的 Grok 是 <a> 不受影响) */
    ${CFG.hideFloating
      ? `button[aria-label="Grok"], button[aria-label="聊天"] { display: none !important; }`
      : ""}
  `.replace(/\n\s*\n+/g, "\n").trim();

  /* =====================================================
   * [fix-1] DOM 就绪工具
   * document-start 阶段 document.body === null,
   * 对它调用 MutationObserver.observe() / 读 innerText 都会失败。
   * 样式可以立刻注入,其余逻辑等 body 出现。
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

  /* ---- 界面代际检测(新版特征优先,旧版特征次之) ---- */

  function detectVariant() {
    if (document.querySelector("div.grid.grow")) return "new";
    if (
      document.querySelector('[data-testid="primaryColumn"]') ||
      document.getElementById("react-native-stylesheet") ||
      document.querySelector('header[role="banner"] [data-testid^="AppTabBar_"]')
    ) {
      return "old";
    }
    return "unknown";
  }

  let variant = "unknown";

  /* ---- 路由标记:切换栏只在主页隐藏,靠 <html data-mt-route> 门控 CSS ---- */

  function isHomeRoute() {
    const p = location.pathname;
    return p === "/home" || p === "/";
  }

  function syncRouteAttr() {
    try {
      const next = isHomeRoute() ? "home" : "other";
      if (document.documentElement.dataset.mtRoute !== next) {
        document.documentElement.dataset.mtRoute = next;
      }
    } catch (e) {}
  }

  // SPA 内跳转(pushState)不触发 popstate,ensure() 里的同步是主要更新渠道;
  // 这里再补一个 popstate 兜底(浏览器前进/后退)。
  addEventListener("popstate", syncRouteAttr, { passive: true });

  /* ---- 3. 注入(三份样式各一个 id,带自愈:节点被移除后自动补回) ---- */

  const cssRegistry = new Map(); // id -> text

  function injectCss(id, text) {
    cssRegistry.set(id, text);
    if (document.getElementById(id)) return;
    let el = null;
    try {
      if (typeof GM_addStyle === "function") {
        el = GM_addStyle(text);
        if (el && el.nodeType === 1) el.id = id;
      }
    } catch (e) {
      el = null; // GM_addStyle 抛错就走手动路径,绝不让整脚本陪葬
    }
    if (el && el.isConnected) return;
    const host = document.head || document.documentElement;
    if (!host) return; // 极早期连 documentElement 都没有,等下一次观察回调
    const node = el && el.nodeType === 1 ? el : document.createElement("style");
    node.id = id;
    if (!node.textContent) node.textContent = text;
    host.appendChild(node);
  }

  // 样式节点被 X/React 移除后补回:直接盯 <head> 的子节点变化
  // (只盯 documentElement 直属子节点会漏掉 head 内部的移除,这点已修)
  let selfHealStarted = false;
  function watchStyleSelfHeal() {
    if (selfHealStarted) return;
    selfHealStarted = true;
    const heal = () => {
      for (const [id, text] of [...cssRegistry]) {
        if (!document.getElementById(id)) {
          cssRegistry.delete(id);
          safe("reinject-" + id, () => injectCss(id, text));
        }
      }
    };
    const attach = () => {
      if (document.head) {
        new MutationObserver(heal).observe(document.head, { childList: true });
      }
      document.addEventListener("DOMContentLoaded", heal, { once: true });
    };
    if (document.head) attach();
    else document.addEventListener("DOMContentLoaded", attach, { once: true });
  }

  // 路由属性先落上,切换栏的门控样式从第一帧起就按当前页面生效(无闪动)
  syncRouteAttr();

  // 无共用块:代际样式等 armVariantWatch 识别完成后再注入对应版本的那一份
  watchStyleSelfHeal();

  /* =====================================================
   * 代际识别 + 隔离加载:检测到旧 DOM 只注入 mt-x-old,
   * 检测到新 DOM 只注入 mt-x-new,两份样式永不同时存在,
   * 也没有任何共用样式块,两代彻底隔离。
   * 页面解析早期就能在 <head> 里看到 react-native-stylesheet,
   * 通常第一轮观察即命中,代际样式仍赶在首绘前就位。
   * (删旧版时:删本函数的 old 分支与 mt-x-old 注入,保留 new 分支。)
   * ===================================================== */

  function armVariantWatch() {
    let done = false;
    const check = () => {
      if (done) return true;
      variant = detectVariant();
      if (variant === "new") {
        done = true;
        safe("inject-new", () => injectCss("mt-x-new", newCss));
        console.info("[mt-x] 界面代际: 新版(Tailwind 布局),已加载 mt-x-new");
        return true;
      }
      if (variant === "old") {
        done = true;
        safe("inject-old", () => injectCss("mt-x-old", oldCss));
        console.info("[mt-x] 界面代际: 旧版(React Native Web),已加载 mt-x-old");
        return true;
      }
      return false;
    };
    if (check()) return;
    const mo = new MutationObserver(() => {
      if (check()) mo.disconnect();
    });
    if (document.documentElement) {
      mo.observe(document.documentElement, { childList: true, subtree: true });
    }
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        if (!check()) mo.disconnect();
      },
      { once: true }
    );
  }

  armVariantWatch();

  /* ---- 4.【新版专属】侧栏悬浮定位 ---- */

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

  /* ---- 5.【两版共用】时间线切换:放在左侧菜单最下面 ---- */

  function initFeedSwitch() {
    const ICON_FOR_YOU =
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.2c.35 4.9 2.2 7.35 7.6 8.05-5.4.7-7.25 3.15-7.6 8.05-.35-4.9-2.2-7.35-7.6-8.05 5.4-.7 7.25-3.15 7.6-8.05z"/><path d="M18.4 14.2c.15 2.1.95 3.15 3.3 3.45-2.35.3-3.15 1.35-3.3 3.45-.15-2.1-.95-3.15-3.3-3.45 2.35-.3 3.15-1.35-3.3-3.45 2.35-.3 3.15-1.35-3.3-3.45 2.35-.3 3.15-1.35-3.3-3.45z"/></svg>';
    const ICON_FOLLOWING =
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.6 3.4a3.7 3.7 0 110 7.4 3.7 3.7 0 010-7.4zm7.6 1.8a3 3 0 110 6 3 3 0 010-6zM8.6 12.4c4 0 7.1 2.2 7.1 5.6v1.2H1.5v-1.2c0-3.4 3.1-5.6 7.1-5.6zm7.6 1c2.9 0 5.3 1.8 5.3 4.4v1.4h-4.7v-1.2c0-1.9-.7-3.4-1.9-4.5.4-.1.9-.9 1.3-.9z"/></svg>';

    // 只认主导航。原来用 document.querySelector("nav"),加载早期可能拿到时间线那个 nav,
    // 按钮会被插进错误容器,随后整块被 X 换掉 —— 表现为"出现→消失→再出现"。
    // (旧版同理:主 nav 的 aria-label 同样是「主要」,且含 /home 链接兜底)
    const feedNav = () =>
      document.querySelector('nav[aria-label="主要"]') ||
      [...document.querySelectorAll("nav")].find((n) => n.querySelector('a[href="/home"]')) ||
      null;

    // 只认主页时间线的 tablist:优先带 data-pinned-timeline 的那个;
    // 搜索页筛选栏、个人主页标签等不是时间线开关,一律不碰
    const homeTablist = () =>
      document.querySelector('[role="tablist"]:has([data-pinned-timeline])') ||
      // 主页兜底:新版 tablist 在 header 里,旧版在 primaryColumn 里(不在 header 下)
      (isHomeRoute()
        ? document.querySelector('header [role="tablist"]') ||
          document.querySelector('[data-testid="primaryColumn"] [role="tablist"]')
        : null);

    const activeKind = () => {
      const tl = homeTablist();
      const active = tl?.querySelector('[role="tab"][aria-selected="true"]');
      const pinned = active?.getAttribute("data-pinned-timeline");
      if (pinned) return pinned;
      // 旧版标签没有 data-pinned-timeline 时按文案推断选中项
      return /关注|following/i.test(active?.textContent || "") ? "following" : "for-you";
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
      if (!isHomeRoute()) return; // 非主页时侧栏按钮本就隐藏,双保险
      const tl = homeTablist();
      if (!tl) return;
      const tabs = [...tl.querySelectorAll('[role="tab"]')];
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

    // tablist/nav 缺失时的自限速重试:X 初始化会卸载再挂载它们,
    // 页面静默后没有新的 DOM 变化,光靠 MutationObserver 恢复不了
    let ensureRetryScheduled = false;
    function scheduleEnsureRetry() {
      if (ensureRetryScheduled) return;
      ensureRetryScheduled = true;
      setTimeout(() => {
        ensureRetryScheduled = false;
        ensure();
      }, 300);
    }

    // 幂等:X 换掉 nav 才重建,只是重排就挪回末尾,内容没变则什么都不做
    function ensure() {
      syncRouteAttr(); // SPA 跳转后立刻刷新门控属性,主页专属规则随之开关
      if (detectVariant() === "old") {
        // 旧版不做切换合并:原生标签栏保持原样,顺手清掉可能已建出的按钮
        const stray = document.querySelector(".mt-feed-switch");
        if (stray) stray.remove();
        return;
      }
      if (!isHomeRoute()) {
        const hidden = document.querySelector(".mt-feed-switch");
        if (hidden && hidden.dataset.ready !== "0") hidden.dataset.ready = "0";
        return; // 非主页:按钮藏起,原标签栏(搜索筛选等)保持原生显示
      }
      const tabs = homeTablist();
      let item = document.querySelector(".mt-feed-switch");
      if (!tabs) {
        if (item) item.dataset.ready = "0"; // 没有切换栏时先藏,但保留占位不塌
        scheduleEnsureRetry(); // 挂载回来立刻补画,避免页面静默后卡在隐藏态
        return;
      }
      if (!nav || !nav.isConnected) nav = feedNav();
      if (!nav) {
        scheduleEnsureRetry();
        return;
      }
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

    // rAF 合帧:比原来 300ms 去抖少一段肉眼可见的空刚,又不会把回调堆起来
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

  /* ---- 6.【两版共用】去广告:新版靠角标、旧版靠页脚文案,同一套判断 ---- */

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

  /* ---- 7.【旧版兼容】加载期兜底:拦截侧栏异步插入的推广/订阅卡片(源自 v1.3.1) ---- */

  function initPromoPruner() {
    const looksLikePromo = (el) => {
      if (!(el instanceof HTMLElement)) return false;
      const hasPromo = el.querySelector(
        'a[href*="premium"], a[href*="grok"], a[href*="monetization"], a[href*="verified-orgs"]'
      );
      const isNavPiece =
        el.querySelector('nav[role="navigation"], [data-testid^="AppTabBar_"]') ||
        el.querySelector('[role="navigation"]') ||
        el.closest('nav[aria-label="主要"]');
      return !!hasPromo && !isNavPiece;
    };
    const attach = () => {
      const header = document.querySelector('header[role="banner"]');
      if (!header) return false;
      new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            if (looksLikePromo(node)) node.style.display = "none";
          }
        }
      }).observe(header, { childList: true, subtree: true });
      return true;
    };
    if (!attach()) {
      document.addEventListener("DOMContentLoaded", attach, { once: true });
    }
  }

  /* ---- 8. 启动:等 body 就绪后再跑依赖 DOM 的部分 ---- */

  whenBody(() => {
    variant = detectVariant();
    if (variant !== "old") safe("rail", initRail); // 新版专属(initRail 内查不到 grid 时自行空转)
    // 时间线切换合并仅新版启用;旧版保持原生标签栏原样
    if (CFG.feedSwitch && variant !== "old") safe("feedSwitch", initFeedSwitch);
    if (CFG.hideAds) safe("ads", initAds); // 两版共用
    // 【旧版兼容】待删除的启动分支:推广卡片拦截仅旧版需要
    if (variant !== "new") safe("promoPruner", initPromoPruner);
  });
})();
