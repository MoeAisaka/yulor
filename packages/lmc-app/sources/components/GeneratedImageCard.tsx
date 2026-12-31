import * as React from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';

type Stage = 'skeleton' | 'blur' | 'reveal' | 'complete';

/** The outer box never depends on the decoded image's dimensions. */
export function GeneratedImageCard({ uri, children, ratio = 4 / 3, maxHeight = 420 }: {
    uri?: string | null; children?: React.ReactNode; ratio?: number; maxHeight?: number;
}) {
    const [stage, setStage] = React.useState<Stage>('skeleton');
    React.useEffect(() => {
        setStage('skeleton');
        if (!uri) return;
        let live = true;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const media = Platform.OS === 'web' && typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)');
        const reveal = (reduce: boolean) => {
            if (!live) return;
            if (reduce) { setStage('complete'); return; }
            setStage('blur');
            timers.push(setTimeout(() => setStage('reveal'), 150), setTimeout(() => setStage('complete'), 510));
        };
        if (Platform.OS === 'web' && typeof Image !== 'undefined') {
            const image = new Image();
            image.referrerPolicy = 'no-referrer';
            image.onload = () => reveal(Boolean(media && media.matches));
            image.onerror = () => reveal(true);
            image.src = uri;
        } else if (Platform.OS !== 'web') {
            void AccessibilityInfo.isReduceMotionEnabled().then(reveal, () => reveal(true));
        } else reveal(true);
        return () => { live = false; timers.forEach(clearTimeout); };
    }, [uri]);
    const soft = stage === 'blur';
    return <View testID={'generated-image-' + stage} style={{ width: '100%', aspectRatio: ratio, maxHeight,
        borderRadius: 12, overflow: 'hidden', backgroundColor: 'rgba(135,145,160,0.12)' }}>
        <View style={{ width: '100%', height: '100%', opacity: stage === 'skeleton' ? 0 : soft ? 0.42 : 1,
            ...(Platform.OS === 'web' ? { filter: soft ? 'blur(14px)' : 'none', transition: stage === 'reveal' ? 'filter 340ms ease-out, opacity 340ms ease-out' : 'none' } as object
                : { filter: soft ? [{ blur: 10 }] : [] }) }}>
            {children}
        </View>
    </View>;
}
