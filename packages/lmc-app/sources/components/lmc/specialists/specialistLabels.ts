import type { DigitalSpecialist, SpecialistBusinessLine, SpecialistMemoryScope, SpecialistPermissionMode, SpecialistShareTier } from '@/sync/apiSpecialists';
import { t } from '@/text';

export function businessLineLabel(line: SpecialistBusinessLine): string {
    switch (line) {
        case 'domestic': return t('lmc.specialists.lineDomestic');
        case 'overseas': return t('lmc.specialists.lineOverseas');
        default: return t('lmc.specialists.lineGeneral');
    }
}

export function shareTierLabel(tier: SpecialistShareTier): string {
    switch (tier) {
        case 'public': return t('lmc.specialists.tierPublic');
        case 'department': return t('lmc.specialists.tierDepartment');
        default: return t('lmc.specialists.tierExclusive');
    }
}

export function memoryScopeLabel(scope: SpecialistMemoryScope): string {
    switch (scope) {
        case 'public_shared_only': return t('lmc.specialists.memoryPublic');
        case 'department_readonly': return t('lmc.specialists.memoryDepartment');
        default: return t('lmc.specialists.memoryPersonal');
    }
}

export function permissionLabel(mode: SpecialistPermissionMode): string {
    switch (mode) {
        case 'yolo': return t('lmc.specialists.permissionYolo');
        case 'read-only': return t('lmc.specialists.permissionReadOnly');
        default: return t('lmc.specialists.permissionDefault');
    }
}

/** Who may use it now, also from a server that does not name the tier yet. */
export function specialistShareTier(specialist: Pick<DigitalSpecialist, 'shareTier' | 'accessScope' | 'audience'>): SpecialistShareTier {
    if (specialist.shareTier) return specialist.shareTier;
    const targeted = specialist.accessScope ? specialist.accessScope === 'exclusive' : specialist.audience?.mode === 'targeted';
    if (!targeted) return 'public';
    return (specialist.audience?.deptIds?.length ?? 0) > 0 ? 'department' : 'exclusive';
}
