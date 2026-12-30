# 工作区快捷图标改造 · 原子化实施方案（2026-12-30）

## 0. 需求与已确认口径（用户 10:27 前后确认）

1. “实时尺寸”是“实时持仓”的错别字；目标图标 = 便签、实时持仓、T-one、自动编程监控面板。
2. T-one 图标点击：与实时持仓一致，新标签页打开公网 `https://ir.stellarmistway.com/IRAI/t-one/`。
3. 自动编程监控面板：左侧菜单那一条删除，只保留工作区图标入口；点击图标直接打开原主面板 `auto-code-monitor`。
4. 预留规则：图标固定紧凑一组、不缩不换行；“工作区”文字放不下时自动缩短或隐藏；按 8 个图标位预留，超过 8 个收进“更多”菜单。
5. 实现方式：只改客户端插件；不动 DSH 壳层、不重启服务；重建插件前端产物后刷新页面即可。

## 1. 范围与边界

- 允许：新增/修改客户端插件；在 Harness 当前 profile 安装该插件；注入样式与 DOM 小组件。
- 不允许：改 `_upgrade/dsh-v0.2.1-rc.2/repo` 壳层源码、改 `apps/web` 产物、重启 3090/3092/8091、改交易/账本/清单/生产配置、发布/GitHub、POLICY/PIN、跳转登录态、读浏览器凭据。
- 非目标：不新做 T-one 页面、不改 T-one 数据链、不改自动编程监控面板内部功能、不改便签/实时持仓原逻辑。

## 2. 现状（已核实）

- 工作区标题行：`WorkspaceBrowser` 的 `.sectionHeader`，含“工作区”标签、搜索槽（`searchSlot`）、头部动作（筛选/新建）；`overflow:hidden; flex-wrap:nowrap`。
- 便签与实时持仓：由 `plugins/xllh-sticky-notes` 客户端插件在 `#xllh-sticky-toggle` / `#xllh-live-toggle` 注入（28×28，`color:inherit`，点击行为自带）。
- 自动编程监控面板：由 `plugins/ywz-auto-evolve` 注册 `sidebar.panellist`（`id=auto-code-monitor`，`label=自动编程监控面板`）+ `main` 面板；侧栏行是 `nav` 内 `button[aria-label="自动编程监控面板"]`。
- 图标打开主面板可调用客户端服务：`layout.selectPanel('auto-code-monitor')`；活跃态读 `layout.panelInfo`（`activePanelId`）。
- 侧栏默认宽 280 / 最小 264 / 最大 420；头部可容纳 4 个 28px 快捷图标（标题自动让位），拉宽后最多 8 个。

## 3. 方案（独立客户端插件，最小侵扰）

- 新建包 `@dsh-external/dsh-workspace-quick-icons`（目录 `test/dsh-workspace-quick-icons`），纯客户端逻辑 + 空 Host 入口。
- 不改 `xllh-sticky-notes` / `ywz-auto-evolve` 源码与测试：运行时把已存在的便签/实时持仓按钮**搬入**自建图标组；侧栏“自动编程监控面板”行用注入 CSS 隐藏（`nav button[aria-label="自动编程监控面板"]`），原插件继续注册 main，面板与既有入口行为不变。
- 图标组容器：`div#dsh-ws-quick-group`，插在 `searchSlot` 之前，`flex:none; display:flex; gap:2px; flex-wrap:nowrap`；图标 28×28、不缩不换行；颜色取搜索按钮计算色（与现有图标一致）。
- 4 个图标：便签（原按钮）、实时持仓（原按钮）、T-one（新建，`window.open(..., '_blank', 'noopener,noreferrer')`）、自动编程监控面板（新建，点击 `layout.selectPanel('auto-code-monitor')`，活跃态高亮 `--dsw-alias-brand-primary`）。
- 容量与预留：`MAX_SLOTS = 8`；每次布局先显示全部并保留“工作区”文字，放不下→隐藏文字，再放不下→从末尾把图标移入“更多”；始终不换行、不让单个图标落行；后续在插件 `ITEMS` 数组追加即可（>8 自动进“更多”）。
- “更多”菜单：仅在有隐藏项时显示按钮（`…`）；`position:fixed` 挂在 `body`（避开头部 `overflow:hidden`）；条目=隐藏图标（克隆原按钮 SVG + 文本），点击触发原按钮 `.click()`；支持 Esc/点外/滚动/resize 关闭。
- 幂等与自愈：`MutationObserver` + `ResizeObserver` + `rAF` 合并重算；头部重渲染/按钮重建后自动归位；侧栏折叠（宽度过小）时整组隐藏，展开后恢复。
- 清理：`ctx.effect` 返回清理函数，移除样式/组/菜单/监听/订阅；把便签/实时持仓按钮搬回原头部（`searchSlot` 之前），避免禁用插件后残留。
- 元数据：locale 中英文 meta（标题/描述）+ 原创 SVG 图标（≤256KiB），随包 `exports`/`files` 导出。

