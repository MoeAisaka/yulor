import * as React from 'react';
import type { HubPageProps } from './HubPage';

/** Without `allow-same-origin` the page has an origin of its own: no storage, cookies or session of this app. */
export const READER_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';
export const STILL_SANDBOX = 'allow-scripts';

export function HubPage({ html, title, still = false, onScroll, onEscape }: HubPageProps) {
    const frame = React.useRef<HTMLIFrameElement>(null);
    const [ready, setReady] = React.useState(false);
    const heard = React.useRef({ onScroll, onEscape });
    heard.current = { onScroll, onEscape };
    React.useEffect(() => {
        if (still) return;
        const listen = (event: MessageEvent) => {
            // Any window can post a message; only this page's own ones count.
            if (!frame.current || event.source !== frame.current.contentWindow) return;
            const said = (event.data as { yulorPreview?: unknown } | null)?.yulorPreview;
            if (said === 'scroll') heard.current.onScroll?.();
            else if (said === 'escape') heard.current.onEscape?.();
        };
        window.addEventListener('message', listen);
        return () => window.removeEventListener('message', listen);
    }, [still]);
    return (
        <iframe
            ref={frame}
            title={title}
            srcDoc={html}
            sandbox={still ? STILL_SANDBOX : READER_SANDBOX}
            referrerPolicy="no-referrer"
            data-lmc-hub-page="true"
            data-ready={ready}
            onLoad={() => setReady(true)}
            {...(still ? { tabIndex: -1, 'aria-hidden': true, scrolling: 'no' } : {})}
            style={{ display: 'block', width: '100%', height: '100%', border: 0, background: 'white', colorScheme: 'light', pointerEvents: still ? 'none' : 'auto' }}
        />
    );
}
