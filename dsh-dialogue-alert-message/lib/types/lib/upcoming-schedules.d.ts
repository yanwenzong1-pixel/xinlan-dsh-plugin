/**
 * 「即将执行」纯折叠（零依赖叶子，客户端弹窗与单测共用同一口径）。
 *
 * 输入是 Client Remote `remote.schedule.catalog()` 的只读返回值（跨会话的全部定时任务）：
 * 每个条目含 `id`、`kind`、`title`、`scheduledAt`（下一次触发的绝对 UTC 时间，周期任务为下一次
 * occurrence）、`status: 'active' | 'inactive'`、`sessionId`、`lastDelivery?`。
 *
 * 口径（用户 2026-12-30 已确认，与 SPEC 逐条对应）：
 *   1. 全部定时任务类型（一次性 + 周期的下一次 scheduledAt）一视同仁，不按 `kind` 过滤；
 *   2. 只纳入 `status === 'active'`、`dueAt > now`、`dueAt - now <= 600000`（10 分钟）；
 *      已到期/禁用/取消/删除不显示；
 *   3. 按 `dueAt` 升序 → `title` 升序 → `id` 升序（码点比较，确定性、与 locale 无关）；
 *   4. 倒计时：向上取整到秒，`mm:ss`；非正/非法 → `00:00`；
 *   5. 坏数据一律保守跳过（非对象/缺 id/空 id/非字符串 id/坏 scheduledAt），不抛错、不出现 NaN；
 *      `title` 非字符串或 trim 后为空 → 回退 `id`；重复 `id` 只保留首个字段合法条目；
 *   6. `scheduledAt` 直接 `Date.parse`（RFC3339 绝对时间），不推断时区。
 */
export declare const UPCOMING_TITLE = "\u5373\u5C06\u6267\u884C";
export declare const UPCOMING_EMPTY_TEXT = "\u6682\u65E0 10 \u5206\u949F\u5185\u5373\u5C06\u6267\u884C\u7684\u4EFB\u52A1";
export declare const UPCOMING_LOADING_TEXT = "\u6B63\u5728\u8BFB\u53D6\u5B9A\u65F6\u4EFB\u52A1\u2026";
export declare const UPCOMING_ERROR_TEXT = "\u5B9A\u65F6\u4EFB\u52A1\u6682\u4E0D\u53EF\u7528";
export declare const UPCOMING_WINDOW_MS = 600000;
export interface UpcomingSchedule {
    readonly id: string;
    readonly title: string;
    /** 下一次触发的绝对毫秒时间戳（UTC，`Date.parse(scheduledAt)`）。 */
    readonly dueAt: number;
}
/** `parseScheduleCatalog` 的结果：只有 `ok:true` 时才有 `entries`。 */
export type ScheduleCatalogParse = {
    readonly ok: true;
    readonly entries: readonly unknown[];
} | {
    readonly ok: false;
};
/**
 * 过滤 + 排序 + 去重。纯函数：不改输入、不发请求、不订阅。
 * 任何非法输入（含 `now` 非有限数、`entries` 非数组）都返回空数组。
 */
export declare function buildUpcomingSchedules(sources: unknown): UpcomingSchedule[];
/**
 * 把剩余毫秒格式化为 `mm:ss`：向上取整到秒（剩 0.4s 显示 `00:01`，到 dueAt 才归零），
 * 非正 / 非法（NaN、Infinity、非数字）→ `00:00`。
 */
export declare function formatCountdown(remainingMs: unknown): string;
/**
 * 解析 `remote.schedule.catalog()` 的返回值：仅 `{ ok: true, value: 数组 }` 视为成功；
 * 其余（`ok:false`、`value` 非数组、非对象、undefined/null 等）一律 `{ ok: false }`。
 */
export declare function parseScheduleCatalog(result: unknown): ScheduleCatalogParse;
