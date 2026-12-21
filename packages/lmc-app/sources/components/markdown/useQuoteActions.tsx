import * as React from 'react';
import type { View } from 'react-native';
import type { QuoteActions, QuoteSource } from './quoteCopy';

/** Native has its own long-press copy; the hover bar is web only (see useQuoteActions.web). */
export function useQuoteActions(_source: QuoteSource, _enabled: boolean, _renderCard: () => React.ReactNode): QuoteActions {
    const ref = React.useRef<View>(null);
    return { ref, shown: false, touch: false, items: [], wrapProps: {}, portal: null };
}
