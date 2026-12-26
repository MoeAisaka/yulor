/** What the publish dialog sends and what it says when that fails. No UI. */
import { encodeBase64 } from '@/encryption/base64';
import { fileAssetBlob, getFileAsset } from '@/sync/apiFileAssets';
import {
    findFilePublication,
    findLinkPublication,
    publishToResourceHub,
    resourceUrlKey,
    ResourceHubError,
    updateInResourceHub,
    type PublishResourceRequest,
    type ResourceHubAccess,
    type ResourceHubKind,
    type ResourceHubMatch,
    type ResourceHubPublication,
    type UpdateResourceRequest,
} from '@/sync/apiResourceHub';
import { isChineseLanguage, t } from '@/text';
import type { HubPrefill, HubTarget } from './resourceHubExtract';

export interface HubDialogRequest {
    sessionId: string;
    messageId: string;
    markdown: string;
    targets: readonly HubTarget[];
    /** Opens on this target. */
    initialKey?: string;
    /** Opens on this entry, whatever the target. */
    publication?: ResourceHubPublication;
    chatTitle?: string;
}

export interface HubFields {
    name: string;
    description: string;
    project: string;
    type: string;
    lanOnly: ResourceHubAccess;
    accountRequired: ResourceHubAccess;
    topicId: string;
    readScope: string;
    downloadScope: string;
    autoSync: boolean;
    /** Asked for only where the hub is this server's own. */
    conclusion: string;
    submittedToExecutive: boolean;
}

export const EMPTY_FIELDS: HubFields = { name: '', description: '', project: '', type: '', lanOnly: '', accountRequired: '', topicId: '', readScope: '', downloadScope: '', autoSync: false, conclusion: '', submittedToExecutive: false };

/** An entry that is already online. `baseline` leaves out what we were never told about it. */
export interface HubEntry {
    resourceId: string;
    publicationId?: string;
    /** The version our last look was at; the server compares it with what is online now. */
    revision?: string;
    name: string;
    url: string;
    owner?: string;
    updated?: string;
    baseline: Partial<HubFields>;
}

export function entryOfPublication(pub: ResourceHubPublication): HubEntry {
    return {
        resourceId: pub.resourceId,
        publicationId: pub.id,
        ...(pub.lastKnownRevision ? { revision: pub.lastKnownRevision } : {}),
        name: pub.name,
        url: pub.resourceUrl,
        baseline: {
            name: pub.name, description: pub.description, project: pub.project, type: pub.type, autoSync: pub.autoSyncEnabled,
            ...(pub.lanOnly !== undefined ? { lanOnly: pub.lanOnly } : {}),
            ...(pub.accountRequired !== undefined ? { accountRequired: pub.accountRequired } : {}),
            ...(pub.topicId !== undefined ? { topicId: pub.topicId } : {}),
            ...(pub.readScope !== undefined ? { readScope: pub.readScope } : {}),
            ...(pub.downloadScope !== undefined ? { downloadScope: pub.downloadScope } : {}),
        },
    };
}

/**
 * A match shows the version that is online now. For an entry we published ourselves that is not the
 * version we last saw, so passing it on would switch the "changed by someone else" check off.
 */
export function entryOfMatch(match: ResourceHubMatch, publications: readonly ResourceHubPublication[]): HubEntry {
    const own = publications.find((pub) => pub.resourceId === match.resourceId);
    if (own) return { ...entryOfPublication(own), ...(match.owner ? { owner: match.owner } : {}), ...(match.updated ? { updated: match.updated } : {}) };
    return {
        resourceId: match.resourceId,
        ...(match.publicationId ? { publicationId: match.publicationId } : match.editRevision ? { revision: match.editRevision } : {}),
        name: match.name,
        url: match.url,
        ...(match.owner ? { owner: match.owner } : {}),
        ...(match.updated ? { updated: match.updated } : {}),
        baseline: { name: match.name, project: match.project, type: match.type },
    };
}

/** A page replaces a page and a link a link; the hub keeps the two apart. */
export const canTakeOver = (match: ResourceHubMatch, kind: ResourceHubKind): boolean =>
    match.canEdit !== false && Boolean(match.hosted) === (kind === 'hosted_html');

/** The entry a target belongs to already, if this chat published it before. */
export function publicationForTarget(target: HubTarget, publications: readonly ResourceHubPublication[]): ResourceHubPublication | null {
    return target.kind === 'hosted_html' ? findFilePublication(publications, target.fileId, target.filename) : findLinkPublication(publications, target.url);
}

/** Lets an entry be updated from under a message that no longer offers its page or link. */
export function targetOfPublication(pub: ResourceHubPublication): HubTarget | null {
    if (pub.kind === 'hosted_html') {
        return pub.sourceAssetId
            ? { kind: 'hosted_html', key: `file:${pub.sourceAssetId.toLowerCase()}`, fileId: pub.sourceAssetId, filename: pub.filename ?? `${pub.name}.html`, size: pub.size ?? 0, label: '' }
            : null;
    }
    const own = /^url:(https?:\/\/.+)$/i.exec(pub.targetKey)?.[1] ?? pub.resourceUrl;
    return /^https?:\/\//i.test(own) ? { kind: 'link', key: `url:${resourceUrlKey(own)}`, url: own, label: '' } : null;
}

