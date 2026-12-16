import * as React from 'react';

/**
 * One timer per cadence for the whole app. Every clock that moves once a second
 * shares a single interval, so ten running rows wake the page once, not ten
 * times. Nothing ticks while the tab is hidden; coming back fires every
 * subscriber at once, so no label is ever seen showing the time it was left at.
 */
interface Channel {
    subscribers: Set<() => void>;
    timer: ReturnType<typeof setInterval> | null;
}

const channels = new Map<number, Channel>();
const visibilitySubscribers = new Set<() => void>();
let watching = false;

function pageHidden(): boolean {
    return typeof document !== 'undefined' && document.hidden === true;
}

function fire(channel: Channel) {
    for (const notify of [...channel.subscribers]) notify();
}

function start(intervalMs: number, channel: Channel) {
    if (channel.timer === null && !pageHidden()) {
        channel.timer = setInterval(() => fire(channel), intervalMs);
    }
}

function stop(channel: Channel) {
    if (channel.timer !== null) clearInterval(channel.timer);
    channel.timer = null;
}

function handleVisibility() {
    const hidden = pageHidden();
    for (const [intervalMs, channel] of channels) {
        if (hidden) {
            stop(channel);
        } else if (channel.timer === null) {
            start(intervalMs, channel);
            fire(channel);
        }
    }
    for (const notify of [...visibilitySubscribers]) notify();
}

/** Listens only while something needs it, so an idle app holds no global handler. */
function syncWatcher() {
    const needed = channels.size > 0 || visibilitySubscribers.size > 0;
    if (needed === watching || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    watching = needed;
    if (needed) document.addEventListener('visibilitychange', handleVisibility);
    else document.removeEventListener('visibilitychange', handleVisibility);
}

export function subscribeTicker(intervalMs: number, notify: () => void): () => void {
    let channel = channels.get(intervalMs);
    if (!channel) {
        channel = { subscribers: new Set(), timer: null };
        channels.set(intervalMs, channel);
    }
    const own = channel;
    own.subscribers.add(notify);
    start(intervalMs, own);
    syncWatcher();
    return () => {
        own.subscribers.delete(notify);
        if (own.subscribers.size > 0) return;
        stop(own);
        if (channels.get(intervalMs) === own) channels.delete(intervalMs);
        syncWatcher();
    };
}

/** The current time, refreshed every `intervalMs`. Pass `null` to stand still. */
export function useTicker(intervalMs: number | null): number {
    const [now, setNow] = React.useState(Date.now);
    React.useEffect(() => {
        if (intervalMs === null) return;
        const update = () => setNow(Date.now());
        update();
        return subscribeTicker(intervalMs, update);
    }, [intervalMs]);
    return now;
}

function subscribeVisibility(notify: () => void): () => void {
    visibilitySubscribers.add(notify);
    syncWatcher();
    return () => {
        visibilitySubscribers.delete(notify);
        syncWatcher();
    };
}

/** For one-shot timers that should wait until someone is looking. Always true on native. */
export function usePageVisible(): boolean {
    return React.useSyncExternalStore(subscribeVisibility, () => !pageHidden(), () => true);
}
