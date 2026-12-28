import { isIP } from "node:net";
import { db } from "@/storage/db";
import { Context } from "@/context";
import { encryptString } from "@/modules/encrypt";
import { uploadImage } from "@/storage/uploadImage";
import { separateName } from "@/utils/separateName";
import { GitHubProfile } from "@/app/api/types";
import { allocateUserSeq } from "@/storage/seq";
import { buildUpdateAccountUpdate, eventRouter } from "@/app/events/eventRouter";
import { randomKeyNaked } from "@/utils/randomKeyNaked";
import { githubDisconnect } from "./githubDisconnect";

const GITHUB_AVATAR_MAX_BYTES = 10 * 1024 * 1024;
const GITHUB_AVATAR_TIMEOUT_MS = 10_000;

export function isAllowedGithubAvatarUrl(raw: unknown): string | null {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null;
    let parsed: URL;
    try {
        parsed = new URL(raw);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443') return null;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host.startsWith('[') || isIP(host) !== 0) return null;
    if (host !== 'github.com' && host !== 'githubusercontent.com' && !host.endsWith('.githubusercontent.com')) {
        return null;
    }
    return parsed.toString();
}

async function fetchBoundedGithubAvatar(url: string): Promise<Buffer | null> {
    const safeUrl = isAllowedGithubAvatarUrl(url);
    if (!safeUrl) return null;
    try {
        const res = await fetch(safeUrl, {
            method: 'GET',
            redirect: 'error',
            signal: AbortSignal.timeout(GITHUB_AVATAR_TIMEOUT_MS),
        });
        if (!res.ok) {
            await res.body?.cancel().catch(() => {});
            return null;
        }
        const declaredLen = Number(res.headers.get('content-length') || 0);
        if (Number.isFinite(declaredLen) && declaredLen > GITHUB_AVATAR_MAX_BYTES) {
            await res.body?.cancel().catch(() => {});
            return null;
        }
        const reader = res.body?.getReader();
        if (!reader) return null;
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > GITHUB_AVATAR_MAX_BYTES) {
                await reader.cancel().catch(() => {});
                return null;
            }
            chunks.push(value);
        }
        return total > 0 ? Buffer.concat(chunks, total) : null;
    } catch {
        return null;
    }
}

/**
 * Connects a GitHub account to a user profile.
 * 
 * Flow:
 * 1. Check if already connected to same account - early exit if yes
 * 2. If GitHub account is connected to another user - disconnect it first
 * 3. Upload avatar to S3 (non-transactional operation)
 * 4. In transaction: persist GitHub account and link to user with GitHub username
 * 5. Send socket update after transaction completes
 * 
 * @param ctx - Request context containing user ID
 * @param githubProfile - GitHub profile data from OAuth
 * @param accessToken - GitHub access token for API access
 */
export async function githubConnect(
    ctx: Context,
    githubProfile: GitHubProfile,
    accessToken: string
): Promise<void> {
    const userId = ctx.uid;
    const githubUserId = githubProfile.id.toString();

    // Step 1: Check if user is already connected to this exact GitHub account
    const currentUser = await db.account.findFirstOrThrow({
        where: { id: userId },
        select: { githubUserId: true, username: true }
    });
    if (currentUser.githubUserId === githubUserId) {
        return;
    }

    // Step 2: Check if GitHub account is connected to another user
    const existingConnection = await db.account.findFirst({
        where: {
            githubUserId: githubUserId,
            NOT: { id: userId }
        }
    });
    if (existingConnection) {
        const disconnectCtx: Context = Context.create(existingConnection.id);
        await githubDisconnect(disconnectCtx);
    }

    // Step 3: Upload avatar to S3 (outside transaction for performance)
    const avatarBytes = await fetchBoundedGithubAvatar(githubProfile.avatar_url);
    const avatar = avatarBytes
        ? await uploadImage(userId, 'avatars', 'github', githubProfile.avatar_url, avatarBytes)
        : undefined;

    // Extract name from GitHub profile
    const name = separateName(githubProfile.name);

    // Step 4: Start transaction for atomic database operations
    await db.$transaction(async (tx) => {

        // Upsert GitHub user record with encrypted token
        await tx.githubUser.upsert({
            where: { id: githubUserId },
            update: {
                profile: githubProfile,
                token: encryptString(['user', userId, 'github', 'token'], accessToken)
            },
            create: {
                id: githubUserId,
                profile: githubProfile,
                token: encryptString(['user', userId, 'github', 'token'], accessToken)
            }
        });

        // Link GitHub account to user
        await tx.account.update({
            where: { id: userId },
            data: {
                githubUserId: githubUserId,
                username: githubProfile.login,
                firstName: name.firstName,
                lastName: name.lastName,
                ...(avatar ? { avatar } : {})
            }
        });
    });

    // Step 5: Send update via socket (after transaction completes)
    const updSeq = await allocateUserSeq(userId);
    const updatePayload = buildUpdateAccountUpdate(userId, {
        github: githubProfile,
        username: githubProfile.login,
        firstName: name.firstName,
        lastName: name.lastName,
        ...(avatar ? { avatar } : {})
    }, updSeq, randomKeyNaked(12));

    eventRouter.emitUpdate({
        userId,
        payload: updatePayload,
        recipientFilter: { type: 'user-scoped-only' }
    });
}