export const fieldsOfPrefill = (prefill: HubPrefill): Partial<HubFields> => ({ ...prefill });

/** Only what the person changed: everything else online stays exactly as it is. */
export function changedFields(baseline: Partial<HubFields>, fields: HubFields): Partial<HubFields> {
    const out: Partial<HubFields> = {};
    const known = { ...EMPTY_FIELDS, ...baseline };
    for (const key of Object.keys(EMPTY_FIELDS) as Array<keyof HubFields>) {
        const value = fields[key];
        const next = typeof value === 'string' ? value.trim() : value;
        if (next !== known[key]) Object.assign(out, { [key]: next });
    }
    return out;
}

const wireOptions = (fields: Partial<HubFields>, topicName: string | undefined, isPage: boolean) => ({
    ...(fields.lanOnly !== undefined ? { lanOnly: fields.lanOnly } : {}),
    ...(fields.accountRequired !== undefined ? { accountRequired: fields.accountRequired } : {}),
    ...(fields.topicId !== undefined ? { topicId: fields.topicId, topicName: topicName ?? '' } : {}),
    ...(fields.readScope !== undefined ? { readScope: fields.readScope } : {}),
    ...(fields.downloadScope !== undefined ? { downloadScope: fields.downloadScope } : {}),
    ...(isPage && fields.autoSync !== undefined ? { autoSyncEnabled: fields.autoSync } : {}),
});

export class HubFileError extends Error {
    constructor(readonly reason: 'too_large' | 'not_utf8' | 'empty' | 'unreadable', message = '') { super(message || reason); }
}

/** The server takes a plain name of at most 150 characters before the ending. */
export function safeHtmlFilename(name: string): string {
    const stem = name.trim().replace(/\.html?$/i, '').replace(/[\\/\u0000-\u001f]+/g, '_').slice(0, 145).replace(/[\uD800-\uDBFF]$/, '');
    return `${stem || 'page'}.html`;
}

/** Decrypts a page on this device and checks it before anything is uploaded. */
export async function loadHtmlFile(fileId: string, maxBytes: number): Promise<{ filename: string; htmlBase64: string; size: number }> {
    let bytes: Uint8Array;
    let name: string;
    try {
        const file = await getFileAsset(fileId);
        if (file.manifest.size > maxBytes) throw new HubFileError('too_large');
        name = file.manifest.name;
        bytes = new Uint8Array(await (await fileAssetBlob(file, maxBytes)).arrayBuffer());
    } catch (error) {
        throw error instanceof HubFileError ? error : new HubFileError('unreadable', error instanceof Error ? error.message : '');
    }
    if (bytes.length === 0) throw new HubFileError('empty');
    if (bytes.length > maxBytes) throw new HubFileError('too_large');
    try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new HubFileError('not_utf8'); }
    return { filename: safeHtmlFilename(name), htmlBase64: encodeBase64(bytes), size: bytes.length };
}

export interface HubSubmission {
    request: Pick<HubDialogRequest, 'sessionId' | 'messageId'>;
    target: HubTarget;
    fields: HubFields;
    topicName?: string;
    /** Updates this entry; without one a new entry is created. */
    entry?: HubEntry | null;
    /** The person saw what is online and chose to replace it. */
    overwrite?: { liveRevision?: string };
    maxHtmlBytes: number;
    /** Kept while the dialog is open: the same content sent again carries the same id and lands once. */
    requestIds: Map<string, string>;
    files: Map<string, Awaited<ReturnType<typeof loadHtmlFile>>>;
    onStage?: (stage: 'reading' | 'sending') => void;
}

function newRequestId(): string {
    const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    return `hubreq_${random}`;
}

