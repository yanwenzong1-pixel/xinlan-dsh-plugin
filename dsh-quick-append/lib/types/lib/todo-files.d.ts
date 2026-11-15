import type { TodoMeta } from './todo-store.js';
/** 输入校验失败（HTTP 400）；其它异常（IO）由调用方按 500 处理。 */
export declare class TodoInputError extends Error {
}
export interface TodoReadResult {
    readonly meta: TodoMeta;
    readonly text: string;
    readonly files: readonly {
        readonly name: string;
        readonly mediaType: string;
        readonly kind: 'image' | 'file';
        readonly data: string;
    }[];
}
export interface TodoStore {
    readonly root: string;
    create(input: unknown): Promise<TodoMeta>;
    list(): Promise<{
        readonly todos: TodoMeta[];
        readonly skipped: number;
    }>;
    read(id: unknown): Promise<TodoReadResult>;
    remove(id: unknown): Promise<boolean>;
}
/** `<DSH_HOME>/storages/dsh-quick-append-todos`；DSH_HOME 缺失时回落 `~/.dsh`。 */
export declare function resolveTodoRoot(env?: {
    readonly DSH_HOME?: string | undefined;
}): string;
export declare function createTodoStore(root: string): TodoStore;