## 4. 原子实施步骤

1. 创建插件包骨架：`package.json`（`dsh.bundle.patch` + `dsh.client`，`inject` 含 runtime 与 ui-layout，`immediately:true`）、`cordis.patch.yml`（insert 行）、`index.js`（`export function apply(){}`）、`locale/zh.json`、`locale/en.json`、`icon.svg`。
2. 编写 `client.js`（`window.__ModuleLoader__.load` 工厂，`exports.inject=['layout']` + `exports.apply`）：
   - 样式（图标组、按钮、更多按钮、菜单、搜索槽最小宽 28、隐藏侧栏监控面板行、`--dsw-*` 主题令牌）。
   - `findHeader()`（搜索按钮→`[class*="searchSlot"]`→`sectionHeader`）、`reconcile()`（建组/搬按钮/排序/颜色/布局/活跃态）、`relayout()`（标签与容量算法）、`more` 菜单、活跃态订阅、事件监听、清理。
3. 写静态契约测试 `test/client-shape.test.mjs`（加载格式、inject、标签、URL、面板 id、MAX_SLOTS、隐藏规则、无危险 API）。
4. 本地检查：`node --check`、JSON 解析、YAML 解析、`node --test`。
5. 安装：`plugin_manager install_bundle`（绝对路径）；读返回 `application`/`warnings`，确认 applied 且无失败；必要时检查插件列表。
6. 验证：语法/清单/测试通过；请用户刷新页面核对 6 点（图标齐、顺序、T-one 新标签、面板打开/返回、侧栏行消失、加宽侧栏与“更多”）。无浏览器控制，不做截图/自动化视觉断言。
7. 回滚：`plugin_manager` 停用/移除该 bundle；插件卸载即还原 DOM（按钮搬回、样式/菜单移除）；不影响原有插件。

## 5. 验收清单

- [ ] 工作区图标行出现且顺序为：便签、实时持仓、T-one、自动编程监控面板（同一行、不换行）。
- [ ] T-one 点击新标签打开公网 T-one 页；实时持仓行为不变。
- [ ] 自动编程监控面板图标点击打开原面板；面板活跃时图标高亮；点击会话/工作区可返回。
- [ ] 左侧菜单不再显示“自动编程监控面板”行。
- [ ] 默认 280 宽：图标不缩不换行，标题自动隐藏；拉宽侧栏可显示更多；空间不足或超过 8 个时出现“更多”菜单并可打开对应入口。
- [ ] 刷新/重渲染后图标自动恢复；禁用插件后无残留。
- [ ] 未改壳层/未重启/未改交易与数据；原有插件测试通过。

## 6. 风险与已知限制

- 依赖现有头部 DOM 结构（搜索槽/标签类名包含匹配），DSH 升级若改结构可能失效；用 `[class*="..."]` 与观察器降低脆弱性。
- 无浏览器控制：视觉验收由用户刷新确认；如个别样式偏差按反馈微调。
- 默认侧栏 280 宽物理上只能并排 4 个 28px 图标；8 个容量需侧栏拉宽至约 420（标题隐藏后）；窄宽下多余图标进“更多”，不换行、不挤掉搜索与筛选/新建。
