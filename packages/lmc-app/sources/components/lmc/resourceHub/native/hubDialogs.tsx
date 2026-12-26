import type { HubResource, HubTopic } from '@/sync/apiNativeHub';

/** Publishing and arranging happen on the web, where the pages are; the phone app only reads. */
export function openHubEditor(_resource?: HubResource): void {}
export function openHubGroupAccess(_ids: readonly string[], _onDone: () => void): void {}
export function openHubSettings(): void {}
export function openHubTopicDialog(_topic?: HubTopic): void {}
export function openHubTopicItemDialog(_topic: HubTopic): void {}
