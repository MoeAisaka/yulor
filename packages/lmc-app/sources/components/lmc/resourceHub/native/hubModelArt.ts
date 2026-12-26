/** The white models as files. Kept apart from the rules, because a bundler has to see every address. */
import type { ImageSourcePropType } from 'react-native';

export type HubModel = 'report' | 'board' | 'admin' | 'content' | 'link' | 'kit' | 'agent' | 'skill' | 'algo';
export interface HubModelArt { thumb: ImageSourcePropType; shelf: ImageSourcePropType; tile: ImageSourcePropType; dark: ImageSourcePropType; /** Eleven angles, one under the other. */ turn: ImageSourcePropType }

export const HUB_MODEL_ART: Record<HubModel, HubModelArt> = {
    report: {
        thumb: require('@/assets/resource-hub-models/report-thumb.webp'),
        shelf: require('@/assets/resource-hub-models/report-shelf.webp'),
        tile: require('@/assets/resource-hub-models/report-tile.webp'),
        dark: require('@/assets/resource-hub-models/report-dark.webp'),
        turn: require('@/assets/resource-hub-models/turn/report.webp'),
    },
    board: {
        thumb: require('@/assets/resource-hub-models/board-thumb.webp'),
        shelf: require('@/assets/resource-hub-models/board-shelf.webp'),
        tile: require('@/assets/resource-hub-models/board-tile.webp'),
        dark: require('@/assets/resource-hub-models/board-dark.webp'),
        turn: require('@/assets/resource-hub-models/turn/board.webp'),
    },
    admin: {
        thumb: require('@/assets/resource-hub-models/admin-thumb.webp'),
        shelf: require('@/assets/resource-hub-models/admin-shelf.webp'),
        tile: require('@/assets/resource-hub-models/admin-tile.webp'),
        dark: require('@/assets/resource-hub-models/admin-dark.webp'),
        turn: require('@/assets/resource-hub-models/turn/admin.webp'),
    },
    content: {
        thumb: require('@/assets/resource-hub-models/content-thumb.webp'),
        shelf: require('@/assets/resource-hub-models/content-shelf.webp'),
        tile: require('@/assets/resource-hub-models/content-tile.webp'),
        dark: require('@/assets/resource-hub-models/content-dark.webp'),
        turn: require('@/assets/resource-hub-models/turn/content.webp'),
    },
    link: {
        thumb: require('@/assets/resource-hub-models/link-thumb.webp'),
        shelf: require('@/assets/resource-hub-models/link-shelf.webp'),
        tile: require('@/assets/resource-hub-models/link-tile.webp'),
        dark: require('@/assets/resource-hub-models/link-dark.webp'),
        turn: require('@/assets/resource-hub-models/turn/link.webp'),
    },
    kit: {
        thumb: require('@/assets/resource-hub-models/kit-thumb.webp'),
        shelf: require('@/assets/resource-hub-models/kit-shelf.webp'),
        tile: require('@/assets/resource-hub-models/kit-tile.webp'),
        dark: require('@/assets/resource-hub-models/kit-dark.webp'),
        turn: require('@/assets/resource-hub-models/turn/kit.webp'),
    },
    agent: {
        thumb: require('@/assets/resource-hub-models/agent-thumb.webp'),
        shelf: require('@/assets/resource-hub-models/agent-shelf.webp'),
        tile: require('@/assets/resource-hub-models/agent-tile.webp'),
        dark: require('@/assets/resource-hub-models/agent-dark.webp'),
        turn: require('@/assets/resource-hub-models/turn/agent.webp'),
    },
    skill: {
        thumb: require('@/assets/resource-hub-models/skill-thumb.webp'),
        shelf: require('@/assets/resource-hub-models/skill-shelf.webp'),
        tile: require('@/assets/resource-hub-models/skill-tile.webp'),
        dark: require('@/assets/resource-hub-models/skill-dark.webp'),
        turn: require('@/assets/resource-hub-models/turn/skill.webp'),
    },
    algo: {
        thumb: require('@/assets/resource-hub-models/algo-thumb.webp'),
        shelf: require('@/assets/resource-hub-models/algo-shelf.webp'),
        tile: require('@/assets/resource-hub-models/algo-tile.webp'),
        dark: require('@/assets/resource-hub-models/algo-dark.webp'),
        turn: require('@/assets/resource-hub-models/turn/algo.webp'),
    },
};

/** The empty stand, where nothing is on show yet. */
export const HUB_PLINTH: Pick<HubModelArt, 'thumb' | 'shelf' | 'tile'> = { thumb: require('@/assets/resource-hub-models/plinth-thumb.webp'), shelf: require('@/assets/resource-hub-models/plinth-shelf.webp'), tile: require('@/assets/resource-hub-models/plinth-tile.webp') };
/** The dark studio behind a page on the stage. */
export const HUB_STUDIO: ImageSourcePropType = require('@/assets/resource-hub-models/empty-dark.webp');
