/**
 * 「待办」纯函数叶子：存储校验 / 标题 / 预览 / 文件名净化 / 时间格式。
 *
 * 边界：**无 DOM、无 IO、无依赖**（同一份逻辑客户端与宿主共用）：
 *   · 客户端只做「读什么、显示什么」的格式化；
 *   · 宿主做「收什么、落什么盘」的校验（客户端校验只是提前提示，服务端校验才算数）。
 *
 * 数据模型（一个待办 = 本地一个独立子文件夹）：
 *   storages/dsh-quick-append-todos/<id>/
 *     content.md     —— 输入框正文原文（逐字，不做 trim）
 *     meta.json      —— TodoMeta（标题/预览/时间/附件清单/来源）
 *     files/NN-name  —— 原始图片/附件字节（文件名前缀序号，保序）
 */
/** 待办根目录名（挂在 `<DSH_HOME>/storages/` 下；用户选的方案）。 */
export declare const TODO_DIR_NAME = "dsh-quick-append-todos";
/** 宿主 API 前缀（与 src/index.ts 的 webServer.register path 同一来源）。 */
export declare const TODO_API_PATH = "/@dsh-external/dsh-quick-append/api";
/** Tab 栏文案（需求原文，锁定）。 */
export declare const TODO_TAB_PRESET = "\u9884\u5B58";
export declare const TODO_TAB_TODO = "\u5F85\u529E";
/** Tab 栏最右侧按钮文案（需求原文，锁定；替换原「N 条」计数位置）。 */
export declare const TODO_ADD_LABEL = "\u589E\u52A0\u5F85\u529E";
/** 单条待办上限：文件数 / 单文件 / 总字节 / 正文 UTF-8 字节。 */
export declare const TODO_MAX_FILES = 20;
export declare const TODO_MAX_FILE_BYTES: number;
export declare const TODO_MAX_TOTAL_BYTES: number;
export declare const TODO_TEXT_MAX_BYTES: number;
/** 校验上限（生产用默认常量；门禁可注入小值，避免为了测边界分配几十 MB 字符串）。 */
export interface TodoLimits {
    readonly maxFiles?: number;
    readonly maxFileBytes?: number;
    readonly maxTotalBytes?: number;
    readonly textMaxBytes?: number;
}
/** 标题（列表首行）截断长度；预览（正文压平）截断长度。 */
export declare const TODO_TITLE_MAX = 40;
export declare const TODO_PREVIEW_MAX = 120;
/** 用户可见固定文案。 */
export declare const TODO_EMPTY_TOAST = "\u8F93\u5165\u6846\u91CC\u6CA1\u6709\u53EF\u5B58\u7684\u5185\u5BB9\uFF08\u5148\u5199\u70B9\u6587\u5B57\u6216\u8D34\u56FE\uFF09";
export declare const TODO_SAVED_TEXT = "\u5DF2\u5B58\u4E3A\u5F85\u529E\uFF08\u8F93\u5165\u6846\u5DF2\u6E05\u7A7A\uFF09";
export declare const TODO_RESTORED_TEXT = "\u5DF2\u53D6\u56DE\u5F85\u529E\uFF0C\u8BE5\u6761\u5DF2\u6D88\u8D39\u5220\u9664\uFF08\u4E0D\u53EF\u6062\u590D\uFF09";
export declare const TODO_CONSUME_CONFIRM = "\u53D6\u56DE\u4F1A\u8986\u76D6\u8F93\u5165\u6846\u73B0\u6709\u5185\u5BB9\uFF0C\u4E14\u8BE5\u5F85\u529E\u4F1A\u88AB\u5220\u9664\uFF08\u4E0D\u53EF\u6062\u590D\uFF09\uFF0C\u7EE7\u7EED\uFF1F";
export declare const TODO_EMPTY_STATE = "\u8FD8\u6CA1\u6709\u5F85\u529E\uFF1A\u70B9\u53F3\u4E0A\u89D2\u300C\u589E\u52A0\u5F85\u529E\u300D\u628A\u5F53\u524D\u8F93\u5165\u6846\u5185\u5BB9\u5B58\u8D77\u6765";
export declare const TODO_LIST_HINT = "\u5DE6\u952E\u53D6\u56DE\u5E76\u6D88\u8D39 \u00B7 \u53D6\u56DE\u540E\u4E0D\u53EF\u6062\u590D";
export declare const TODO_CONSUME_FAILED = "\u53D6\u56DE\u5931\u8D25\uFF0C\u5F85\u529E\u5DF2\u4FDD\u7559";
export declare const TODO_LOAD_FAILED = "\u5F85\u529E\u5217\u8868\u8BFB\u53D6\u5931\u8D25\uFF1A";
export declare const TODO_ATTACH_ONLY = "\uFF08\u4EC5\u9644\u4EF6\uFF09";
export declare const TODO_EMPTY_TEXT = "\uFF08\u65E0\u6B63\u6587\uFF09";
/** 附件展示用的类型别名。 */
export type TodoAttachmentKind = 'image' | 'file';
export interface TodoAttachmentMeta {
    readonly name: string;
    readonly mediaType: string;
    readonly kind: TodoAttachmentKind;
    readonly bytes: number;
}
export interface TodoSource {
    readonly workspaceId?: string;
    readonly sessionId?: string;
    readonly workspaceTitle?: string;
}
export interface TodoMeta {
    readonly version: 1;
    readonly id: string;
    readonly createdAt: string;
    readonly title: string;
    readonly preview: string;
    readonly textBytes: number;
    readonly attachments: readonly TodoAttachmentMeta[];
    readonly source?: TodoSource;
}
/** 创建请求里一个文件的原始形态（客户端 → 宿主，data 为 base64）。 */
export interface TodoFileInput {
    readonly name?: unknown;
    readonly mediaType?: unknown;
    readonly data?: unknown;
}
/** 创建请求（客户端 → 宿主 POST /todos）。 */
export interface TodoCreateInput {
    readonly text?: unknown;
    readonly files?: unknown;
    readonly source?: unknown;
}
/** 归一化后的文件（服务端写盘 / 客户端回读共用）。 */
export interface NormalizedTodoFile {
    readonly name: string;
    readonly mediaType: string;
    readonly kind: TodoAttachmentKind;
    readonly data: string;
    readonly bytes: number;
}
export interface NormalizedTodoCreate {
    readonly text: string;
    readonly files: readonly NormalizedTodoFile[];
    readonly source: TodoSource;
}
export type TodoCreateCheck = {
    readonly ok: true;
    readonly value: NormalizedTodoCreate;
} | {
    readonly ok: false;
    readonly error: string;
};
/** UTF-8 字节数（浏览器与 Node 都有全局 TextEncoder）。 */
export declare function utf8Bytes(text: string): number;
/** 生成待办 id：`YYYYMMDD-HHmmss-<6~16 位小写字母数字>`（可注入 now/random 便于单测）。 */
export declare function createTodoId(nowMs: unknown, randomHex: unknown): string;
/** id 是否合法（同时用于路由白名单与目录穿越防护）。 */
export declare function isTodoId(value: unknown): boolean;
/**
 * 列表标题：正文第一个非空行（≤40 字，超出加 …）；无正文但有附件 → 「（仅附件）」。
 * 空正文且空附件是非法创建，但仍给兜底文案（渲染路径永不抛）。
 */
