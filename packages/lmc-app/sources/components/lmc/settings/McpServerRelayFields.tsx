/** How a team's remote MCP is reached. Only full administrators may set it, and the server checks that too. */
import * as React from 'react';
import { TextInput, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { uiFont, uiRadius, uiSpace, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import type { MarketplacePolicy } from '@/sync/apiMarketplace';
import { lmcColors } from '../lmcColors';
import { isTlsPinValid } from './mcpServerRelay';

export function McpServerRelayFields({ testID, zh, serverRelay, tlsPin, allowServerRelay = true, onChange }: {
    testID: string;
    zh: boolean;
    serverRelay: boolean;
    tlsPin: string;
    allowServerRelay?: boolean;
    onChange: (patch: { serverRelay?: boolean; tlsPin?: string }) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const invalid = !isTlsPinValid(tlsPin);
    const label = { ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') };
    const hint = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    return (
        <View testID={testID} style={{ gap: uiSpace.md, padding: uiSpace.md, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border }}>
            {allowServerRelay ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.md }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={label}>{zh ? '经 Yulor 服务端转发' : 'Relay through the Yulor server'}</Text>
                        <Text style={hint}>{zh ? '成员不在公司网络时也能使用，凭据只留在服务端。' : 'Members can use it away from the office network, and its credentials stay on the server.'}</Text>
                    </View>
                    <Switch testID={`${testID}-relay`} accessibilityLabel={zh ? '经 Yulor 服务端转发' : 'Relay through the Yulor server'} value={serverRelay} onValueChange={(next) => onChange({ serverRelay: next })} />
                </View>
            ) : null}
            <View style={{ gap: 4 }}>
                <Text style={label}>{zh ? 'TLS 证书指纹（可选）' : 'TLS certificate fingerprint (optional)'}</Text>
                <TextInput
                    testID={`${testID}-tls-pin`}
                    accessibilityLabel={zh ? 'TLS 证书 SHA-256 指纹' : 'TLS certificate SHA-256 fingerprint'}
                    value={tlsPin}
                    onChangeText={(next) => onChange({ tlsPin: next })}
                    autoCapitalize="none"
                    autoCorrect={false}
                    spellCheck={false}
                    maxLength={128}
                    placeholder="SHA-256"
                    placeholderTextColor={colors.tertiary}
                    style={{ minHeight: 36, paddingHorizontal: 10, borderRadius: uiRadius.control, borderWidth: 1, borderColor: invalid ? uiTones(theme).danger.border : colors.border, color: theme.colors.text, backgroundColor: theme.colors.surface, fontSize: uiFont.bodySm.fontSize, ...Typography.mono() }}
                />
                <Text testID={`${testID}-tls-pin-hint`} style={{ ...hint, ...(invalid ? { color: uiTones(theme).danger.fg } : {}) }}>
                    {invalid
                        ? (zh ? '指纹应为 64 位十六进制，可带冒号。' : 'A fingerprint is 64 hexadecimal digits; colons are fine.')
                        : (zh ? '内网自签证书填写 SHA-256 指纹，只信任这一张证书。' : 'For a self-signed certificate on your network. Only this certificate is trusted.')}
                </Text>
            </View>
        </View>
    );
}

/** Says what "required" means where it is chosen. */
export function PolicyRequiredHint({ policy, zh, testID }: { policy: MarketplacePolicy | undefined; zh: boolean; testID?: string }) {
    const { theme } = useUnistyles();
    if (policy !== 'required') return null;
    return <Text testID={testID} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{zh ? '全员必用 · 不可关闭：范围内成员自动启用，不能自行关闭。' : 'Required · always on: turned on for everyone in the audience, who cannot turn it off.'}</Text>;
}
