import * as React from 'react';
import { ActivityIndicator, Image, View } from 'react-native';
import { Text } from '@/components/StyledText';
import type { BriefingIssue } from '@/sync/apiBriefings';
import { formatIssueNumber } from '@/utils/lmc/briefingsViewModel';
import { isWeb, print, serif, useBriefingImage, useLoungePalette, webData, webStyle } from './loungeTheme';

/** A 3:4 magazine cover. The page picture is far taller, so it is cut from the top, where the masthead is. */
export const IssueCover = React.memo(function IssueCover({ issue, width, raised = false }: { issue: BriefingIssue; width: number; raised?: boolean }) {
    const c = useLoungePalette();
    const image = useBriefingImage(issue.coverImageUrl ?? issue.fullImageUrl);
    const height = Math.round((width * 4) / 3);
    const tall = image.state === 'ready' && image.height / image.width >= 4 / 3;
    const shadow = c.dark
        ? '0 1px 2px rgba(0,0,0,.5), 0 18px 40px rgba(0,0,0,.5)'
        : raised ? '0 1px 2px rgba(24,24,27,.12), 0 12px 24px rgba(24,24,27,.12), 0 32px 60px rgba(24,24,27,.16)' : '0 1px 2px rgba(24,24,27,.12), 0 8px 16px rgba(24,24,27,.12)';
    // Drawn once and faded in under a lifted cover, so no shadow is ever repainted.
    const lifted = c.dark ? '0 10px 20px rgba(0,0,0,.4), 0 44px 80px rgba(0,0,0,.6)' : '0 10px 20px rgba(24,24,27,.10), 0 44px 80px rgba(24,24,27,.24)';
    // The edges of the pages beneath the cover.
    const pages = c.dark ? '2px 1px 0 -1px #575757, 4px 2px 0 -2px #666666' : '2px 1px 0 -1px #FFFFFF, 3px 1px 0 -1px #BBBBBB, 5px 2px 0 -2px #FFFFFF, 6px 2px 0 -2px #BBBBBB';
    return (
        <View testID={`issue-cover-${issue.id}`} style={[{ width, height, borderRadius: 3, backgroundColor: print.paper }, webStyle({ boxShadow: `${pages}, ${shadow}` })]}>
            {isWeb ? <View pointerEvents="none" {...webData({ lmcLoungeGlow: 'true' })} style={[{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 3 }, webStyle({ boxShadow: lifted })]} /> : null}
            <View {...webData({ lmcLoungeSheen: 'true' })} style={{ flex: 1, borderRadius: 3, overflow: 'hidden' }}>
                {image.src
                    ? <Image source={{ uri: image.src }} resizeMode={tall ? 'stretch' : 'cover'} accessibilityLabel={`${formatIssueNumber(issue.issueNumber)} ${issue.title}`} style={tall ? { width, height: Math.round((width * image.height) / image.width) } : { width, height }} />
                    : image.state === 'loading'
                        ? <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator size="small" color={print.mute} /></View>
                        : <TypeCover issue={issue} width={width} />}
                <View pointerEvents="none" style={[{ position: 'absolute', left: 0, top: 0, bottom: 0, width: Math.max(10, Math.round(width * 0.06)) },
                    webStyle({ backgroundImage: 'linear-gradient(90deg, rgba(24,24,27,.20), rgba(24,24,27,.03) 45%, rgba(24,24,27,.12) 60%, rgba(24,24,27,0))' })]} />
            </View>
        </View>
    );
});

/** Set in type, for an issue published without a picture. */
function TypeCover({ issue, width }: { issue: BriefingIssue; width: number }) {
    const pad = Math.round(width * 0.09);
    const titleSize = Math.max(18, Math.min(40, Math.round(width * 0.125)));
    return (
        <View style={{ flex: 1, padding: pad, paddingLeft: pad + 6, justifyContent: 'space-between', backgroundColor: print.paper }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: print.line }}>
                <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: print.ink, ...serif }}>{formatIssueNumber(issue.issueNumber)}</Text>
                {issue.editionTag && width > 200 ? <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 11, lineHeight: 18, color: print.mute }}>{issue.editionTag}</Text> : null}
            </View>
            <View style={{ gap: 8 }}>
                <Text numberOfLines={4} style={{ fontSize: titleSize, lineHeight: Math.round(titleSize * 1.3), color: print.ink, ...serif }}>{issue.title}</Text>
                {issue.subtitle && width > 200 ? <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 18, color: print.mute }}>{issue.subtitle}</Text> : null}
            </View>
            <View style={{ gap: 10 }}>
                <View style={{ height: Math.round(width * 0.09), backgroundColor: print.ink }} />
                <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: print.mute }}>{issue.periodLabel}</Text>
            </View>
        </View>
    );
}
