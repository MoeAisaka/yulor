import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import Fuse from 'fuse.js';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { FileIcon } from '@/components/FileIcon';
import { Modal } from '@/modal';
import { lmcColors } from '@/components/lmc/lmcColors';
import { lmcElevation, lmcSurfaceBorder } from '@/components/lmc/elevation';
import { storage, useSessionMessages, useSessionProjectFiles } from '@/sync/storage';
import { getProjectFiles } from '@/sync/projectFiles';
import { collectSessionResources } from '@/utils/sessionResources';
import { t } from '@/text';
import { fileBaseName, fileDirName, normalizeReaderPath, useSessionReaderState } from './fileReaderStore';

export interface QuickOpenItem {
    path: string;
    fileName: string;
    dirPath: string;
    isOpenTab: boolean;
    isRecent: boolean;
    isSessionTouched: boolean;
}

export function parseQuickOpenQuery(raw: string): { query: string; line: number | null } {
    const trimmed = raw.trim();
    const match = trimmed.match(/^(.*?):(\d+)$/);
    if (match) {
        const line = Number.parseInt(match[2], 10);
        if (Number.isFinite(line) && line > 0) {
            return { query: match[1].trim(), line };
        }
    }
    return { query: trimmed, line: null };
}

function subsequenceScore(query: string, target: string): number | null {
    const q = query.toLowerCase();
    const t = target.toLowerCase();
    let qi = 0;
    let firstIdx = -1;
    let prevIdx = -1;
    let consecutive = 0;
    let boundaryBonus = 0;

    for (let ti = 0; ti < t.length && qi < q.length; ti++) {
        if (t[ti] === q[qi]) {
            if (firstIdx === -1) firstIdx = ti;
            if (prevIdx === ti - 1) consecutive += 1;
            const prevCh = ti > 0 ? target[ti - 1] : '/';
            const curCh = target[ti];
            if (ti === 0 || prevCh === '/' || prevCh === '_' || prevCh === '-' || prevCh === '.' || (curCh >= 'A' && curCh <= 'Z')) {
                boundaryBonus += 1;
            }
            prevIdx = ti;
            qi += 1;
        }
    }
    if (qi !== q.length) return null;
    const span = prevIdx - firstIdx + 1;
    const compactness = q.length / Math.max(span, q.length);
    return Math.max(0.01, 0.35 - compactness * 0.18 - (consecutive / q.length) * 0.1 - (boundaryBonus / q.length) * 0.08 + firstIdx * 0.001);
}

export function rankQuickOpenItems(
    items: QuickOpenItem[],
    query: string,
    limit = 60,
): QuickOpenItem[] {
    const q = query.trim();
    if (!q) {
        return [...items]
            .sort((a, b) => {
                const score = (x: QuickOpenItem) =>
                    (x.isOpenTab ? 40 : 0) + (x.isRecent ? 20 : 0) + (x.isSessionTouched ? 10 : 0);
                const diff = score(b) - score(a);
                if (diff !== 0) return diff;
                return a.path.localeCompare(b.path);
            })
            .slice(0, limit);
    }

    const fuse = new Fuse(items, {
        keys: [
            { name: 'fileName', weight: 2.5 },
            { name: 'path', weight: 1.0 },
        ],
        threshold: 0.45,
        includeScore: true,
        ignoreLocation: true,
    });

    const scored = new Map<string, { item: QuickOpenItem; finalScore: number }>();

    for (const r of fuse.search(q)) {
        const bonus = (r.item.isOpenTab ? 0.12 : 0) + (r.item.isRecent ? 0.07 : 0) + (r.item.isSessionTouched ? 0.05 : 0);
        scored.set(r.item.path, { item: r.item, finalScore: (r.score ?? 1) - bonus });
    }

    for (const item of items) {
        const nameScore = subsequenceScore(q, item.fileName);
        const pathScore = subsequenceScore(q, item.path);
        const sub = nameScore !== null ? nameScore * 0.85 : (pathScore !== null ? pathScore + 0.08 : null);
        if (sub === null) continue;
        const bonus = (item.isOpenTab ? 0.12 : 0) + (item.isRecent ? 0.07 : 0) + (item.isSessionTouched ? 0.05 : 0);
        const candidate = sub - bonus;
        const existing = scored.get(item.path);
        if (!existing || candidate < existing.finalScore) {
            scored.set(item.path, { item, finalScore: candidate });
        }
    }

    return Array.from(scored.values())
        .sort((a, b) => a.finalScore - b.finalScore)
        .slice(0, limit)
        .map((r) => r.item);
}

