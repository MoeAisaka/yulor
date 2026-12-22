import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const openImagePreview = vi.hoisted(() => vi.fn());
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', ScrollView: 'ScrollView', View: 'View', Platform: { OS: 'web' } }));
vi.mock('react-native-unistyles', () => {
    const theme = { colors: { radio: {} } };
    return { StyleSheet: { create: (styles: any) => styles(theme) }, useUnistyles: () => ({ theme }) };
});
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => 'off' }));
vi.mock('@/sync/personalization', () => ({ motionDuration: () => 0 }));
vi.mock('@/sync/attachmentUploadState', () => ({ useAttachmentUploadState: () => undefined }));
vi.mock('@/utils/thumbhash', () => ({ thumbhashToDataUri: () => null }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('./ImagePreviewModal', () => ({ openImagePreview }));

import { AgentInputAttachmentStrip } from './AgentInputAttachmentStrip';

const file = (id: string, mimeType: string, extra: object = {}) => ({ id, uri: `blob:${id}`, name: `${id}.bin`, mimeType, size: 2048, width: 0, height: 0, ...extra }) as any;

let tree: any;
const render = (images: unknown[], onRemove?: (id: string) => void) => act(() => { tree = create(React.createElement(AgentInputAttachmentStrip, { images, onRemove } as any)); });
const all = (testID: string) => tree.root.findAllByProps({ testID });

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(() => { act(() => tree.unmount()); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('composer attachment strip', () => {
    it('opens a pending picture in the preview', () => {
        const onRemove = vi.fn();
        render([file('shot', 'image/png')], onRemove);
        const [preview] = all('agent-input-attachment-preview');
        expect(preview.props).toMatchObject({ accessibilityRole: 'imagebutton', accessibilityLabel: 'shot.bin' });
        expect(preview.findAllByType('Image')).toHaveLength(1);
        act(() => preview.props.onPress());
        expect(openImagePreview.mock.calls).toEqual([['blob:shot', 'shot.bin']]);
        expect(onRemove).not.toHaveBeenCalled();
    });

    it('removes without opening, from a button beside the preview', () => {
        const onRemove = vi.fn();
        const stopPropagation = vi.fn();
        render([file('shot', 'image/png')], onRemove);
        const [remove] = all('agent-input-attachment-remove');
        expect(all('agent-input-attachment-preview')[0].findAllByProps({ testID: 'agent-input-attachment-remove' })).toHaveLength(0);
        expect(remove.props.accessibilityLabel).toBe('common.delete shot.bin');
        act(() => remove.props.onPress({ stopPropagation }));
        expect(onRemove.mock.calls).toEqual([['shot']]);
        expect(stopPropagation).toHaveBeenCalledOnce();
        expect(openImagePreview).not.toHaveBeenCalled();
        expect(() => act(() => remove.props.onPress())).not.toThrow();
    });

    it('offers no preview for other files, and none without a source', () => {
        const onRemove = vi.fn();
        render([file('notes', 'application/pdf'), file('clip', 'video/mp4')], onRemove);
        expect(all('agent-input-attachment-preview')).toHaveLength(0);
        act(() => all('agent-input-attachment-remove')[1].props.onPress());
        expect(onRemove).toHaveBeenCalledWith('clip');
        act(() => tree.unmount());
        render([file('empty', 'image/png', { uri: '', name: '' })]);
        const [preview] = all('agent-input-attachment-preview');
        expect(preview.props.accessibilityLabel).toBe('lmc.workspace.selectionCopyImage');
        act(() => preview.props.onPress());
        expect(openImagePreview).not.toHaveBeenCalled();
        expect(all('agent-input-attachment-remove')).toHaveLength(0);
    });

    it('renders 3D/CAD and heavy design files as format-aware file cards instead of raster thumbnails', () => {
        render([
            file('chair', 'application/octet-stream', { name: 'chair.glb' }),
            file('layer', 'image/vnd.adobe.photoshop', { name: 'poster.psd' }),
            file('script', 'text/x-python', { name: 'convert.py' }),
        ]);
        expect(all('agent-input-attachment-preview')).toHaveLength(0);
        const icons = tree.root.findAllByType('Ionicons').map((node: any) => node.props.name);
        expect(icons).toEqual(['cube-outline', 'document-outline', 'code-slash-outline']);
    });
});
