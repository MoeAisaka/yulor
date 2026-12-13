import type { Ionicons } from '@expo/vector-icons';
import type { YulorTierId } from '@/utils/lmc/yulorTier';
import type { SettingsTone } from './settings/settingsPrimitives';

export const YULOR_TIER_TONE: Record<YulorTierId, SettingsTone> = {
    basic: 'neutral',
    plus: 'accent',
    pro: 'success',
};

export const YULOR_TIER_ICON: Record<YulorTierId, keyof typeof Ionicons.glyphMap> = {
    basic: 'cloud-outline',
    plus: 'laptop-outline',
    pro: 'rocket-outline',
};
