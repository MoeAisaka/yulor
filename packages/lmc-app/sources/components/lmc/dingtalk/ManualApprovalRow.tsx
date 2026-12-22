import * as React from 'react';
import { View } from 'react-native';
import { Item } from '@/components/Item';
import { Switch } from '@/components/Switch';
import { SettingsRowIcon } from '@/components/lmc/settings/settingsPrimitives';
import type { RoleProfile } from '@/sync/apiAccounts';
import type { DingtalkConfig, DingtalkConfigPatch } from '@/sync/apiDingtalk';
import { getCurrentLanguage, isChineseLanguage } from '@/text';

export function manualApprovalCopy() {
    return isChineseLanguage(getCurrentLanguage())
        ? {
            title: '新注册需人工审批',
            hint: '关闭后，通过钉钉验证的员工按所在部门绑定的角色自动开通；非钉钉账号或部门未绑定角色的仍需审批。',
            needsSelfSignup: '需先开启钉钉自助开户，这项设置才会生效。',
            mapped: (roles: number, departments: number) => roles === 0
                ? '还没有角色绑定部门'
                : `已有 ${roles} 个角色绑定 ${departments} 个部门`,
            openRoles: '查看角色配置',
        }
        : {
            title: 'Require manual approval for new sign-ups',
            hint: 'When off, DingTalk-verified employees are activated with the role bound to their department. Non-DingTalk accounts and unmapped departments still wait for approval.',
            needsSelfSignup: 'Turn on DingTalk self-onboarding first; this applies to it.',
            mapped: (roles: number, departments: number) => roles === 0
                ? 'No role is bound to a department yet'
                : `${roles} role${roles === 1 ? '' : 's'} bound to ${departments} department${departments === 1 ? '' : 's'}`,
            openRoles: 'Open role profiles',
        };
}

/**
 * The approval switch for DingTalk self-onboarding and how many departments it
 * would activate. Renders nothing against servers without department activation.
 */
export function ManualApprovalRow({ config, busy, onSave, profiles, onOpenRoles, showDivider }: {
    config: DingtalkConfig;
    busy: boolean;
    onSave: (patch: DingtalkConfigPatch) => void;
    /** Null while role profiles are unavailable. */
    profiles: readonly RoleProfile[] | null;
    onOpenRoles?: () => void;
    showDivider?: boolean;
}) {
    if (config.autoApproveByDepartment === undefined) return null;
    const copy = manualApprovalCopy();
    const active = config.autoProvisionPending === true;
    const manual = config.autoApproveByDepartment !== true;
    const bound = (profiles ?? []).filter((profile) => (profile.departmentIds?.length ?? 0) > 0);
    const departments = bound.reduce((total, profile) => total + (profile.departmentIds?.length ?? 0), 0);
    return (
        <>
            <View testID="manual-approval-row">
                <Item
                    title={copy.title}
                    subtitle={active ? copy.hint : `${copy.hint} ${copy.needsSelfSignup}`}
                    subtitleLines={0}
                    icon={<SettingsRowIcon name="checkmark-done-outline" tone={active && !manual ? 'warning' : 'neutral'} />}
                    rightElement={<Switch
                        testID="manual-approval-switch"
                        value={manual}
                        disabled={busy || !active}
                        accessibilityLabel={copy.title}
                        onValueChange={(next: boolean) => onSave({ autoApproveByDepartment: !next })}
                    />}
                    showChevron={false}
                    showDivider={profiles !== null || showDivider}
                />
            </View>
            {profiles !== null && (
                <View testID="manual-approval-mapping">
                    <Item
                        title={copy.mapped(bound.length, departments)}
                        subtitle={onOpenRoles ? copy.openRoles : undefined}
                        icon={<SettingsRowIcon name="id-card-outline" />}
                        onPress={onOpenRoles}
                        showChevron={Boolean(onOpenRoles)}
                        showDivider={showDivider}
                    />
                </View>
            )}
        </>
    );
}
