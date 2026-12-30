# @dsh-external/dsh-workspace-quick-icons

工作区快捷图标客户端插件（DSH Web UI）。

- 把 **便签**、**实时持仓**（复用 `xllh-sticky-notes` 已注入的按钮）、**T-one**、**自动编程监控面板** 收进工作区标题行的一个紧凑图标组。
- 图标固定 28×28、间距 2px、不收缩、不换行；放不下时先自动隐藏“工作区”文字，再放不下的图标收进“更多”菜单；容量上限 8 位（默认 280 宽可显示 4 个，侧栏拉宽最多 8 个）。
- T-one：新标签页打开 `https://ir.stellarmistway.com/IRAI/t-one/`。
- 自动编程监控面板：点击调用 `layout.selectPanel('auto-code-monitor')` 打开原主面板，活跃时图标高亮；左侧菜单原“自动编程监控面板”行被隐藏（仅隐藏，不改 `ywz-auto-evolve` 插件）。
- 不改 DSH 壳层、不重启服务、不读写交易/账本/配置；禁用/卸载时清理样式、菜单并把原按钮搬回原位。

## 安装 / 验证

- 安装：`plugin_manager` `install_bundle`（目标 = 本目录绝对路径）；读返回 `application` / `warnings`。
- 静态检查：`node --check client.js && node --check index.js && node --test test/client-shape.test.mjs`。
- 页面验收（需用户刷新）：图标顺序与位置、T-one 新标签、监控面板打开与高亮、侧栏原行消失、加宽/缩窄侧栏与“更多”菜单。

## 回滚

`plugin_manager` 停用或移除本 bundle；插件清理函数会把便签/实时持仓按钮搬回头部并移除注入样式与菜单，原有插件不受影响。
