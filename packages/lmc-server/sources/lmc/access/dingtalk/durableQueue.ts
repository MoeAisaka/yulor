import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openDingtalkSecret, sealDingtalkSecret } from './config';

export type DeliveryTarget = { sessionId: string; accountId: string; posted: boolean };
export type DeliveryJournal = {
    created: number;
    legacy?: boolean;
    target?: DeliveryTarget;
    checkpoint(target: DeliveryTarget): void;
    replied(): void;
};
type Entry = { version?: 2; key: string; id: string; created: number; attempts: number; next: number; sealed?: string; target?: string; done?: number; quarantined?: boolean };
const active = new Set<string>();

/** Single-writer centre store. Pending payloads are sealed, completed entries retain only dedupe data.
 * Read on each mutation so an old handler settling after a robot reconnect cannot overwrite newer work. */
export function createDingtalkQueue<T>(namespace: string, options: {
    directory?: string;
    now?: () => number;
    log?: (message: string) => void;
    retentionMs?: number;
} = {}) {
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const scope = hash(namespace);
    const path = join(options.directory ?? (process.env.DATA_DIR || './data'), 'lmc-dingtalk-queue', scope + '.json');
    const now = options.now ?? Date.now;
    const ttl = options.retentionMs ?? 24 * 60 * 60_000;
    const aad = (key: string, id: string) => 'ding-queue:v1:' + scope + ':' + key + ':' + id;
    const read = (): Entry[] => {
        if (!existsSync(path)) return [];
        const rows: Entry[] = JSON.parse(readFileSync(path, 'utf8'));
        if (!Array.isArray(rows) || rows.some(r => !r || !r.key || !r.id || (!r.sealed && !Number.isFinite(r.done)))) {
            throw new Error('Invalid delivery journal');
        }
        return rows.filter(r => Number.isFinite(r.created) && now() - (r.done ?? r.created) < ttl);
    };
    const save = (rows: Entry[]) => {
        const raw = JSON.stringify(rows);
        if (Buffer.byteLength(raw) > 16 * 1024 * 1024) throw new Error('Delivery journal full');
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        const tmp = path + '.' + randomUUID() + '.tmp';
        try {
            const fd = openSync(tmp, 'wx', 0o600);
            try { writeFileSync(fd, raw); fsyncSync(fd); } finally { closeSync(fd); }
            renameSync(tmp, path);
            if (process.platform !== 'win32') {
                const dir = openSync(dirname(path), 'r');
                try { fsyncSync(dir); } finally { closeSync(dir); }
            }
        } finally {
            if (existsSync(tmp)) unlinkSync(tmp);
        }
    };
    const failed = () => options.log?.('DingTalk delivery journal unavailable');
    let handle: ((value: T, id: string, journal: DeliveryJournal) => Promise<boolean>) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let recovering: Promise<void> | undefined;
    let rescan = false;
    function schedule() {
        if (!handle || timer) return;
        timer = setTimeout(() => {
            timer = undefined;
            void recover();
        }, 10_000);
        timer.unref?.();
    }
    async function processRow(row: Entry) {
        const lock = path + ':' + row.key;
        if (!handle || !row.sealed || row.quarantined) return;
        if (row.next > now() || active.has(lock)) { schedule(); return; }
        active.add(lock);
        try {
            // Another callback can finish after a recovery scan selected this item.
            const latest = read().find(r => r.id === row.id);
            if (!latest?.sealed) return;
            if (latest.next > now()) { schedule(); return; }
            const binding = aad(row.key, row.id);
            const mutate = (change: (item: Entry) => void) => {
                const rows = read();
                const item = rows.find(r => r.id === row.id);
                if (!item?.sealed) throw new Error('Delivery no longer pending');
                change(item);
                save(rows);
            };
            let value: T;
            let target: DeliveryTarget | undefined;
            try {
                value = JSON.parse(openDingtalkSecret(latest.sealed, binding) ?? '');
                if (latest.target) target = JSON.parse(openDingtalkSecret(latest.target, binding + ':target') ?? '');
            } catch {
                // Retain the sealed entry for inspection and deduplication, without retry storms.
                mutate(item => { item.quarantined = true; });
                options.log?.('DingTalk delivery quarantined');
                return;
            }
            const journal: DeliveryJournal = {
                created: latest.created, legacy: latest.version !== 2, target,
                checkpoint(next) {
                    mutate(item => { item.target = sealDingtalkSecret(JSON.stringify(next), binding + ':target'); });
                    journal.target = next;
                },
                replied() {
                    const rows = read();
                    const item = rows.find(r => r.id === row.id);
                    if (!item?.sealed) return;
                    delete item.sealed;
                    delete item.target;
                    item.done = now();
                    save(rows);
                },
            };
            const ok = await handle(value, row.id, journal).catch(() => false);
            const rows = read();
            const current = rows.find(r => r.id === row.id);
            if (!current?.sealed) return;
            if (ok && !journal.target?.posted) {
                delete current.target;
                delete current.sealed;
                current.done = now();
            } else {
                schedule();
                current.next = now() + Math.min(15 * 60_000, 10_000 * 2 ** Math.min(7, current.attempts++));
            }
            save(rows);
        } catch { failed(); schedule(); } finally { active.delete(lock); }
    }
    function recover(): Promise<void> {
        if (!handle) return Promise.resolve();
        if (recovering) {
            rescan = true;
            return recovering;
        }
        return recovering = drainPending().finally(() => {
            recovering = undefined;
            if (!handle) { rescan = false; return; }
            if (rescan) {
                rescan = false;
                void recover();
                return;
            }
            try {
                if (read().some(row => row.sealed && !row.quarantined)) schedule();
            } catch { failed(); schedule(); }
        });
    }
    async function drainPending() {
        try {
            const rows = read();
            const pending = rows.filter(row => row.sealed && !row.quarantined);
            let cursor = 0;
            const drain = async () => {
                while (handle && cursor < pending.length) await processRow(pending[cursor++]);
            };
            await Promise.all(Array.from({ length: Math.min(4, pending.length) }, drain));
        } catch { failed(); schedule(); }
    }
    return {
        /** The caller may acknowledge only after this returns. A duplicate keeps the original payload. */
        record(identity: string, value: T) {
            const key = hash(identity);
            const rows = read();
            const existing = rows.find(r => r.key === key);
            if (existing) return () => processRow(existing);
            if (rows.length >= 4096) {
                const completed = rows.findIndex(r => !r.sealed);
                if (completed < 0) throw new Error('Delivery journal full');
                rows.splice(completed, 1);
            }
            const id = randomUUID();
            const sealed = sealDingtalkSecret(JSON.stringify(value), aad(key, id));
            const row: Entry = { version: 2, key, id, created: now(), attempts: 0, next: 0, sealed };
            save([...rows, row]);
            return () => processRow(row);
        },
        start(handler: NonNullable<typeof handle>) {
            handle = handler;
            void recover();
        },
        recover,
        stop() {
            handle = undefined;
            rescan = false;
            clearTimeout(timer);
            timer = undefined;
        },
    };
}