export declare function todoTitleOf(text: unknown, files: readonly unknown[] | unknown): string;
/** 列表预览：正文压成单行、连续空白折叠（≤120 字，超出加 …）。 */
export declare function todoPreviewOf(text: unknown): string;
/** 列表时间：`MM-DD HH:mm`（本地时区）；非法时间给 `—`，绝不抛。 */
export declare function formatTodoTime(iso: unknown): string;
/** 附件数量文案（列表行右侧）。 */
export declare function todoAttachmentCountText(count: unknown): string;
/**
 * 落盘文件名净化：去目录、去控制字符与 Windows 非法字符、去首尾点/空格，
 * 保留扩展名，前缀两位序号保证顺序；空名给 `attachment`。
 */
export declare function sanitizeAttachmentName(name: unknown, index: unknown): string;
/**
 * 创建请求归一化 + 校验（服务端权威口径；客户端只用于提前提示）。
 * 失败一律给用户可读原因，绝不抛。`limits` 只给门禁注入小值用，生产不传。
 */
export declare function normalizeTodoCreate(input: unknown, limits?: TodoLimits): TodoCreateCheck;
/** 由归一化数据构建 meta（服务端落盘前调用；纯函数，时间由调用方给）。 */
export declare function buildTodoMeta(input: {
    readonly id: string;
    readonly createdAt: string;
    readonly text: string;
    readonly files: readonly {
        readonly name: string;
        readonly mediaType: string;
        readonly kind: TodoAttachmentKind;
        readonly bytes: number;
    }[];
    readonly source?: TodoSource;
}): TodoMeta;
/** 宽容解析磁盘 meta.json（坏数据返回 null，列表跳过而不抛）。 */
export declare function parseTodoMeta(value: unknown): TodoMeta | null;
/** 列表排序：新建在前（createdAt 倒序；相同/非法按 id 倒序兜底，保证稳定）。 */
export declare function sortTodos<T extends {
    readonly createdAt: string;
    readonly id: string;
}>(todos: readonly T[]): T[];
