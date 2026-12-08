import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' },
    View: 'View',
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#ffffff',
                text: '#111827',
                textSecondary: '#6b7280',
                textLink: '#0060F0',
            },
        },
    }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));

import {
    formatMachineRoleLabel,
    isPortableRole,
    machineRoleIcon,
    machineRoleTone,
} from './settingsPrimitives';

describe('settingsPrimitives machine role helpers', () => {
    it('formats bilingual labels, tones, icons, and portability for personal/work/shared roles', () => {
        expect(formatMachineRoleLabel('personal', true)).toBe('个人机');
        expect(formatMachineRoleLabel('work', true)).toBe('工作机');
        expect(formatMachineRoleLabel('shared', true)).toBe('共用');
        expect(formatMachineRoleLabel(undefined, false)).toBe('Personal');
        expect(formatMachineRoleLabel('work', false)).toBe('Work');
        expect(formatMachineRoleLabel('shared', false)).toBe('Shared');

        expect(machineRoleTone('personal')).toBe('neutral');
        expect(machineRoleTone('work')).toBe('accent');
        expect(machineRoleTone('shared')).toBe('success');

        expect(machineRoleIcon('personal')).toBe('person-outline');
        expect(machineRoleIcon('work')).toBe('briefcase-outline');
        expect(machineRoleIcon('shared')).toBe('people-outline');

        expect(isPortableRole('personal')).toBe(false);
        expect(isPortableRole(undefined)).toBe(false);
        expect(isPortableRole('work')).toBe(true);
        expect(isPortableRole('shared')).toBe(true);
    });
});
