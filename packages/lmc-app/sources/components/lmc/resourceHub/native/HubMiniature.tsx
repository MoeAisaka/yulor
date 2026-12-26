import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '@/components/StyledText';
import { loadHubPreview, type HubResource } from '@/sync/apiNativeHub';
import { isWeb, print, serif, webStyle } from '../../briefings/loungeTheme';
import { HubPage } from './HubPage';
import { MAX_LIVE_PAGES, pickLiveSlots, type LiveSlot } from './hubModel';

// ---------------------------------------------------------------------------
// Three pages run at once in the whole app; the rest show their printed cover.
// ---------------------------------------------------------------------------

type Slot = LiveSlot & { node: Element; set: (live: boolean) => void };
const slots = new Map<number, Slot>();
let lastId = 0;
let queued = 0;
let reading = 0;
function settle() {
    if (queued) return;
    queued = requestAnimationFrame(() => {
        queued = 0;
        for (const slot of slots.values()) {
            const rect = slot.node.getBoundingClientRect();
            slot.top = rect.top;
            slot.left = rect.left;
        }
        const live = pickLiveSlots([...slots.values()], MAX_LIVE_PAGES - reading);
        for (const slot of slots.values()) slot.set(live.has(slot.id));
    });
}

/** The page in the reader is one of the three. */
export function useReadingSlot(open: boolean): void {
    React.useEffect(() => {
        if (!isWeb || !open) return;
        reading += 1;
        settle();
        return () => { reading -= 1; settle(); };
    }, [open]);
}

function useLiveSlot(ref: React.RefObject<View | null>, wanted: boolean, rank: number): boolean {
    const [live, setLive] = React.useState(false);
    const own = React.useRef<Slot | null>(null);
    React.useEffect(() => {
        const node = ref.current as unknown as Element | null;
        if (!isWeb || !wanted || !node || typeof IntersectionObserver === 'undefined') return;
        const slot: Slot = { id: ++lastId, visible: false, rank, top: 0, left: 0, node, set: setLive };
        own.current = slot;
        slots.set(slot.id, slot);
        const observer = new IntersectionObserver(([entry]) => {
            slot.visible = entry.isIntersecting && entry.intersectionRatio >= 0.2;
            settle();
        }, { threshold: [0, 0.2, 0.6] });
        observer.observe(node);
        return () => { observer.disconnect(); slots.delete(slot.id); own.current = null; setLive(false); settle(); };
    }, [wanted]);
    React.useEffect(() => {
        if (own.current && own.current.rank !== rank) { own.current.rank = rank; settle(); }
    }, [rank]);
    return live;
}

const VIRTUAL_WIDTH = 1280;

/**
 * An entry as a picture: the page itself drawn small where there is room to run it, and otherwise a
 * cover set in type. The cover is paper in both themes, like the page it stands for.
 */
export const HubMiniature = React.memo(function HubMiniature({ resource, rank = 0, delay = 0, large = false, cover }: { resource: HubResource; rank?: number; delay?: number; large?: boolean; /** Stands where no page runs, in place of the printed cover. */ cover?: React.ReactNode }) {
    const ref = React.useRef<View>(null);
    const [box, setBox] = React.useState({ width: 0, height: 0 });
    const live = useLiveSlot(ref, resource.hosted, rank);
    const [html, setHtml] = React.useState<{ key: string; text: string } | null>(null);
    const key = `${resource.id} ${resource.editRevision}`;
    React.useEffect(() => {
        if (!live) { setHtml(null); return; }
        let current = true;
        // Moving quickly along a list does not start every page on the way.
        const timer = setTimeout(() => { loadHubPreview(resource).then((text) => { if (current) setHtml({ key, text }); }, () => {}); }, delay);
        return () => { current = false; clearTimeout(timer); };
    }, [live, key, delay]);
    const scale = box.width / VIRTUAL_WIDTH;
    return (
        <View ref={ref} pointerEvents="none" onLayout={({ nativeEvent: { layout } }) => setBox((known) => (known.width === layout.width && known.height === layout.height ? known : { width: layout.width, height: layout.height }))}
            style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, overflow: 'hidden', backgroundColor: cover ? 'transparent' : print.paper }}>
            {cover ?? <TypeCover resource={resource} large={large} />}
            {isWeb && html?.key === key && scale > 0 ? (
                <View testID={`hub-live-${resource.id}`} style={[{ position: 'absolute', top: 0, left: 0, backgroundColor: print.paper, width: VIRTUAL_WIDTH, height: Math.ceil(box.height / scale), transform: [{ scale }] }, webStyle({ transformOrigin: '0 0' })]}>
                    <HubPage key={key} still html={html.text} title={resource.name} />
                </View>
            ) : null}
        </View>
    );
});

function TypeCover({ resource, large }: { resource: HubResource; large: boolean }) {
    return (
        <View style={{ flex: 1, padding: large ? 26 : 18, justifyContent: 'space-between' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text numberOfLines={1} style={{ flex: 1, fontSize: 11, lineHeight: 16, letterSpacing: 0.4, color: print.mute }}>{resource.project} · {resource.type}</Text>
                {resource.hosted ? null : <Ionicons name="link-outline" size={14} color={print.mute} />}
            </View>
            <View style={{ gap: 12 }}>
                <View style={{ width: 28, height: 1, backgroundColor: print.ink }} />
                <Text numberOfLines={3} style={{ fontSize: large ? 24 : 19, lineHeight: large ? 34 : 27, color: print.ink, ...serif }}>{resource.name}</Text>
            </View>
        </View>
    );
}
