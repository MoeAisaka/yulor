/** Compact above-composer quick-summon bar for authorized Digital Specialists. */
import * as React from 'react';
import { Image, Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import {
    buildMentionTokenMaps,
    getCachedMentionColleagues,
    getCachedMentionSpecialists,
    prefetchCollaborationMentions,
    recordCollaborationMentionSelection,
    subscribeCollaborationMentions,
    type MentionableSpecialist,
} from '@/sync/collaborationMentionStore';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { lmcColors } from './lmcColors';

const USAGE_STORAGE_PREFIX = 'yulor:quick-specialist-usage:v1:';
const COLLAPSED_STORAGE_PREFIX = 'yulor:quick-specialist-bar-collapsed:v1:';
const DEFAULT_MAX_ITEMS = 5;

const usageMemory = new Map<string, Record<string, number>>();
const collapsedMemory = new Map<string, boolean>();

export function readQuickSpecialistUsage(accountId: string | null | undefined): Record<string, number> {
    if (!accountId) return {};
    try {
        if (typeof localStorage !== 'undefined') {
            const raw = JSON.parse(localStorage.getItem(USAGE_STORAGE_PREFIX + accountId) ?? 'null');
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                const clean: Record<string, number> = {};
                for (const [k, v] of Object.entries(raw)) {
                    if (typeof v === 'number' && Number.isFinite(v) && v > 0) clean[k] = Math.floor(v);
                }
                usageMemory.set(accountId, clean);
                return clean;
            }
        }
    } catch {
        // Fall through to memory cache.
    }
    return { ...(usageMemory.get(accountId) ?? {}) };
}

export function recordQuickSpecialistUsage(accountId: string | null | undefined, specialistId: string): Record<string, number> {
    if (!accountId || !specialistId) return {};
    const cur = readQuickSpecialistUsage(accountId);
    const next = { ...cur, [specialistId]: (cur[specialistId] ?? 0) + 1 };
    usageMemory.set(accountId, next);
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(USAGE_STORAGE_PREFIX + accountId, JSON.stringify(next));
        }
    } catch {
        // Ignore storage quota / private mode failures.
    }
    return next;
}

export function readQuickSpecialistBarCollapsed(accountId: string | null | undefined): boolean {
    if (!accountId) return false;
    try {
        if (typeof localStorage !== 'undefined') {
            const raw = localStorage.getItem(COLLAPSED_STORAGE_PREFIX + accountId);
            if (raw === '1') return true;
            if (raw === '0') return false;
        }
    } catch {
        // Ignore storage failures.
    }
    return collapsedMemory.get(accountId) ?? false;
}

export function writeQuickSpecialistBarCollapsed(accountId: string | null | undefined, collapsed: boolean): void {
    if (!accountId) return;
    collapsedMemory.set(accountId, collapsed);
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(COLLAPSED_STORAGE_PREFIX + accountId, collapsed ? '1' : '0');
        }
    } catch {
        // Ignore storage failures.
    }
}

function tokenizeContext(text: string): string[] {
    const clean = text.trim().toLowerCase();
    if (!clean) return [];
    const tokens = new Set<string>();
    const re = /[a-z0-9]{2,20}|[\u4e00-\u9fff]{2,6}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(clean)) !== null) {
        tokens.add(m[0]);
        if (tokens.size >= 24) break;
    }
    return [...tokens];
}

/**
 * Ranks authorized Digital Specialists by:
 *   1. Relevance to the current session title / context keywords,
 *   2. Per-account usage frequency,
 *   3. Live active runs, then deterministic original order.
 */