interface QuickOpenFileDialogProps {
    sessionId: string;
    onSelect: (path: string, line?: number | null) => void;
    onClose?: () => void;
}

export function QuickOpenFileDialog({ sessionId, onSelect, onClose }: QuickOpenFileDialogProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const inputRef = React.useRef<TextInput | null>(null);
    const [rawQuery, setRawQuery] = React.useState('');
    const [selectedIdx, setSelectedIdx] = React.useState(0);
    const [loading, setLoading] = React.useState(false);

    const projectFiles = useSessionProjectFiles(sessionId);
    const { messages } = useSessionMessages(sessionId);
    const readerState = useSessionReaderState(sessionId);

    React.useEffect(() => {
        const timer = setTimeout(() => inputRef.current?.focus(), 40);
        return () => clearTimeout(timer);
    }, []);

    React.useEffect(() => {
        let cancelled = false;
        const pathKey = storage.getState().getSessionPathKey(sessionId);
        if (!pathKey) return;
        const existing = storage.getState().pathProjectFiles[pathKey];
        if (existing && existing.files.length > 0) return;

        setLoading(true);
        void getProjectFiles(sessionId).then((res) => {
            if (cancelled) return;
            if (res) storage.getState().applyProjectFiles(pathKey, res);
            setLoading(false);
        });
        return () => { cancelled = true; };
    }, [sessionId]);

    const allItems = React.useMemo<QuickOpenItem[]>(() => {
        const openSet = new Set(readerState.tabs.map(normalizeReaderPath));
        const recentSet = new Set(readerState.recentPaths.map(normalizeReaderPath));
        const touchedList = collectSessionResources(messages).map(normalizeReaderPath).filter(Boolean);
        const touchedSet = new Set(touchedList);

        const byPath = new Map<string, QuickOpenItem>();
        const add = (rawPath: string) => {
            const path = normalizeReaderPath(rawPath);
            if (!path || byPath.has(path)) return;
            byPath.set(path, {
                path,
                fileName: fileBaseName(path),
                dirPath: fileDirName(path),
                isOpenTab: openSet.has(path),
                isRecent: recentSet.has(path),
                isSessionTouched: touchedSet.has(path),
            });
        };

        readerState.tabs.forEach(add);
        readerState.recentPaths.forEach(add);
        touchedList.forEach(add);
        (projectFiles?.files ?? []).forEach((f) => add(f.fullPath));

        return Array.from(byPath.values());
    }, [readerState.tabs, readerState.recentPaths, messages, projectFiles]);

    const { query, line } = React.useMemo(() => parseQuickOpenQuery(rawQuery), [rawQuery]);
    const results = React.useMemo(() => rankQuickOpenItems(allItems, query, 50), [allItems, query]);

    React.useEffect(() => {
        setSelectedIdx(0);
    }, [rawQuery]);

    const commitItem = React.useCallback((item: QuickOpenItem) => {
        onClose?.();
        onSelect(item.path, line);
    }, [onClose, onSelect, line]);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => (results.length === 0 ? 0 : (i + 1) % results.length));
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => (results.length === 0 ? 0 : (i - 1 + results.length) % results.length));
            } else if (e.key === 'Enter') {
                const picked = results[selectedIdx];
                if (picked) {
                    e.preventDefault();
                    commitItem(picked);
                }
            } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose?.();
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [results, selectedIdx, commitItem, onClose]);

    return (
        <View style={[styles.shell, { backgroundColor: theme.colors.surface }, lmcSurfaceBorder(theme), lmcElevation(theme, 3)]}>
            <View style={[styles.inputRow, { borderBottomColor: theme.colors.divider }]}>
                <Ionicons name="search-outline" size={18} color={theme.colors.textSecondary} />
                <TextInput
                    ref={inputRef}
                    value={rawQuery}
                    onChangeText={setRawQuery}
                    placeholder={t('codeReader.quickOpenPlaceholder')}
                    placeholderTextColor={theme.colors.input.placeholder}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[styles.input, { color: theme.colors.text }]}
                />
                {line ? (
                    <View style={[styles.lineBadge, { backgroundColor: `${colors.brand}1F` }]}>
                        <Text style={[styles.lineBadgeText, { color: colors.brandInk }]}>:{line}</Text>
                    </View>
                ) : null}
                {loading && <ActivityIndicator size="small" color={theme.colors.textSecondary} />}
                <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.common.close')} onPress={onClose} style={styles.closeBtn}>
                    <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
                </Pressable>
            </View>

            <ScrollView style={styles.list} contentContainerStyle={styles.listContent} keyboardShouldPersistTaps="handled">
                {results.length === 0 ? (
                    <View style={styles.empty}>
                        <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>
                            {loading ? t('common.loading') : t('files.noFilesFound')}
                        </Text>
                    </View>
                ) : (
                    results.map((item, idx) => {
                        const active = idx === selectedIdx;
                        return (
                            <Pressable
                                key={item.path}
                                onPress={() => commitItem(item)}
                                onHoverIn={() => setSelectedIdx(idx)}
                                style={[
                                    styles.itemRow,
                                    active && { backgroundColor: theme.colors.surfaceSelected },
                                ]}
                            >
                                <FileIcon fileName={item.fileName} size={17} />
                                <View style={{ flex: 1, minWidth: 0 }}>
                                    <Text numberOfLines={1} style={[styles.fileName, { color: theme.colors.text }]}>
                                        {item.fileName}
                                    </Text>
                                    {item.dirPath ? (
                                        <Text numberOfLines={1} style={[styles.dirPath, { color: theme.colors.textSecondary }]}>
                                            {item.dirPath}
                                        </Text>
                                    ) : null}
                                </View>
                                {item.isOpenTab ? (
                                    <View style={[styles.tag, { backgroundColor: `${colors.brand}1F` }]}>
                                        <Text style={[styles.tagText, { color: colors.brandInk }]}>{t('codeReader.badgeOpen')}</Text>
                                    </View>
                                ) : item.isSessionTouched ? (
                                    <View style={[styles.tag, { backgroundColor: theme.colors.surfaceHigh }]}>
                                        <Text style={[styles.tagText, { color: theme.colors.textSecondary }]}>{t('codeReader.badgeSession')}</Text>
                                    </View>
                                ) : item.isRecent ? (
                                    <View style={[styles.tag, { backgroundColor: theme.colors.surfaceHigh }]}>
                                        <Text style={[styles.tagText, { color: theme.colors.textSecondary }]}>{t('codeReader.badgeRecent')}</Text>
                                    </View>
                                ) : null}
                            </Pressable>
                        );
                    })
                )}
            </ScrollView>

            <View style={[styles.footer, { borderTopColor: theme.colors.divider }]}>
                <Text style={[styles.footerText, { color: theme.colors.textSecondary }]}>
                    {t('codeReader.quickOpenHint')}
                </Text>
            </View>
        </View>
    );
}

