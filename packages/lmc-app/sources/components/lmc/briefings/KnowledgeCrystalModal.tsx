/** One entry of the shared knowledge in full, to read, copy or take into a chat. */
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { Text } from '@/components/StyledText';
import { Modal } from '@/modal';
import { fetchBriefingKnowledge, type SharedKnowledgeItem } from '@/sync/apiBriefings';
import { getCurrentLanguage, t } from '@/text';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import { UnitTypeTag } from './KnowledgeCrystalsSection';
import { LoungeButton } from './loungeControls';
import { installLoungeStyle } from './loungeMotion';
import { serif, useLoungePalette } from './loungeTheme';
import { composeCrystalAsk, crystalText, importancePercent, unitTypeLabel } from './sharedKnowledge';
import type { ExecutiveAsk } from './useExecutiveAsk';

type Ask = ExecutiveAsk['ask'];

const fullDate = (at: number) => new Date(at).toLocaleDateString(getCurrentLanguage(), { year: 'numeric', month: 'long', day: 'numeric' });

export const KnowledgeCrystalModal = React.memo(function KnowledgeCrystalModal({ item, ask, onClose }: { item: SharedKnowledgeItem; ask: Ask; onClose?: () => void }) {
    const c = useLoungePalette();
    const [asking, setAsking] = React.useState(false);
    React.useLayoutEffect(installLoungeStyle, []);
    const at = item.updatedAt ?? item.createdAt;
    const copy = async () => {
        try {
            await Clipboard.setStringAsync(crystalText(item));
            showToast(t('common.copied'), 'success');
        } catch {
            showToast(t('lmc.crystals.copyFailed'), 'error');
        }
    };
    const askAbout = async () => {
        setAsking(true);
        // Either the Quick Ask card opens or the question waits on the new-chat page; both are behind this dialog.
        await ask(composeCrystalAsk(item), `crystal-${item.id}`, { displayQuestion: t('lmc.crystals.askQuestion', { title: item.title }), complete: true });
        onClose?.();
    };
    return (
        <UtilityDialog testID="crystal-reader" title={t('lmc.crystals.crystal')} onClose={onClose} maxWidth={760} fitContent>
            <ScrollView testID="crystal-scroll" style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 24, paddingBottom: 32, gap: 20 }}>
                <View style={{ gap: 12, paddingBottom: 20, borderBottomWidth: 1, borderBottomColor: c.line }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 6 }}>
                        <UnitTypeTag label={unitTypeLabel(item.unitType)} />
                        <Text testID="crystal-meta" style={{ flexShrink: 1, fontSize: 13, lineHeight: 20, color: c.mute }}>{[t('lmc.crystals.importance', { percent: importancePercent(item.importance) }), at ? t('lmc.crystals.updated', { when: fullDate(at) }) : null].filter(Boolean).join(' · ')}</Text>
                    </View>
                    <Text accessibilityRole="header" selectable style={{ fontSize: 26, lineHeight: 36, color: c.ink, ...serif }}>{item.title}</Text>
                </View>
                <View testID="crystal-content" style={{ minWidth: 0 }}>
                    <MarkdownView markdown={item.content} allowRecommendations={false} allowInteractive={false} allowHtmlImg={false} allowTones={false} />
                </View>
            </ScrollView>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 10, paddingHorizontal: 20, paddingVertical: 14, borderTopWidth: 1, borderTopColor: c.line }}>
                <LoungeButton testID="crystal-copy" kind="outline" icon="copy-outline" label={t('common.copy')} onPress={() => void copy()} />
                <LoungeButton testID="crystal-ask" kind="primary" icon="sparkles-outline" label={t('lmc.crystals.ask')} busy={asking} onPress={() => void askAbout()} />
            </View>
        </UtilityDialog>
    );
});

export function openKnowledgeCrystal(item: SharedKnowledgeItem, ask: Ask): void {
    Modal.show({ component: KnowledgeCrystalModal, props: { item, ask }, blurBackdrop: true });
}

/** A search result carries only a summary: looks the entry up again and opens it whole. */
export async function openKnowledgeCrystalHit(hit: { id: string; title: string }, ask: Ask): Promise<void> {
    try {
        const cleanQuery = hit.title.replace(/[…]+$/u, '').trim();
        const first = await fetchBriefingKnowledge({ q: cleanQuery, limit: 100 });
        let item = first.items.find((entry) => entry.id === hit.id);
        if (!item && cleanQuery) {
            const fallback = await fetchBriefingKnowledge({ limit: 100 });
            item = fallback.items.find((entry) => entry.id === hit.id);
        }
        if (item) openKnowledgeCrystal(item, ask);
        else showToast(t('lmc.crystals.gone'), 'info');
    } catch {
        showToast(t('lmc.crystals.failed'), 'error');
    }
}