export function rankQuickSummonSpecialists(
    specialists: readonly MentionableSpecialist[],
    options: {
        usageCounts?: Readonly<Record<string, number>>;
        contextText?: string | null;
        maxItems?: number;
    } = {},
): MentionableSpecialist[] {
    if (specialists.length === 0) return [];
    const maxItems = Math.max(1, options.maxItems ?? DEFAULT_MAX_ITEMS);
    const usage = options.usageCounts ?? {};
    const ctxTokens = tokenizeContext(options.contextText ?? '');

    const scored = specialists.map((spec, index) => {
        const haystack = [spec.name, spec.slug, spec.role, spec.duty].filter(Boolean).join(' ').toLowerCase();
        let contextScore = 0;
        if (ctxTokens.length > 0 && haystack) {
            for (const tok of ctxTokens) {
                if (haystack.includes(tok)) contextScore += 1;
            }
        }
        const freq = usage[spec.id] ?? 0;
        return { spec, index, contextScore, freq };
    });

    scored.sort((a, b) => (
        b.contextScore - a.contextScore
        || b.freq - a.freq
        || b.spec.activeRuns - a.spec.activeRuns
        || a.index - b.index
    ));

    return scored.slice(0, maxItems).map((item) => item.spec);
}

/** Pure visibility predicate: yields cleanly whenever queue/attachment/quote strips or autocomplete are active. */
export function shouldShowQuickSpecialistBar(input: {
    enabled: boolean;
    specialistCount: number;
    hasQueue: boolean;
    hasAttachments: boolean;
    hasQuotes: boolean;
    autocompleteOpen: boolean;
}): boolean {
    return input.enabled
        && input.specialistCount > 0
        && !input.hasQueue
        && !input.hasAttachments
        && !input.hasQuotes
        && !input.autocompleteOpen;
}