export function openQuickOpenFileDialog(
    sessionId: string,
    onSelect: (path: string, line?: number | null) => void,
) {
    Modal.show({
        component: QuickOpenFileDialog,
        props: { sessionId, onSelect },
        blurBackdrop: true,
    });
}

const styles = StyleSheet.create((theme) => ({
    shell: {
        width: '92%',
        maxWidth: 620,
        maxHeight: '72%',
        borderRadius: 16,
        overflow: 'hidden',
        alignSelf: 'center',
    },
    inputRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 14,
        height: 48,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    input: {
        flex: 1,
        minWidth: 0,
        fontSize: 14.5,
        ...Typography.default(),
        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
    },
    lineBadge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 },
    lineBadgeText: { fontSize: 12, ...Typography.mono() },
    closeBtn: { padding: 4, borderRadius: 8 },
    list: { maxHeight: 400 },
    listContent: { padding: 6 },
    empty: { paddingVertical: 32, alignItems: 'center' },
    emptyText: { fontSize: 13, ...Typography.default() },
    itemRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 9,
    },
    fileName: { fontSize: 13.5, ...Typography.default('semiBold') },
    dirPath: { fontSize: 11.5, marginTop: 1, ...Typography.default() },
    tag: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999 },
    tagText: { fontSize: 10.5, ...Typography.default('semiBold') },
    footer: {
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderTopWidth: StyleSheet.hairlineWidth,
    },
    footerText: { fontSize: 11.5, ...Typography.default() },
}));