export async function submitToHub(run: HubSubmission): Promise<ResourceHubPublication> {
    const { target, fields, entry } = run;
    const isPage = target.kind === 'hosted_html';
    let page: Awaited<ReturnType<typeof loadHtmlFile>> | undefined;
    if (isPage) {
        run.onStage?.('reading');
        page = run.files.get(target.fileId) ?? await loadHtmlFile(target.fileId, run.maxHtmlBytes);
        run.files.set(target.fileId, page);
    }
    run.onStage?.('sending');
    const content = page && isPage
        ? { filename: page.filename, htmlBase64: page.htmlBase64, sourceAssetId: target.fileId }
        : {};
    const base = { sessionId: run.request.sessionId, messageId: run.request.messageId, kind: target.kind };

    let send: (requestId: string) => Promise<{ publication: ResourceHubPublication }>;
    let payload: Omit<PublishResourceRequest, 'requestId'> | Omit<UpdateResourceRequest, 'requestId'>;
    if (entry) {
        const changes = changedFields(entry.baseline, fields);
        const revision = run.overwrite?.liveRevision ?? entry.revision;
        const update: Omit<UpdateResourceRequest, 'requestId'> = {
            ...base,
            resourceId: entry.resourceId,
            ...(entry.publicationId ? { publicationId: entry.publicationId } : {}),
            ...(revision ? { expectedRevision: revision } : {}),
            ...(run.overwrite ? { forceOverwrite: true } : {}),
            ...(changes.name ? { name: changes.name } : {}),
            ...(changes.project ? { project: changes.project } : {}),
            ...(changes.type ? { type: changes.type } : {}),
            ...(changes.description !== undefined ? { description: changes.description } : {}),
            ...(changes.conclusion?.trim() ? { conclusion: changes.conclusion.trim() } : {}),
            ...(changes.submittedToExecutive ? { submittedToExecutive: true } : {}),
            ...content,
            ...(target.kind === 'link' && resourceUrlKey(target.url) !== resourceUrlKey(entry.url) ? { url: target.url } : {}),
            ...wireOptions(changes, run.topicName, isPage),
        };
        payload = update;
        send = (requestId) => updateInResourceHub({ ...update, requestId });
    } else {
        const publish: Omit<PublishResourceRequest, 'requestId'> = {
            ...base,
            name: fields.name.trim(),
            project: fields.project,
            type: fields.type,
            description: fields.description.trim(),
            ...(fields.conclusion.trim() ? { conclusion: fields.conclusion.trim() } : {}),
            ...(fields.submittedToExecutive ? { submittedToExecutive: true } : {}),
            ...content,
            ...(target.kind === 'link' ? { url: target.url } : {}),
            ...wireOptions({
                lanOnly: fields.lanOnly, accountRequired: fields.accountRequired, autoSync: fields.autoSync,
                ...(fields.topicId ? { topicId: fields.topicId } : {}),
                ...(fields.readScope.trim() ? { readScope: fields.readScope.trim() } : {}),
                ...(fields.downloadScope.trim() ? { downloadScope: fields.downloadScope.trim() } : {}),
            }, run.topicName, isPage),
        };
        payload = publish;
        send = (requestId) => publishToResourceHub({ ...publish, requestId });
    }
    // A saved file never changes, so its id stands in for ten megabytes of text.
    const key = JSON.stringify([entry ? 'update' : 'publish', { ...payload, htmlBase64: undefined }]);
    const requestId = run.requestIds.get(key) ?? newRequestId();
    run.requestIds.set(key, requestId);
    try {
        const { publication } = await send(requestId);
        run.requestIds.delete(key);
        return publication;
    } catch (error) {
        // No answer means it may have worked: only then does trying again keep the id.
        if (!(error instanceof ResourceHubError && error.status === 0)) run.requestIds.delete(key);
        throw error;
    }
}

export function hubFailure(error: unknown): string {
    if (error instanceof HubFileError) {
        switch (error.reason) {
            case 'too_large': return t('lmc.resourceHub.errTooLarge');
            case 'not_utf8': return t('lmc.resourceHub.errNotUtf8');
            case 'empty': return t('lmc.resourceHub.errEmpty');
            default: return t('lmc.resourceHub.errUnreadable');
        }
    }
    if (!(error instanceof ResourceHubError)) return t('lmc.resourceHub.errGeneric');
    switch (error.code) {
        case 'network': return t('lmc.resourceHub.errNoAnswer');
        case 'unauthorized': return t('lmc.resourceHub.errSignIn');
        case 'session_forbidden': return t('lmc.resourceHub.errChat');
        case 'invalid_category': return t('lmc.resourceHub.errCategory');
        case 'html_too_large': return t('lmc.resourceHub.errTooLarge');
        case 'invalid_html_utf8': return t('lmc.resourceHub.errNotUtf8');
        case 'missing_html_content': return t('lmc.resourceHub.errEmpty');
        case 'upload_concurrency_limit': return t('lmc.resourceHub.errBusy');
        case 'resource_hub_not_configured': return t('lmc.resourceHub.errNotConfigured');
        case 'upstream_duplicate': return t('lmc.resourceHub.errDuplicate');
        case 'upstream_not_found': return t('lmc.resourceHub.errGone');
        case 'revision_conflict':
        case 'upstream_revision_conflict': return t('lmc.resourceHub.errChanged');
        case 'directory_binding_required':
        case 'upstream_identity_not_accepted':
        case 'upstream_forbidden':
        case 'account_offboarded': return t('lmc.resourceHub.errNoAccess');
        case 'upstream_unreachable':
        case 'upstream_timeout': return t('lmc.resourceHub.errHubDown');
        // The server writes its messages in Chinese.
        default: return error.message && isChineseLanguage() ? error.message : t('lmc.resourceHub.errGeneric');
    }
}

/** What goes to DingTalk for a published entry: its name, what it is, and where to open it. */
export function forwardTextOf(pub: Pick<ResourceHubPublication, 'name' | 'description' | 'resourceUrl'>): string {
    return [`**${pub.name}**`, pub.description.trim(), `[${pub.resourceUrl}](${pub.resourceUrl})`].filter(Boolean).join('\n\n');
}
