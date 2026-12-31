import { constants, lstatSync, openSync, closeSync, fstatSync, readdirSync, realpathSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { resolveSharedAccountWorkspacePaths, isInsideRoot, sanitizeSharedProjectName } from '@/daemon/sharedAccountWorkspace';
import type { MarketplaceRuntimeBundle } from '@/modules/marketplace/marketplaceRuntime';

export const memberWorkspaceTool = {
    title: 'Read member project',
    description: 'List a directory or read a small text file from the dispatching member’s unlocked source project on this host. Relative paths only.',
    inputSchema: { path: z.string().min(1).max(512).optional().describe('Project-relative path. Omit to list the project.') },
};

const visible = (part: string) => !!part && !part.startsWith('.') && !/[\\/:\x00]/.test(part)
    && !/(?:password|credentials?|secrets?|token|id_rsa|id_ed25519|private[-_]?key|\.pem$|\.key$|\.p12$)/i.test(part);

/** Read only the project selected by the server. Never use the provider's path or account metadata. */
export function readMemberProject(bundle: MarketplaceRuntimeBundle, path: string | undefined, lmcHomeDir: string) {
    const grant = bundle.specialistMemberProject;
    if (!grant || !bundle.specialistServiceOnly || !bundle.specialistMemberRun || !bundle.specialistSourceSessionId
        || bundle.groupSafeOnly || bundle.quickAskOnly || bundle.confidentialOnly || !grant.project
        || grant.accountId === bundle.accountId || grant.username?.startsWith('__specialist__')
        || sanitizeSharedProjectName(grant.project) !== grant.project) throw new Error('Project unavailable');
    const parts = path === undefined ? [] : path.split('/');
    if (!parts.every(visible)) throw new Error('Invalid project path');
    const { projectDir } = resolveSharedAccountWorkspacePaths({
        accountId: grant.accountId, accountUsername: grant.username, project: grant.project, ensureDirs: false, lmcHomeDir,
    });
    const target = resolve(projectDir, ...parts);
    if ((target !== projectDir && !isInsideRoot(target, projectDir)) || realpathSync(target) !== target) {
        throw new Error('Invalid project path');
    }
    const stat = lstatSync(target);
    if (stat.isDirectory()) return readdirSync(target, { withFileTypes: true })
        .filter(item => visible(item.name) && (item.isDirectory() || item.isFile()))
        .slice(0, 200).map(item => item.name + (item.isDirectory() ? '/' : ''));
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024
        || !/\.(?:md|txt|csv|tsv|ts|tsx|js|jsx|py|go|java|rs|css|html|sql|json)$/i.test(target)) {
        throw new Error('Only small text files may be read');
    }
    const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const opened = fstatSync(fd);
        if (opened.dev !== stat.dev || opened.ino !== stat.ino || realpathSync(target) !== target) throw new Error('File changed');
        const data = Buffer.alloc(stat.size);
        return data.subarray(0, readSync(fd, data)).toString('utf8');
    } finally { closeSync(fd); }
}
