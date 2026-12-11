import { type CommandStore } from './command-store.js';
/** 存储目录名（挂在 `<DSH_HOME>/storages/` 下）。 */
export declare const COMMAND_DIR_NAME = "dsh-quick-append-commands";
/** 存储文件名。 */
export declare const COMMAND_FILE_NAME = "commands.json";
/** 输入校验失败（HTTP 400）；其它异常（IO）由调用方按 500 处理。 */
export declare class CommandInputError extends Error {
}
export interface CommandReadResult {
    /** 宿主是否已经存在命令文件（false = 允许客户端用本地旧数据做一次性迁移种子）。 */
    readonly exists: boolean;
    readonly store: CommandStore;
    /** 文件存在但读不出结构 / 丢过条目。 */
    readonly damaged: boolean;
    readonly dropped: number;
}
export interface CommandStoreFile {
    readonly root: string;
    readonly path: string;
    read(): Promise<CommandReadResult>;
    write(input: unknown): Promise<CommandStore>;
}
/** `<DSH_HOME>/storages/dsh-quick-append-commands`；DSH_HOME 缺失时回落 `~/.dsh`。 */
export declare function resolveCommandRoot(env?: {
    readonly DSH_HOME?: string | undefined;
}): string;
export declare function createCommandStoreFile(root: string): CommandStoreFile;
