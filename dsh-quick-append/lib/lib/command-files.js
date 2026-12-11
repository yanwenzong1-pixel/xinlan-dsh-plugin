/**
 * 「预存命令」宿主全局仓：把命令列表落成 `<DSH_HOME>/storages/dsh-quick-append-commands/commands.json`。
 *
 * 2026-12-11 用户裁决：命令不再存浏览器 localStorage（家里/公司两份不同步），改为**宿主一份**；
 * 客户端首次连上宿主且宿主还没有该文件时，把本浏览器的旧数据作为种子上传（迁移只发生一次）。
 *
 * 只在宿主半（Node）使用；客户端只通过 HTTP 访问，绝不直接碰 fs。
 * 原子写：先写 `commands.json.tmp-<rand>` 再 rename —— 读方永远看不到半截文件。
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { emptyCommandStore, parseCommandStore, validateCommandStore, } from './command-store.js';
/** 存储目录名（挂在 `<DSH_HOME>/storages/` 下）。 */
export const COMMAND_DIR_NAME = 'dsh-quick-append-commands';
/** 存储文件名。 */
export const COMMAND_FILE_NAME = 'commands.json';
/** 输入校验失败（HTTP 400）；其它异常（IO）由调用方按 500 处理。 */
export class CommandInputError extends Error {
}
/** `<DSH_HOME>/storages/dsh-quick-append-commands`；DSH_HOME 缺失时回落 `~/.dsh`。 */
export function resolveCommandRoot(env = process.env) {
    const home = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME.trim() : join(homedir(), '.dsh');
    return join(home, 'storages', COMMAND_DIR_NAME);
}
export function createCommandStoreFile(root) {
    const path = join(root, COMMAND_FILE_NAME);
    async function read() {
        let text;
        try {
            text = await readFile(path, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT') {
                return { exists: false, store: emptyCommandStore(), damaged: false, dropped: 0 };
            }
            throw error;
        }
        const parsed = parseCommandStore(text);
        return { exists: true, store: parsed.store, damaged: parsed.damaged, dropped: parsed.dropped };
    }
    async function write(input) {
        const checked = validateCommandStore(input);
        if (!checked.ok)
            throw new CommandInputError(checked.error);
        await mkdir(root, { recursive: true });
        const tmp = join(root, '.' + COMMAND_FILE_NAME + '.tmp-' + randomBytes(4).toString('hex'));
        try {
            await writeFile(tmp, checked.json, 'utf8');
            await rename(tmp, path);
        }
        catch (error) {
            await rm(tmp, { force: true }).catch(() => { });
            throw error;
        }
        return checked.store;
    }
    return { root, path, read, write };
}
//# sourceMappingURL=command-files.js.map