import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({ View: 'View', ActivityIndicator: 'ActivityIndicator', Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 1280, height: 800 }) }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: (t: any) => any) => fn({}) },
    useUnistyles: () => ({ theme: { dark: false, colors: { divider: '#ccc', surface: '#fff', surfaceHigh: '#eee', text: '#111', textSecondary: '#666' } } }),
}));
vi.mock('react-native-svg', () => ({ SvgXml: 'SvgXml' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ImagePreviewModal', () => ({ openImagePreview: vi.fn() }));
vi.mock('@/components/SavedFileCard', () => ({ SavedFileCard: 'SavedFileCard' }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/hooks/useAttachmentImage', () => ({
    useAttachmentImage: () => ({ uri: null, loading: false, error: null }),
    downloadDecryptedAttachmentBytes: vi.fn(),
}));
vi.mock('@/utils/deliverResourceFile', () => ({ deliverResourceFile: vi.fn() }));
vi.mock('@/text', () => ({ t: (k: string) => k }));

import { useUnistyles } from 'react-native-unistyles';
import { resolveCustomFileIcon } from '@/components/FileIcon';
import { BubbleAttachments, isImageAttachmentInput } from './FileView';

describe('FileIcon custom format coverage & FileView attachment classification', () => {
    it('provides dedicated non-blank icons for archives, office docs, PDF, media, installers, and empty names', () => {
        expect(resolveCustomFileIcon('performance-system.rar')?.icon).toBe('archive-outline');
        expect(resolveCustomFileIcon('backup.tar.gz')?.icon).toBe('archive-outline');
        expect(resolveCustomFileIcon('bundle.7z')?.icon).toBe('archive-outline');
        expect(resolveCustomFileIcon('report.pdf')?.icon).toBe('document-text-outline');
        expect(resolveCustomFileIcon('spec.docx')?.icon).toBe('document-text-outline');
        expect(resolveCustomFileIcon('metrics.xlsx')?.icon).toBe('grid-outline');
        expect(resolveCustomFileIcon('deck.pptx')?.icon).toBe('easel-outline');
        expect(resolveCustomFileIcon('demo.mp4')?.icon).toBe('videocam-outline');
        expect(resolveCustomFileIcon('voice.mp3')?.icon).toBe('musical-notes-outline');
        expect(resolveCustomFileIcon('installer.dmg')?.icon).toBe('cube-outline');
        expect(resolveCustomFileIcon('local.sqlite3')?.icon).toBe('server-outline');
        expect(resolveCustomFileIcon('')?.icon).toBe('document-outline');
        // Code files continue delegating to Seti icons
        expect(resolveCustomFileIcon('index.tsx')).toBeNull();
    });

    it('classifies non-image attachments like .rar/.pdf/.docx away from ImageFileView', () => {
        expect(isImageAttachmentInput({ name: 'performance-system.rar' })).toBe(false);
        expect(isImageAttachmentInput({ name: 'spec.pdf' })).toBe(false);
        expect(isImageAttachmentInput({ name: 'data.xlsx' })).toBe(false);
        expect(isImageAttachmentInput({ name: 'screenshot.png' })).toBe(true);
        expect(isImageAttachmentInput({ name: 'photo.webp' })).toBe(true);
        expect(isImageAttachmentInput({ name: 'blob-without-ext', image: { width: 800, height: 600 } })).toBe(true);
    });
});

describe('BubbleAttachments layout', () => {
    const files = (names: string[]) => names.map((name, index) => ({ id: `f${index}`, tool: { input: { ref: `r${index}`, name } } })) as any;
    const layout = (names: string[]) => {
        let tree: any;
        act(() => { tree = create(React.createElement(BubbleAttachments, { sessionId: 's', files: files(names) })); });
        const hosts = (prefix: string) => tree.root.findAll((node: any) => node.type === 'Pressable' && String(node.props.testID).startsWith(prefix));
        const widths = hosts('bubble-image-').map((node: any) => node.props.style[1].width);
        const result = { widths, cards: hosts('bubble-file-').length };
        act(() => tree.unmount());
        return result;
    };

    it('shows one large picture, a 2-column or 3-column grid, and cards for other files', () => {
        expect(layout(['a.png'])).toEqual({ widths: [260], cards: 0 });
        expect(layout(['a.png', 'b.png']).widths).toEqual([128, 128]);
        expect(layout(['a.png', 'b.png', 'c.png']).widths).toEqual([84, 84, 84]);
        expect(layout(['a.png', 'b.png', 'c.png', 'd.png']).widths).toEqual([128, 128, 128, 128]);
        expect(layout(['a.png', 'b.png', 'c.png', 'd.png', 'e.png']).widths).toEqual([84, 84, 84, 84, 84]);
        expect(layout(['a.png', 'report.pdf'])).toEqual({ widths: [260], cards: 1 });
    });

    it('gives a file card its own opaque surface, so no bubble shows through its text', () => {
        const { colors } = useUnistyles().theme;
        let tree: any;
        act(() => { tree = create(React.createElement(BubbleAttachments, { sessionId: 's', files: files(['report.xlsx']) })); });
        const card = tree.root.findAll((node: any) => node.type === 'Pressable' && node.props.testID === 'bubble-file-f0')[0];
        for (const pressed of [false, true]) {
            const style = Object.assign({}, ...[card.props.style({ pressed })].flat(3).filter(Boolean));
            // Solid theme colors: nothing translucent, faded or borrowed from the bubble.
            expect([colors.surface, colors.surfaceHigh]).toContain(style.backgroundColor);
            expect(style.borderColor).toBe(colors.divider);
            expect(style.opacity ?? 1).toBe(1);
            expect(style.boxShadow).toMatch(/rgba\(15,23,42,0\.08\)/);
        }
        const inks = card.findAll((node: any) => node.type === 'Text').map((node: any) => Object.assign({}, ...[node.props.style].flat(3).filter(Boolean)).color);
        expect(inks).toEqual([colors.text, colors.textSecondary]);
        act(() => tree.unmount());
    });
});
