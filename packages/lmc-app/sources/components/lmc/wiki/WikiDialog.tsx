import * as React from 'react';
import { ActivityIndicator, View, useWindowDimensions } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiDialog, uiFont, uiRadius } from '@/components/ui/tokens';
import { Modal } from '@/modal';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { UtilityDialog } from '../UtilityDialog';

type PanelModule = typeof import('./WikiPanel');

// The guide is long text most visits never open, so it is fetched on first use and then kept.
let panelModule: PanelModule | null = null;
let activeWikiModalId: string | null = null;

export function WikiDialog({ onClose, initialArticleId }: { onClose?: () => void; initialArticleId?: string }) {
    const { theme } = useUnistyles();
    const zh = isChineseLanguage(getCurrentLanguage());
    // The role badge shares the title row, which a phone cannot fit both of in full.
    const narrow = useWindowDimensions().width < 480;
    const [panel, setPanel] = React.useState<PanelModule | null>(panelModule);
    const [failed, setFailed] = React.useState(false);
    const mounted = React.useRef(true);

    const load = React.useCallback(() => {
        setFailed(false);
        import('./WikiPanel').then(
            (loaded) => { panelModule = loaded; if (mounted.current) setPanel(loaded); },
            () => { if (mounted.current) setFailed(true); },
        );
    }, []);
    React.useEffect(() => {
        mounted.current = true;
        if (!panelModule) load();
        return () => {
            mounted.current = false;
            activeWikiModalId = null;
        };
    }, [load]);

    const close = React.useCallback(() => {
        activeWikiModalId = null;
        onClose?.();
    }, [onClose]);

    return (
        <UtilityDialog
            title={narrow ? 'Yulor Wiki' : zh ? 'Yulor Wiki · 使用指南' : 'Yulor Wiki & Guide'}
            onClose={close}
            headerRight={panel ? <panel.WikiRoleBadge /> : undefined}
            maxWidth={uiDialog.workspaceWidth}
            testID="wiki-dialog"
        >
            {panel ? <panel.WikiPanel initialArticleId={initialArticleId} onClose={close} /> : (
                <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 }}>
                    {failed ? (
                        <>
                            <Text style={{ ...uiFont.body, color: theme.colors.textSecondary }}>{zh ? '指南没能加载，请检查网络' : 'The guide could not be loaded. Check your connection.'}</Text>
                            <Pressable testID="wiki-retry" accessibilityRole="button" onPress={load} style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider }}>
                                <Text style={{ ...uiFont.bodySm, color: theme.colors.text }}>{zh ? '重试' : 'Retry'}</Text>
                            </Pressable>
                        </>
                    ) : <ActivityIndicator color={theme.colors.textSecondary} />}
                </View>
            )}
        </UtilityDialog>
    );
}

/** Opens the guide, optionally at one article. */
export function openWiki(initialArticleId?: string) {
    if (activeWikiModalId) {
        Modal.hide(activeWikiModalId);
        activeWikiModalId = null;
    }
    activeWikiModalId = Modal.show({
        component: WikiDialog,
        props: { initialArticleId },
        staticWebPresentation: true,
        animateExit: true,
    });
}
