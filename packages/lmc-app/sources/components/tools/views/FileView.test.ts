import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View', ActivityIndicator: 'ActivityIndicator', Platform: { OS: 'web' } }));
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

import { resolveCustomFileIcon } from '@/components/FileIcon';
import { isImageAttachmentInput } from './FileView';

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
