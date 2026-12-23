# 基线门禁（support 便携版）

本目录三个脚本把「基线升级必须批准」做成可安装的最小闭环：

| 文件 | 作用 |
|---|---|
| `freeze-switch.mjs` | 切换 / 预演 / 校验基线包；切换前强制校验 approval 文件 |
| `approval-check.mjs` | 单独校验 approval 文件（供 CI、巡检、其他脚本复用） |
| `freeze-switch.selftest.mjs` | 一键自检（必红 + 必绿），只打印结论与计数 |

> 本目录是**开源脱敏精简版**：路径全部来自 `automation.config.json`，不含任何本机绝对路径或身份信息。完整版（含 5 分钟 guard、扩展面只告警策略）需在你的环境自行实现或接入。

## 一、安装

1. 把 `support/*.mjs` 复制到你仓库的 `scripts/`（或 `support/`）下。
2. 在 `automation.config.json` 增加 `baseline` 段（见下）。
3. 自检：`node scripts/freeze-switch.selftest.mjs` 应输出 `PASS=8 FAIL=0` 且 exit 0。

## 二、配置

```json
{
  "paths": { "repoRoot": "{{REPO_ROOT}}" },
  "baseline": {
    "freezeRoot": "{{FREEZE_ROOT}}",
    "currentFile": "{{FREEZE_ROOT}}/CURRENT.json",
    "requireApproval": true,
    "guardIntervalMinutes": 5
  }
}
```

- `freezeRoot`：基线版本包根目录；每个版本一个子目录（`<freezeRoot>/<version>/{manifest.json,package/}`）。
- `currentFile`：当前基线指针；默认 `<freezeRoot>/CURRENT.json`。
- `requireApproval`：默认 true；设为 false 只用于本地演练，**不要在生产关闭**。

## 三、approval 文件

路径建议 `approvals/<YYYY-MM-DD>-<baseline-id>.md`（或 `.json`）。最小字段：

```json
{
  "approvedBy": "U",
  "approvalRef": "refs/2026-01-01-approval.md",
  "approvedAt": "2026-01-01T12:00:00+08:00",
  "approvalSha256": "<64 位 hex>"
}
```

`approvalSha256` 的计算口径（与 JSON/文本格式无关）：

```
approvedBy:<approvedBy>
approvalRef:<approvalRef>
approvedAt:<approvedAt>   # 有才写
```

对以上正文做 sha256。可用 `approval-check.mjs` 校验：

```powershell
node scripts/approval-check.mjs --approval approvals/2026-01-01-v-zdh-001.md --repo .
```

`approvalRef` 支持两种写法：

- 相对/绝对路径：指向回函、台账或批准原文，文件必须存在；
- `ledger:<相对路径>#<行号>`：台账文件必须存在且行号在范围内。

## 四、切换与回滚

```powershell
# 预演：只算计划，不写盘
node scripts/freeze-switch.mjs --dry --version v-zdh-001

# 校验基线包与 manifest 一致
node scripts/freeze-switch.mjs --verify --version v-zdh-001

# 切换（必须带 approval；缺批准 exit 2 且不写 CURRENT）
node scripts/freeze-switch.mjs --version v-zdh-001 --approval approvals/2026-01-01-v-zdh-001.md

# 回滚（切回上一版）
node scripts/freeze-switch.mjs --version <上一版> --approval approvals/<上一版批准文件>
```

- 每次切换都会把旧 `CURRENT.json` 备份为 `CURRENT.json.bak-before-<version>-<时间戳>`；
- 写入为「临时文件 + rename」原子替换，写完回读校验版本；
- 失败一律 exit 2，并打印 `code` + `reason`，不静默。

## 五、与 guard 的配合

- guard 建议每 `guardIntervalMinutes`（默认 5）分钟跑一次漂移检测；
- **旧强制集**漂移 ⇒ 自动恢复；
- **扩展自动化面**（脚本/配置/文档等）漂移 ⇒ **只告警，不自动回滚**，避免与在途开发冲突；
- 告警要落到文件/台账，不能静默；升级前先 `--dry` + `--verify`，再带 approval 切换。
