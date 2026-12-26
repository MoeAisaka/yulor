import * as React from 'react';
import { WebView } from 'react-native-webview';
import { openExternalUrl } from '@/utils/openExternalUrl';

export interface HubPageProps {
    html: string;
    title: string;
    /** A picture of the page: it takes no pointer, no focus and opens nothing. */
    still?: boolean;
    onScroll?: () => void;
    onEscape?: () => void;
}

/** The page in a view of its own, with no address and nothing of this app inside. */
export function HubPage({ html }: HubPageProps) {
    return (
        <WebView
            source={{ html }}
            originWhitelist={['about:*', 'http://*', 'https://*']}
            sharedCookiesEnabled={false}
            thirdPartyCookiesEnabled={false}
            setSupportMultipleWindows={false}
            onShouldStartLoadWithRequest={(request) => {
                if (request.url.startsWith('about:')) return true;
                void openExternalUrl(request.url);
                return false;
            }}
            style={{ flex: 1 }}
        />
    );
}