/** Boundary-aware check so `@Alpha` never falsely matches `@AlphaBot`. */
export function hasComposerMentionToken(text: string, mentionToken: string): boolean {
    if (!text || !mentionToken) return false;
    const escaped = mentionToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|\\s)${escaped}(?=$|[\\s,，。.;:!?！？])`);
    return re.test(text);
}

/** Appends a disambiguated mention token to composer text without duplicating an existing exact token. */
export function appendComposerMentionToken(current: string, mentionToken: string): string {
    if (current.trim().length === 0) return `${mentionToken} `;
    if (hasComposerMentionToken(current, mentionToken)) return current;
    return `${current.trimEnd()} ${mentionToken} `;
}

export const ComposerSpecialistQuickBar = React.memo(function ComposerSpecialistQuickBar(props: {
    sessionId?: string | null;
    contextText?: string | null;
    hasQueue: boolean;
    hasAttachments: boolean;
    hasQuotes: boolean;
    autocompleteOpen: boolean;
    onSummon: (specialist: MentionableSpecialist, mentionToken: string) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { accountId } = useCurrentLmcAccount();
    const zh = isChineseLanguage(getCurrentLanguage());
    const [specialists, setSpecialists] = React.useState<MentionableSpecialist[]>(() => getCachedMentionSpecialists());
    const [usageCounts, setUsageCounts] = React.useState<Record<string, number>>(() => readQuickSpecialistUsage(accountId));
    const [collapsed, setCollapsed] = React.useState<boolean>(() => readQuickSpecialistBarCollapsed(accountId));

    React.useEffect(() => {
        setUsageCounts(readQuickSpecialistUsage(accountId));
        setCollapsed(readQuickSpecialistBarCollapsed(accountId));
    }, [accountId]);

    React.useEffect(() => {
        prefetchCollaborationMentions();
        setSpecialists(getCachedMentionSpecialists());
        return subscribeCollaborationMentions(() => {
            setSpecialists(getCachedMentionSpecialists());
        });
    }, [accountId]);

    const ranked = React.useMemo(
        () => rankQuickSummonSpecialists(specialists, { usageCounts, contextText: props.contextText, maxItems: DEFAULT_MAX_ITEMS }),
        [specialists, usageCounts, props.contextText],
    );
    const mentionTokens = React.useMemo(
        () => buildMentionTokenMaps(specialists, getCachedMentionColleagues()).specialistTokenById,
        [specialists],
    );

    const allowed = shouldShowQuickSpecialistBar({
        enabled: Platform.OS === 'web' && Boolean(props.sessionId),
        specialistCount: ranked.length,
        hasQueue: props.hasQueue,
        hasAttachments: props.hasAttachments,
        hasQuotes: props.hasQuotes,
        autocompleteOpen: props.autocompleteOpen,
    });
    if (!allowed) return null;

    const handleToggleCollapse = (next: boolean) => {
        setCollapsed(next);
        writeQuickSpecialistBarCollapsed(accountId, next);
    };

    if (collapsed) {
        return (
            <View testID="composer-specialist-bar-collapsed" style={{ flexDirection: 'row', justifyContent: 'flex-end', paddingBottom: 4 }}>
                <Pressable
                    testID="composer-specialist-bar-expand"
                    interaction="control"
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.composer.quickSummonExpand')}
                    onPress={() => handleToggleCollapse(false)}
                    style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        height: 24,
                        paddingHorizontal: 8,
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: theme.colors.surface,
                        opacity: pressed ? 0.72 : 0.86,
                    })}
                >
                    <Ionicons name="sparkles-outline" size={12} color={theme.colors.textSecondary} />
                    <Text style={{ fontSize: 11, lineHeight: 15, color: theme.colors.textSecondary, ...Typography.default() }}>
                        {t('lmc.composer.quickSummonLabel')}
                    </Text>
                </Pressable>
            </View>
        );
    }

    const handlePick = (spec: MentionableSpecialist) => {
        const mentionToken = mentionTokens.get(spec.id) ?? `@${spec.name}`;
        const nextCounts = recordQuickSpecialistUsage(accountId, spec.id);
        setUsageCounts(nextCounts);
        if (props.sessionId) {
            recordCollaborationMentionSelection(props.sessionId, {
                kind: 'specialist',
                key: `specialist:${spec.id}`,
                mentionText: mentionToken,
                specialist: spec,
                score: 1,
            });
        }
        props.onSummon(spec, mentionToken);
    };

    return (
        <View
            testID="composer-specialist-bar"
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingBottom: 6,
                paddingHorizontal: 2,
            }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                <Ionicons name="sparkles-outline" size={12} color={theme.colors.textSecondary} />
                <Text style={{ fontSize: 11, lineHeight: 15, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                    {zh ? '召唤' : 'Summon'}
                </Text>
            </View>
            <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 4 }}
                style={{ flex: 1, minWidth: 0 }}
            >
                {ranked.map((spec) => (
                    <Pressable
                        key={spec.id}
                        testID={`composer-specialist-pill-${spec.id}`}
                        interaction="control"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.composer.quickSummonPillA11y', { name: spec.name })}
                        onPress={() => handlePick(spec)}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            height: 26,
                            paddingLeft: 4,
                            paddingRight: 9,
                            borderRadius: 13,
                            borderWidth: 1,
                            borderColor: colors.border,
                            backgroundColor: theme.colors.surface,
                            opacity: pressed ? 0.7 : 1,
                        })}
                    >
                        {spec.avatarUrl ? (
                            <Image
                                source={{ uri: spec.avatarUrl }}
                                accessibilityIgnoresInvertColors
                                style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: colors.subtle }}
                            />
                        ) : (
                            <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
                                <Text style={{ fontSize: 10, lineHeight: 12, color: colors.brandInk, ...Typography.default('semiBold') }}>
                                    {Array.from(spec.name.trim())[0]?.toUpperCase() ?? '@'}
                                </Text>
                            </View>
                        )}
                        <Text numberOfLines={1} style={{ maxWidth: 104, fontSize: 12, lineHeight: 16, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {spec.name}
                        </Text>
                    </Pressable>
                ))}
            </ScrollView>
            <Pressable
                testID="composer-specialist-bar-collapse"
                interaction="control"
                accessibilityRole="button"
                accessibilityLabel={t('lmc.composer.quickSummonCollapse')}
                hitSlop={6}
                onPress={() => handleToggleCollapse(true)}
                style={({ pressed }) => ({
                    width: 24,
                    height: 24,
                    borderRadius: 12,
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    opacity: pressed ? 0.6 : 0.75,
                })}
            >
                <Ionicons name="close" size={13} color={theme.colors.textSecondary} />
            </Pressable>
        </View>
    );
});
