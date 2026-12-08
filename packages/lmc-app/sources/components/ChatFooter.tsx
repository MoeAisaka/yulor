import { Text } from '@/components/StyledText';
import * as React from 'react';
import { View, ViewStyle, TextStyle } from 'react-native';
import { Typography } from '@/constants/Typography';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { useChatMaxWidth } from './ChatWidthContext';
import { t } from '@/text';

interface ChatFooterProps {
    controlledByUser?: boolean;
    stoppedByUser?: boolean;
}

export const ChatFooter = React.memo((props: ChatFooterProps) => {
    const { theme } = useUnistyles();
    const chatWidth = useChatMaxWidth();
    const containerStyle: ViewStyle = {
        alignItems: 'center',
        paddingTop: 4,
        paddingBottom: 2,
    };
    const stoppedRowStyle: ViewStyle = {
        width: '100%',
        maxWidth: chatWidth,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 10,
        paddingHorizontal: 20,
        paddingTop: 10,
        paddingBottom: 8,
    };
    const stoppedRuleStyle: ViewStyle = {
        flex: 1,
        maxWidth: 72,
        height: 1,
        backgroundColor: theme.colors.divider,
        opacity: 0.75,
    };
    const stoppedTextStyle: TextStyle = {
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.agentEventText,
        textAlign: 'center',
        ...Typography.default(),
    };
    const warningContainerStyle: ViewStyle = {
        flexDirection: 'row',
        alignItems: 'center',
        maxWidth: '100%',
        paddingHorizontal: 12,
        paddingVertical: 4,
        backgroundColor: theme.colors.box.warning.background,
        borderRadius: 8,
        marginHorizontal: 16,
        marginTop: 4,
    };
    const warningTextStyle: TextStyle = {
        fontSize: 12,
        color: theme.colors.box.warning.text,
        marginLeft: 6,
        flexShrink: 1,
        minWidth: 0,
        ...Typography.default()
    };
    return (
        <View style={containerStyle}>
            {props.stoppedByUser && (
                <View testID="chat-stopped-by-user-notice" style={stoppedRowStyle}>
                    <View style={stoppedRuleStyle} />
                    <Text style={stoppedTextStyle}>{t('message.stoppedByUser')}</Text>
                    <View style={stoppedRuleStyle} />
                </View>
            )}
            {props.controlledByUser && (
                <View style={warningContainerStyle}>
                    <Ionicons 
                        name="information-circle" 
                        size={16} 
                        color={theme.colors.box.warning.text}
                        style={{ flexShrink: 0 }}
                    />
                    <Text style={warningTextStyle}>
                        Permissions shown in terminal only. Reset or send a message to control from app.
                    </Text>
                </View>
            )}
        </View>
    );
});