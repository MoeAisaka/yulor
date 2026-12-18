import { GitHubProfile as GitHubProfileType, GitHubOrg as GitHubOrgType } from "../app/api/types";
import { ImageRef as ImageRefType } from "./files";
import type { SessionMessageContent as WireSessionMessageContent } from "lmc-wire";
declare global {
    namespace PrismaJson {
        // Session message content types
        type SessionMessageContent = WireSessionMessageContent;

        // Usage report data structure
        type UsageReportData = {
            detail?: import('lmc-wire').UsageRecord;
            quota?: import('lmc-wire').QuotaObservation;
            tokens: {
                total: number;
                [key: string]: number;
            };
            cost: {
                total: number;
                [key: string]: number;
            };
            /**
             * Channel the turn that produced this usage came through, decided by the server when the
             * report is first stored and never changed afterwards. Absent on reports stored before it existed.
             */
            channel?: import('lmc-wire').UsageChannel;
            /**
             * Who caused this usage when it ran in a shared robot session hosted by another account
             * (unified DingTalk group sessions). Absent everywhere else.
             */
            attribution?: {
                /** Absent for an employee without a bound account. */
                speakerAccountId?: string;
                speakerStaffId: string;
                speakerName?: string;
                department: {
                    primaryDeptId: string;
                    topDeptId: string;
                    topDeptName: string;
                    leafDeptId: string;
                    leafDeptName: string;
                    deptPath: string;
                    ancestorIds: string[];
                    overridden?: boolean;
                } | null;
            };
        };

        // Update content types
        type UpdateBody = {
            t: 'new-message';
            sid: string;
            message: {
                id: string;
                seq: number;
                content: SessionMessageContent;
                localId: string | null;
                createdAt: number;
                updatedAt: number;
            }
        } | {
            t: 'new-session';
            id: string;
            seq: number;
            metadata: string;
            metadataVersion: number;
            agentState: string | null;
            agentStateVersion: number;
            dataEncryptionKey: string | null;
            projectId: string | null;
            active: boolean;
            activeAt: number;
            createdAt: number;
            updatedAt: number;
        } | {
            t: 'update-session'
            id: string;
            metadata?: {
                value: string | null;
                version: number;
            } | null | undefined
            agentState?: {
                value: string | null;
                version: number;
            } | null | undefined
            projectId?: string | null;
        } | {
            t: 'update-account';
            id: string;
            settings?: {
                value: string | null;
                version: number;
            } | null | undefined;
            github?: GitHubProfileType | null | undefined;
        } | {
            t: 'new-machine';
            machineId: string;
            seq: number;
            metadata: string;
            metadataVersion: number;
            daemonState: string | null;
            daemonStateVersion: number;
            dataEncryptionKey: string | null;
            active: boolean;
            activeAt: number;
            createdAt: number;
            updatedAt: number;
        } | {
            t: 'new-project';
            projectId: string;
        } | {
            t: 'update-project';
            projectId: string;
        } | {
            t: 'delete-project';
            projectId: string;
        } | {
            t: 'update-machine';
            machineId: string;
            metadata?: {
                value: string;
                version: number;
            };
            daemonState?: {
                value: string;
                version: number;
            };
            activeAt?: number;
        };

        type GitHubProfile = GitHubProfileType;
        type GitHubOrg = GitHubOrgType;
        type ImageRef = ImageRefType;
    }
}

// The file MUST be a module! 
export { };
