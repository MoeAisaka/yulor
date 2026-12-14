import { mkdir, readFile, readdir, rename, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SessionRefreshOptions } from './sessionRefresh';
export type RefreshJob = {sessionId:string;pid:number;options:SessionRefreshOptions;state:'waiting'|'error';updatedAt:number;error?:string};
export type PruneStaleRefreshJobsOptions = {
    now?: number;
    maxErrorAgeMs?: number;
    maxWaitingAgeMs?: number;
    isAlive?: (pid: number) => boolean;
    isInFlight?: (sessionId: string) => boolean;
};

const DEFAULT_MAX_ERROR_AGE_MS = 24 * 60 * 60_000;
const DEFAULT_MAX_WAITING_AGE_MS = 60 * 60_000;

/** Contains only control-plane handoff data, never keys or provider transcripts. */
export class RefreshJournal {
    constructor(private directory: string) {}
    private path(id:string) {
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('Invalid refresh identity');
        return join(this.directory, id+'.json');
    }
    private isValidJob(job: unknown, filePath: string): job is RefreshJob {
        if (!job || typeof job !== 'object') return false;
        const candidate = job as Partial<RefreshJob>;
        if (typeof candidate.sessionId !== 'string') return false;
        try {
            if (this.path(candidate.sessionId) !== filePath) return false;
        } catch {
            return false;
        }
        return Number.isSafeInteger(candidate.pid) && (candidate.pid as number) > 0
            && (candidate.state === 'waiting' || candidate.state === 'error');
    }
    async put(job:RefreshJob) {
        const destination=this.path(job.sessionId);
        if (!Number.isSafeInteger(job.pid)||job.pid<=0) throw new Error('Invalid refresh process');
        await mkdir(this.directory,{recursive:true,mode:0o700});
        const temp=destination+'.'+randomUUID()+'.tmp';
        await writeFile(temp,JSON.stringify(job),{mode:0o600});
        await rename(temp,destination);
    }
    async list():Promise<RefreshJob[]> {
        let names:string[];
        try {names=await readdir(this.directory);} catch(e:any) {if(e.code==='ENOENT')return [];throw e;}
        const jobs:RefreshJob[]=[];
        for(const name of names.filter(n=>n.endsWith('.json'))) {
            const filePath = join(this.directory, name);
            try {
                const parsed = JSON.parse(await readFile(filePath,'utf8'));
                if (!this.isValidJob(parsed, filePath)) continue;
                jobs.push(parsed);
            } catch {
                // Skip unreadable or corrupted journal files rather than breaking daemon startup.
            }
        }
        return jobs;
    }
    async remove(id:string) {await unlink(this.path(id)).catch((e:any)=>{if(e.code!=='ENOENT')throw e;});}
    async pruneStale(opts: PruneStaleRefreshJobsOptions = {}): Promise<number> {
        let names: string[];
        try { names = await readdir(this.directory); } catch (e: any) { if (e.code === 'ENOENT') return 0; throw e; }
        const now = opts.now ?? Date.now();
        const maxErrorAgeMs = opts.maxErrorAgeMs ?? DEFAULT_MAX_ERROR_AGE_MS;
        const maxWaitingAgeMs = opts.maxWaitingAgeMs ?? DEFAULT_MAX_WAITING_AGE_MS;
        let removed = 0;
        for (const name of names.filter(n => n.endsWith('.json'))) {
            const filePath = join(this.directory, name);
            let shouldRemove = false;
            try {
                const parsed = JSON.parse(await readFile(filePath, 'utf8'));
                if (!this.isValidJob(parsed, filePath)) {
                    shouldRemove = true;
                } else {
                    const updatedAt = typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0;
                    const ageMs = Math.max(0, now - updatedAt);
                    if (parsed.state === 'error' && ageMs >= maxErrorAgeMs && !(opts.isInFlight?.(parsed.sessionId) ?? false)) {
                        shouldRemove = true;
                    } else if (parsed.state === 'waiting' && ageMs >= maxWaitingAgeMs && !(opts.isAlive?.(parsed.pid) ?? false) && !(opts.isInFlight?.(parsed.sessionId) ?? false)) {
                        shouldRemove = true;
                    }
                }
            } catch {
                shouldRemove = true;
            }
            if (shouldRemove) {
                try {
                    await unlink(filePath);
                    removed += 1;
                } catch {}
            }
        }
        return removed;
    }
}
