import * as React from 'react';
import { Button, ContextMenu, Host } from '@expo/ui/swift-ui';
import { useSessionQuickActions } from '@/hooks/useSessionQuickActions';
import { Session } from '@/sync/storageTypes';
import { t } from '@/text';

interface SessionActionsNativeMenuProps {
    children: React.ReactNode;
    onAfterArchive?: () => void;
    onAfterDelete?: () => void;
    session: Session;
}

const iosSymbol = (name: string) =>
    name as unknown as React.ComponentProps<typeof Button>['systemImage'];

export function SessionActionsNativeMenu({
    children,
    onAfterArchive,
    onAfterDelete,
    session,
}: SessionActionsNativeMenuProps) {
    const {
        archiveSession,
        canArchive,
        canCopySessionMetadata,
        canDelete,
        canMigrateMachine,
        canShowResume,
        copySessionMetadata,
        deleteSession,
        isStarred,
        migrateMachine,
        openDetails,
        resumeSession,
        starLabel,
        toggleStarSession,
    } = useSessionQuickActions(session, {
        onAfterArchive,
        onAfterDelete,
    });

    return (
        <Host matchContents>
            <ContextMenu>
                <ContextMenu.Items>
                    <Button onPress={toggleStarSession} systemImage={iosSymbol(isStarred ? 'star.fill' : 'star')} label={starLabel} />
                    <Button onPress={openDetails} systemImage={iosSymbol('info.circle')} label="Details" />
                    {canArchive && (
                        <Button onPress={archiveSession} systemImage={iosSymbol('archivebox')} label="Archive" />
                    )}
                    {canDelete && (
                        <Button onPress={deleteSession} role="destructive" systemImage={iosSymbol('trash')} label={t('sessionInfo.deleteSession')} />
                    )}
                    {canShowResume && (
                        <Button onPress={resumeSession} systemImage={iosSymbol('play.circle')} label="Resume" />
                    )}
                    {canMigrateMachine && (
                        <Button onPress={migrateMachine} systemImage={iosSymbol('arrow.left.arrow.right')} label={t('sessionInfo.migrateMachine')} />
                    )}
                    {canCopySessionMetadata && (
                        <Button onPress={copySessionMetadata} systemImage={iosSymbol('ladybug')} label={t('sessionInfo.copyMetadata')} />
                    )}
                </ContextMenu.Items>
                <ContextMenu.Trigger>{children}</ContextMenu.Trigger>
            </ContextMenu>
        </Host>
    );
}
