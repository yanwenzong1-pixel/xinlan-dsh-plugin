/**
 * 「运行中会话队列概览」纯折叠（零依赖叶子，客户端小弹窗与单测共用同一口径）。
 *
 * 输入是客户端**已有**的两个快照（不新增请求、不轮询）：
 *   - 会话：`useSessions` → `SessionListState`（`phase`、`byId[running/displayTitle]`、
 *     `projectionsBySession[].values.inbox`；`inbox['next-turn']` 为排队待下一轮的消息）；
 *   - 工作区：`useWorkspaces` → `WorkspaceSnapshot`（`phase`、`state`、`items[workspaceId/title/path/sessionIds]`）。
 *
 * 口径（与 SPEC「运行中会话队列概览」逐条对应）：
 *   1. 只展示**工作区 `sessionIds` 里** `running === true` 的会话；不属于任何工作区的会话不展示；
 *   2. 排队任务数 = `inbox['next-turn'].length`（`next-step` 是本轮内注入输入，不计入）；
 *   3. 按工作区顺序分组、组内按 `sessionIds` 顺序；跨工作区重复归属只算第一次出现；
 *   4. 空工作区分组不渲染；名称回退：会话 `displayTitle → title → id`，工作区 `title → 路径末段 → workspaceId`；
 *   5. 缺数据源 / 工作区数据源 error ⇒ `error`；任一 `phase === 'pending'` ⇒ `loading`；其余 ⇒ `ready`；
 *      非 `ready` 不产出可能过期的行；
 *   6. 坏数据（缺 byId、坏 inbox、非字符串 id、非布尔 running）一律保守处理，绝不抛错、绝不出现 NaN。
 */
export declare const QUEUE_OVERVIEW_TITLE = "\u8FD0\u884C\u4E2D\u4F1A\u8BDD";
export declare const QUEUE_OVERVIEW_LOADING_TEXT = "\u6B63\u5728\u8BFB\u53D6\u4F1A\u8BDD\u72B6\u6001\u2026";
export declare const QUEUE_OVERVIEW_ERROR_TEXT = "\u4F1A\u8BDD\u72B6\u6001\u6682\u4E0D\u53EF\u7528";
export declare const QUEUE_OVERVIEW_EMPTY_TEXT = "\u6682\u65E0\u8FD0\u884C\u4E2D\u7684\u4F1A\u8BDD";
export declare const QUEUE_OVERVIEW_QUEUED_LABEL = "\u6392\u961F";
/** 排队数为 0 时行尾徽标文案（v0.3.2 用户指令：不要显示「排队 0」）。 */
export declare const QUEUE_OVERVIEW_RUNNING_LABEL = "\u8FD0\u884C\u4E2D";
export type QueueOverviewState = 'loading' | 'error' | 'ready';
export interface QueueOverviewSession {
    readonly sessionId: string;
    /** 会话展示名（用于行文本与无障碍标签）。 */
    readonly name: string;
    /** 当前排队任务数（`inbox['next-turn'].length`，非负整数）。 */
    readonly queued: number;
}
export interface QueueOverviewGroup {
    readonly workspaceId: string;
    readonly workspaceName: string;
    readonly sessions: readonly QueueOverviewSession[];
}
export interface QueueOverview {
    readonly state: QueueOverviewState;
    /** `state !== 'ready'` 时恒为空数组（不展示可能过期的行）。 */
    readonly groups: readonly QueueOverviewGroup[];
    readonly runningCount: number;
    readonly queuedCount: number;
}
/** 会话摘要里本叶子用到的字段（其余字段允许存在并被忽略）。 */
export interface QueueOverviewSessionSummary {
    readonly running?: unknown;
    readonly displayTitle?: unknown;
    readonly title?: unknown;
    readonly projectionValues?: {
        readonly inbox?: unknown;
    } | null;
}
/** 会话投影 cell（`SessionListState.projectionsBySession[id]`）。 */
export interface QueueOverviewProjectionCell {
    readonly values?: {
        readonly inbox?: unknown;
    } | null;
}
export interface QueueOverviewSessionsSnapshot {
    readonly phase?: 'pending' | 'ready';
    readonly byId?: Readonly<Record<string, QueueOverviewSessionSummary | null | undefined>>;
    readonly projectionsBySession?: Readonly<Record<string, QueueOverviewProjectionCell | null | undefined>>;
}
export interface QueueOverviewWorkspaceView {
    readonly workspaceId?: unknown;
    readonly title?: unknown;
    readonly path?: unknown;
    readonly sessionIds?: unknown;
}
export interface QueueOverviewWorkspacesSnapshot {
    readonly phase?: 'pending' | 'ready';
    readonly state?: 'idle' | 'loading' | 'error';
    readonly items?: readonly unknown[];
}
export interface QueueOverviewSources {
    readonly sessions?: QueueOverviewSessionsSnapshot | null;
    readonly workspaces?: QueueOverviewWorkspacesSnapshot | null;
}
/**
 * 从 inbox 投影值读「排队任务数」：只数 `next-turn` 数组长度。
 * 任何非法输入返回 0（绝不 NaN、绝不抛错）。
 */
export declare function queuedCountOf(inbox: unknown): number;
/**
 * 行尾徽标文案（v0.3.2 用户指令）：`queued > 0` → `排队 N`；`queued === 0`（含非法/负值）→ `运行中`。
 * 非法计数按 0 处理（绝不 NaN/负数）。
 */
export declare function queuedTextOf(count: unknown): string;
/**
 * 把两个已有快照折叠成小弹窗要展示的分组列表。
 * 纯函数：不读写外部状态、不发请求、不订阅；输入对象不会被修改。
 */
export declare function buildQueueOverview(sources: QueueOverviewSources): QueueOverview;
