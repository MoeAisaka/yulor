/**
 * Pure catalog definitions for Yulor community honors, points shop, and feature flags:
 * - 12 permanent leaderboard achievements across usage, knowledge, ecosystem & prestige
 * - 2 built-in commemorative special medals (Alpha Pioneer, Beta Pioneer) + extensible admin custom/anniversary medals
 * - Unified public avatar frame catalog (auto, off, 12 free public holiday frames, 10 unlockable honor frames, 6 shop frames)
 * - Short profile titles (tier, achievement, special medal, and 6 shop-exclusive titles)
 * - Profile card banners (4 shop-exclusive visual backdrops)
 * - Admin-toggleable community feature flags for self-hosted open-source deployments
 *
 * Pure module: zero I/O, safe for unit tests and shared contract checks.
 */

export const SEASONAL_FRAME_SKINS = [
    'newyear',
    'spring',
    'lantern',
    'valentine',
    'labor',
    'children',
    'dragonboat',
    'qixi',
    'midautumn',
    'national',
    'halloween',
    'christmas',
] as const;
export type SeasonalFrameSkin = (typeof SEASONAL_FRAME_SKINS)[number];

export const HONOR_FRAME_IDS = [
    'honor:builder_steel',
    'honor:architect_prism',
    'honor:evangelist_aurora',
    'honor:champion_laurel',
    'honor:crystal_halo',
    'honor:cocreator_nebula',
    'honor:alpha_spark',
    'honor:beta_voyager',
    'honor:anniversary_crown',
    'honor:special_emblem',
] as const;
export type HonorFrameId = (typeof HONOR_FRAME_IDS)[number];

export const SHOP_FRAME_IDS = [
    'shop:frame_neko_ears',
    'shop:frame_capy_chill',
    'shop:frame_pixel_arcade',
    'shop:frame_mecha_visor',
    'shop:frame_cyber_neon',
    'shop:frame_sakura_drift',
    'shop:frame_jade_orbit',
    'shop:frame_solar_flare',
    'shop:frame_obsidian_pulse',
    'shop:frame_galaxy_halo',
] as const;
export type ShopFrameId = (typeof SHOP_FRAME_IDS)[number];

export const SHOP_BANNER_IDS = [
    'banner:shop_pixel_sunset',
    'banner:shop_zen_garden',
    'banner:shop_aurora',
    'banner:shop_cyber_grid',
    'banner:shop_ink_mountain',
    'banner:shop_golden_dusk',
] as const;
export type ShopBannerId = (typeof SHOP_BANNER_IDS)[number];

export const SHOP_BUBBLE_IDS = [
    'bubble:shop_aurora_glass',
    'bubble:shop_sakura_ink',
    'bubble:shop_cyber_grid',
    'bubble:shop_matcha_cream',
    'bubble:shop_sunset_retro',
    'bubble:shop_obsidian_gold',
] as const;
export type ShopBubbleId = (typeof SHOP_BUBBLE_IDS)[number];

export const BUBBLE_ACCENT_TINTS = ['auto', 'blue', 'green', 'purple', 'rose', 'amber', 'slate'] as const;
export type BubbleAccentTint = (typeof BUBBLE_ACCENT_TINTS)[number];

export const CUSTOM_MEMBER_TITLE_ID = 'title:member_custom' as const;
export const CUSTOM_MEMBER_BANNER_ID = 'banner:member_custom' as const;
export const CUSTOM_MEMBER_BUBBLE_ID = 'bubble:member_custom' as const;
export const CUSTOM_MEMBER_TITLE_COST = 1000;
export const CUSTOM_MEMBER_BANNER_COST = 1000;
export const CUSTOM_MEMBER_BUBBLE_COST = 1000;
export const CUSTOM_MEMBER_TITLE_MIN_LEN = 2;
export const CUSTOM_MEMBER_TITLE_MAX_LEN = 6;
/** Preserves already-redeemed legacy custom titles (up to 16 chars) when reading persisted state. */
export const LEGACY_CUSTOM_MEMBER_TITLE_MAX_LEN = 16;

export type CustomFrameId = HonorFrameId | ShopFrameId | `shop:custom_frame_${string}`;
export type PublicBannerId = ShopBannerId | `banner:custom_${string}` | typeof CUSTOM_MEMBER_BANNER_ID;
export type PublicBubbleId = ShopBubbleId | `bubble:custom_${string}` | typeof CUSTOM_MEMBER_BUBBLE_ID;

export const SHOP_RARITY_TAGS = ['common', 'featured', 'limited', 'collab'] as const;
export type ShopRarityTag = (typeof SHOP_RARITY_TAGS)[number];

export const SPECIAL_MEDAL_CATEGORIES = ['commemorative', 'anniversary', 'special'] as const;
export type SpecialMedalCategory = (typeof SPECIAL_MEDAL_CATEGORIES)[number];

export const SPECIAL_MEDAL_STYLES = [
    'obsidian_gold',
    'azure_gold',
    'crimson_gold',
    'emerald_jade',
    'amethyst_prism',
    'champagne_gold',
] as const;
export type SpecialMedalStyle = (typeof SPECIAL_MEDAL_STYLES)[number];

export const SPECIAL_MEDAL_ICONS = [
    'sparkles',
    'ribbon',
    'trophy',
    'diamond',
    'flame',
    'star',
    'medal',
    'shield-checkmark',
    'rocket',
    'compass',
    'bulb',
    'heart',
    'prism',
    'planet',
    'leaf',
    'gift',
] as const;
export type SpecialMedalIcon = (typeof SPECIAL_MEDAL_ICONS)[number];

export const ACHIEVEMENT_CATEGORIES = ['usage', 'knowledge', 'ecosystem', 'prestige'] as const;
export type AchievementCategory = (typeof ACHIEVEMENT_CATEGORIES)[number];

export const ACHIEVEMENT_METALS = ['bronze', 'silver', 'gold'] as const;
export type AchievementMetal = (typeof ACHIEVEMENT_METALS)[number];

export interface CommunityFeaturesConfig {
    leaderboardEnabled: boolean;
    excludeAdminsFromLeaderboard: boolean;
    honorsEnabled: boolean;
    pointsShopEnabled: boolean;
    holidayFramesEnabled: boolean;
    feedbackBoardEnabled: boolean;
    communityPlazaEnabled: boolean;
    marketplaceCommentsEnabled: boolean;
}

export const DEFAULT_COMMUNITY_FEATURES_CONFIG: Readonly<CommunityFeaturesConfig> = {
    leaderboardEnabled: true,
    excludeAdminsFromLeaderboard: true,
    honorsEnabled: true,
    pointsShopEnabled: true,
    holidayFramesEnabled: true,
    feedbackBoardEnabled: true,
    communityPlazaEnabled: true,
    marketplaceCommentsEnabled: true,
};

export const PERMANENT_ACHIEVEMENT_KEYS = [
    'fullAttendance',
    'streakFlame',
    'triChannel',
    'highPurity',
    'hundredCrystals',
    'sharedCrystal',
    'sharePioneer',
    'firstPromoted',
    'breakout',
    'feedbackAdopted',
    'feedbackShipped3',
    'weeklyChampion',
] as const;
export type PermanentAchievementKey = (typeof PERMANENT_ACHIEVEMENT_KEYS)[number];
export type PermanentAchievementBadgeId = `ach:${PermanentAchievementKey}`;

export interface PermanentAchievementDef {
    id: PermanentAchievementBadgeId;
    key: PermanentAchievementKey;
    category: AchievementCategory;
    metal: AchievementMetal;
    icon: SpecialMedalIcon;
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    titleId?: string;
    titleZh?: string;
    titleEn?: string;
}

export const PERMANENT_ACHIEVEMENTS: ReadonlyArray<PermanentAchievementDef> = [
    {
        id: 'ach:fullAttendance',
        key: 'fullAttendance',
        category: 'usage',
        metal: 'silver',
        icon: 'star',
        nameZh: '打工圣体',
        nameEn: 'Always Online',
        descriptionZh: '在任意自然周连续 7 天或单月满 30 天保持活跃，碳基旗舰永不掉线',
        descriptionEn: 'Active all 7 days in a week or 30 days in a month, zero downtime',
    },
    {
        id: 'ach:streakFlame',
        key: 'streakFlame',
        category: 'usage',
        metal: 'silver',
        icon: 'flame',
        nameZh: '14天不烧心',
        nameEn: '14-Day Heartburn-Free',
        descriptionZh: '连续活跃 14 天稳定输出不降智不烧心，主打一个情绪价值拉满',
        descriptionEn: '14 consecutive active days with zero drift and zero heartburn',
    },
    {
        id: 'ach:triChannel',
        key: 'triChannel',
        category: 'usage',
        metal: 'bronze',
        icon: 'compass',
        nameZh: '多模态战神',
        nameEn: 'Multimodal Speedrunner',
        descriptionZh: '在至少 3 个使用通道丝滑切换推进工作，比原生多模态还能切',
        descriptionEn: 'Work seamlessly across at least 3 channels from desk to phone',
        titleId: 'title:ach_triChannel',
        titleZh: '多模态战神',
        titleEn: 'Multimodal Speedrunner',
    },
    {
        id: 'ach:highPurity',
        key: 'highPurity',
        category: 'knowledge',
        metal: 'gold',
        icon: 'sparkles',
        nameZh: '零幻觉炼丹师',
        nameEn: 'Zero-Hallucination Alchemist',
        descriptionZh: '业务记忆满 10 条且结晶纯度达 90% 以上，从不一本正经胡说八道',
        descriptionEn: 'At least 10 business memories at 90%+ purity, all signal zero hallucination',
        titleId: 'title:ach_highPurity',
        titleZh: '零幻觉大师',
        titleEn: 'Zero-Hallucination Pro',
    },
    {
        id: 'ach:hundredCrystals',
        key: 'hundredCrystals',
        category: 'knowledge',
        metal: 'gold',
        icon: 'diamond',
        nameZh: '外挂超大上下文',
        nameEn: '10M Context Brain',
        descriptionZh: '累计沉淀 100 条以上有效业务记忆，自带永不遗忘的超长上下文窗口',
        descriptionEn: 'Accumulate 100 or more business knowledge crystals like an infinite context window',
    },
    {
        id: 'ach:sharedCrystal',
        key: 'sharedCrystal',
        category: 'knowledge',
        metal: 'gold',
        icon: 'prism',
        nameZh: '全队公共权重',
        nameEn: 'Shared Base Weight',
        descriptionZh: '至少 1 条知识沉淀入选全员共享空间，直接写进团队预训练知识库',
        descriptionEn: 'Have at least 1 crystal distilled into the team-wide shared knowledge space',
    },
    {
        id: 'ach:sharePioneer',
        key: 'sharePioneer',
        category: 'ecosystem',
        metal: 'bronze',
        icon: 'bulb',
        nameZh: '开源精神股东',
        nameEn: 'Open-Weights Spirit',
        descriptionZh: '向团队能力市场发布至少 3 项共享能力，比闭源大厂还慷慨',
        descriptionEn: 'Publish at least 3 shared capabilities to the team marketplace',
    },
    {
        id: 'ach:firstPromoted',
        key: 'firstPromoted',
        category: 'ecosystem',
        metal: 'silver',
        icon: 'ribbon',
        nameZh: '官方基准 SOTA',
        nameEn: 'Team Benchmark SOTA',
        descriptionZh: '共享的能力入选团队官方推荐精选，各项指标直接刷榜第一',
        descriptionEn: 'Have a shared capability promoted to the team featured spotlight',
    },
    {
        id: 'ach:breakout',
        key: 'breakout',
        category: 'ecosystem',
        metal: 'gold',
        icon: 'planet',
        nameZh: '爆款制造机',
        nameEn: 'Viral Hitmaker',
        descriptionZh: '共享能力累计获得 5 位以上同事订阅使用，口碑自来水比跑分还管用',
        descriptionEn: 'Reach 5 or more unique teammate subscribers on shared capabilities',
        titleId: 'title:ach_breakout',
        titleZh: '爆款制造机',
        titleEn: 'Viral Hitmaker',
    },
    {
        id: 'ach:feedbackAdopted',
        key: 'feedbackAdopted',
        category: 'ecosystem',
        metal: 'silver',
        icon: 'heart',
        nameZh: '防拒答调教师',
        nameEn: 'Refusal Buster',
        descriptionZh: '至少 1 条产品反馈被采纳排期或修复上线，专治各种“抱歉我不能”',
        descriptionEn: 'Have at least 1 product feedback item confirmed, planned, or shipped',
        titleId: 'title:ach_feedbackAdopted',
        titleZh: '需求预言家',
        titleEn: 'Feature Prophet',
    },
    {
        id: 'ach:feedbackShipped3',
        key: 'feedbackShipped3',
        category: 'ecosystem',
        metal: 'gold',
        icon: 'shield-checkmark',
        nameZh: '不跳票推手',
        nameEn: 'Zero-Delay Ghostwriter',
        descriptionZh: '累计 3 条以上产品反馈修复上线，比大厂发布会跳票稳多了',
        descriptionEn: 'Have 3 or more product feedback items shipped, faster than any roadmap teaser',
        titleId: 'title:ach_feedbackShipped3',
        titleZh: '不跳票推手',
        titleEn: 'Zero-Delay Shipper',
    },
    {
        id: 'ach:weeklyChampion',
        key: 'weeklyChampion',
        category: 'prestige',
        metal: 'gold',
        icon: 'trophy',
        nameZh: '本周夯爆了',
        nameEn: 'S-Tier Weekly #1',
        descriptionZh: '在已结算的周度贡献天梯榜强势登顶第一，本周全队唯一真·旗舰',
        descriptionEn: 'Finish #1 overall on a closed weekly leaderboard, undisputed S-tier flagship',
        titleId: 'title:ach_weeklyChampion',
        titleZh: '本周夯爆了',
        titleEn: 'Peak S-Tier',
    },
];

export interface SpecialMedalDef {
    id: `special:${string}`;
    slug: string;
    builtIn: boolean;
    category: SpecialMedalCategory;
    icon: SpecialMedalIcon;
    style: SpecialMedalStyle;
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    grantsFrameId: HonorFrameId | null;
    titleZh: string | null;
    titleEn: string | null;
    createdAt: number;
    createdBy: string | null;
}

export const BUILTIN_SPECIAL_MEDALS: ReadonlyArray<SpecialMedalDef> = [
    {
        id: 'special:alpha_pioneer',
        slug: 'alpha_pioneer',
        builtIn: true,
        category: 'commemorative',
        icon: 'flame',
        style: 'obsidian_gold',
        nameZh: '内测初代老炮',
        nameEn: 'Day-Zero Alpha OG',
        descriptionZh: '早期内测就敢上车踩坑的初代元老，帮 Yulor 从毛坯打磨到成形',
        descriptionEn: 'Founding testers who braved closed alpha bugs and shaped Yulor from day zero',
        grantsFrameId: 'honor:alpha_spark',
        titleZh: '内测初代老炮',
        titleEn: 'Day-Zero OG',
        createdAt: 0,
        createdBy: null,
    },
    {
        id: 'special:beta_pioneer',
        slug: 'beta_pioneer',
        builtIn: true,
        category: 'commemorative',
        icon: 'rocket',
        style: 'azure_gold',
        nameZh: '公测头号玩家',
        nameEn: 'Beta Player One',
        descriptionZh: '公测期高频共创、狂提建议带节奏的先锋体验官',
        descriptionEn: 'Early beta pioneers who drove adoption, ideas, and community energy',
        grantsFrameId: 'honor:beta_voyager',
        titleZh: '公测头号玩家',
        titleEn: 'Beta Player One',
        createdAt: 0,
        createdBy: null,
    },
];

export interface HonorFrameDef {
    id: HonorFrameId;
    nameZh: string;
    nameEn: string;
    unlockHintZh: string;
    unlockHintEn: string;
    group: 'tier' | 'achievement' | 'commemorative';
}

export const HONOR_FRAMES: ReadonlyArray<HonorFrameDef> = [
    {
        id: 'honor:builder_steel',
        nameZh: '搬砖精钢环',
        nameEn: 'Code-Forged Ring',
        unlockHintZh: '天梯段位达到构建者 Lv.3 解锁',
        unlockHintEn: 'Reach Builder tier (Lv.3) on the leaderboard',
        group: 'tier',
    },
    {
        id: 'honor:architect_prism',
        nameZh: '架构师棱镜',
        nameEn: 'Architect Prism',
        unlockHintZh: '天梯段位达到架构师 Lv.4 解锁',
        unlockHintEn: 'Reach Architect tier (Lv.4) on the leaderboard',
        group: 'tier',
    },
    {
        id: 'honor:evangelist_aurora',
        nameZh: '布道宗师极光冠',
        nameEn: 'Grandmaster Aurora',
        unlockHintZh: '天梯段位达到布道师 Lv.5 解锁',
        unlockHintEn: 'Reach Evangelist tier (Lv.5) on the leaderboard',
        group: 'tier',
    },
    {
        id: 'honor:champion_laurel',
        nameZh: '夯爆了鎏金冠',
        nameEn: 'Peak S-Tier Laurel',
        unlockHintZh: '解锁「本周夯爆了」成就获得',
        unlockHintEn: 'Unlock the S-Tier Weekly #1 achievement',
        group: 'achievement',
    },
    {
        id: 'honor:crystal_halo',
        nameZh: '零幻觉结晶光环',
        nameEn: 'Zero-Hallucination Halo',
        unlockHintZh: '解锁「零幻觉炼丹师」「外挂超大上下文」或「全队公共权重」任一知识成就',
        unlockHintEn: 'Unlock Zero-Hallucination Alchemist, 10M Context Brain, or Shared Base Weight',
        group: 'achievement',
    },
    {
        id: 'honor:cocreator_nebula',
        nameZh: 'SOTA 共创星云',
        nameEn: 'SOTA Co-Creator Nebula',
        unlockHintZh: '解锁「官方基准 SOTA」「爆款制造机」或「不跳票推手」任一生态成就',
        unlockHintEn: 'Unlock Team Benchmark SOTA, Viral Hitmaker, or Zero-Delay Ghostwriter',
        group: 'achievement',
    },
    {
        id: 'honor:alpha_spark',
        nameZh: '初代星火内测框',
        nameEn: 'Day-Zero Spark Frame',
        unlockHintZh: '获颁「内测初代老炮」绝版勋章解锁',
        unlockHintEn: 'Awarded with the limited Day-Zero Alpha OG medal',
        group: 'commemorative',
    },
    {
        id: 'honor:beta_voyager',
        nameZh: '头号公测启航框',
        nameEn: 'Beta Player Frame',
        unlockHintZh: '获颁「公测头号玩家」绝版勋章解锁',
        unlockHintEn: 'Awarded with the limited Beta Player One medal',
        group: 'commemorative',
    },
    {
        id: 'honor:anniversary_crown',
        nameZh: '周年庆典金冠',
        nameEn: 'Anniversary Crown',
        unlockHintZh: '获颁带有该头像框的周年纪念勋章解锁',
        unlockHintEn: 'Awarded with an anniversary commemorative medal',
        group: 'commemorative',
    },
    {
        id: 'honor:special_emblem',
        nameZh: '天选荣耀特授环',
        nameEn: 'Chosen Honor Crest',
        unlockHintZh: '获颁带有该头像框的特别成就勋章解锁',
        unlockHintEn: 'Awarded with a special achievement medal',
        group: 'commemorative',
    },
];

export type PointsShopItemKind = 'frame' | 'title' | 'banner' | 'bubble';

export interface PointsShopItemDef {
    id: string;
    kind: PointsShopItemKind;
    cost: number;
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    /** Target cosmetic ID unlocked when redeemed (`shop:frame_*`, `shop:custom_frame_*`, `title:shop_*`, `banner:*`, or `bubble:*`). */
    cosmeticId: string;
    /** Optional short title labels when `kind === 'title'`. */
    titleZh?: string;
    titleEn?: string;
    /** True for admin-created custom shop items stored in `lmc-member-honors.json`. */
    custom?: boolean;
    /** Optional display tag shown on shop cards (e.g. "联名限定", "萌宠系列"). */
    badgeTextZh?: string | null;
    badgeTextEn?: string | null;
    /** Optional visual rarity tier for shop card emphasis. */
    rarityTag?: ShopRarityTag;
    /** Authenticated asset URL (`/v1/lmc/honors/assets/<file>`) for custom uploaded frames, banners, and bubble backgrounds. */
    assetUrl?: string | null;
    /** Optional authenticated corner sticker URL (`/v1/lmc/honors/assets/<file>`) for custom uploaded chat bubbles. */
    stickerAssetUrl?: string | null;
    /** Accent tint palette for custom chat bubbles (`auto` follows viewer accent). */
    bubbleTint?: BubbleAccentTint;
    /** Readability scrim strength (`0.45..0.92`) layered over uploaded bubble backgrounds. */
    bubbleScrim?: number;
    /** Frame overlay diameter multiplier relative to the inner avatar (default 1.32, range 1.0..1.75). */
    frameScale?: number;
    /** Vertical offset ratio relative to the inner avatar (default 0, range -0.25..0.25; negative shifts up for tall ears/hats). */
    frameOffsetY?: number;
    /** True when hidden from the purchase shelf by admin (existing owners retain ownership). */
    hidden?: boolean;
    /** Higher values appear earlier in shop listings. */
    sortOrder?: number;
    createdAt?: number;
    createdBy?: string | null;
}

export const POINTS_SHOP_ITEMS: ReadonlyArray<PointsShopItemDef> = [
    // 4 expressive original collectible avatar frames (upgraded signature lineup)
    {
        id: 'shop_item:frame_neko_ears',
        kind: 'frame',
        cost: 260,
        nameZh: '赛博猫耳耳机',
        nameEn: 'Cyber Neko Headset',
        descriptionZh: '发光猫耳配星光铃铛，写需求也要可可爱爱',
        descriptionEn: 'Luminous cat-ear headset with twin star charms and bell accent',
        cosmeticId: 'shop:frame_neko_ears',
        rarityTag: 'featured',
        badgeTextZh: '人气爆款',
        badgeTextEn: 'Popular',
    },
    {
        id: 'shop_item:frame_capy_chill',
        kind: 'frame',
        cost: 240,
        nameZh: '佛系卡皮巴拉',
        nameEn: 'Zen Capybara Citrus',
        descriptionZh: '头顶小橘子泡温泉，天塌下来先松弛三秒，情绪稳定天花板',
        descriptionEn: 'Unbothered capybara crowned with a tangerine, peak chill energy',
        cosmeticId: 'shop:frame_capy_chill',
        rarityTag: 'featured',
        badgeTextZh: '情绪稳定',
        badgeTextEn: 'Chill',
    },
    {
        id: 'shop_item:frame_pixel_arcade',
        kind: 'frame',
        cost: 300,
        nameZh: '复古像素掌机',
        nameEn: 'Retro Pixel Arcade',
        descriptionZh: '阶梯像素光框配十字键星芒，8-bit 老玩家的 DNA 动了',
        descriptionEn: 'Stepped pixel-art bezel with miniature D-pad, buttons and 8-bit stars',
        cosmeticId: 'shop:frame_pixel_arcade',
        rarityTag: 'featured',
        badgeTextZh: '像素潮玩',
        badgeTextEn: 'Retro',
    },
    {
        id: 'shop_item:frame_mecha_visor',
        kind: 'frame',
        cost: 420,
        nameZh: '星舰机甲护目',
        nameEn: 'Mecha HUD Visor',
        descriptionZh: '双翼机甲装甲配悬浮瞄准光环，科技战力直接拉满',
        descriptionEn: 'Winged mecha cheek fins paired with a crisp holographic HUD arc',
        cosmeticId: 'shop:frame_mecha_visor',
        rarityTag: 'limited',
        badgeTextZh: '硬核机甲',
        badgeTextEn: 'Mecha',
    },
    // 6 classic shop-exclusive avatar frames (visually upgraded)
    {
        id: 'shop_item:frame_cyber_neon',
        kind: 'frame',
        cost: 180,
        nameZh: '霓虹赛博环',
        nameEn: 'Cyber Neon',
        descriptionZh: '冷青与洋红双轨光棱，极具赛博科技感',
        descriptionEn: 'Dual cyan and magenta neon bevels for a cybernetic silhouette',
        cosmeticId: 'shop:frame_cyber_neon',
    },
    {
        id: 'shop_item:frame_sakura_drift',
        kind: 'frame',
        cost: 220,
        nameZh: '樱吹雪流环',
        nameEn: 'Sakura Drift',
        descriptionZh: '柔粉花瓣与温润象牙细环，四季皆宜',
        descriptionEn: 'Soft drifting sakura petals framing a warm ivory ring',
        cosmeticId: 'shop:frame_sakura_drift',
    },
    {
        id: 'shop_item:frame_jade_orbit',
        kind: 'frame',
        cost: 280,
        nameZh: '翠玉星轨环',
        nameEn: 'Jade Orbit',
        descriptionZh: '青翠玉纹交织双星轨道，温润清透',
        descriptionEn: 'Translucent emerald jade arcs with twin orbiting stars',
        cosmeticId: 'shop:frame_jade_orbit',
    },
    {
        id: 'shop_item:frame_solar_flare',
        kind: 'frame',
        cost: 360,
        nameZh: '日冕炽焰环',
        nameEn: 'Solar Flare',
        descriptionZh: '琥珀金焰与日冕光芒，气场全开',
        descriptionEn: 'Radiant amber gold corona with crisp sunburst rays',
        cosmeticId: 'shop:frame_solar_flare',
    },
    {
        id: 'shop_item:frame_obsidian_pulse',
        kind: 'frame',
        cost: 480,
        nameZh: '黑曜脉冲环',
        nameEn: 'Obsidian Pulse',
        descriptionZh: '深曜岩边饰搭配流银能量刻线',
        descriptionEn: 'Deep obsidian bevel accented with precision silver energy ticks',
        cosmeticId: 'shop:frame_obsidian_pulse',
    },
    {
        id: 'shop_item:frame_galaxy_halo',
        kind: 'frame',
        cost: 680,
        nameZh: '星河幻彩环',
        nameEn: 'Galaxy Halo',
        descriptionZh: '深空星云渐变与碎钻星尘环绕',
        descriptionEn: 'Deep-space nebula spectrum dusted with pinpoint starlight',
        cosmeticId: 'shop:frame_galaxy_halo',
    },
    // 10 shop-exclusive playful internet & AI-culture meme profile titles
    {
        id: 'shop_item:title_coffee_coder',
        kind: 'title',
        cost: 80,
        nameZh: 'Token 消耗大户',
        nameEn: 'Token Burner',
        descriptionZh: '额度刷刷掉、产出稳稳飙，重度 AI 冲浪选手日常',
        descriptionEn: 'Burning through context tokens and turning them straight into output',
        cosmeticId: 'title:shop_coffee_coder',
        titleZh: 'Token 消耗大户',
        titleEn: 'Token Burner',
    },
    {
        id: 'shop_item:title_night_owl',
        kind: 'title',
        cost: 100,
        nameZh: '凌晨不降智',
        nameEn: '3AM Zero-Throttle',
        descriptionZh: '夜深人静算力独享，凌晨两点的代码自带高光',
        descriptionEn: 'Peak clarity strikes right after midnight when the queue clears',
        cosmeticId: 'title:shop_night_owl',
        titleZh: '凌晨不降智',
        titleEn: '3AM Zero-Throttle',
    },
    {
        id: 'shop_item:title_meme_apologies',
        kind: 'title',
        cost: 120,
        nameZh: '抱歉我不能',
        nameEn: 'As an AI Model',
        descriptionZh: '致敬最经典的安全拒答起手式，主打一个礼貌拒绝加班',
        descriptionEn: 'A loving nod to the most polite refusal opener in AI history',
        cosmeticId: 'title:shop_meme_apologies',
        titleZh: '抱歉我不能',
        titleEn: 'As an AI Model',
        rarityTag: 'featured',
        badgeTextZh: 'AI 热梗',
        badgeTextEn: 'AI Meme',
    },
    {
        id: 'shop_item:title_meme_big_fish',
        kind: 'title',
        cost: 110,
        nameZh: '开源大肥鱼',
        nameEn: 'Chubby Open Whale',
        descriptionZh: '算力省着用、产出猛猛飙，池子里游得最稳的那条大肥鱼',
        descriptionEn: 'Lean on compute, heavy on results — the calmest whale in the pool',
        cosmeticId: 'title:shop_meme_big_fish',
        titleZh: '开源大肥鱼',
        titleEn: 'Chubby Open Whale',
        rarityTag: 'featured',
        badgeTextZh: 'AI 热梗',
        badgeTextEn: 'AI Meme',
    },
    {
        id: 'shop_item:title_meme_bay_bun',
        kind: 'title',
        cost: 130,
        nameZh: '西海岸豆包',
        nameEn: 'Bay Area Dumpling',
        descriptionZh: '自带硅谷温柔话术，张口就是工整排比和三点总结',
        descriptionEn: 'Polite Silicon Valley phrasing with neat three-bullet summaries every time',
        cosmeticId: 'title:shop_meme_bay_bun',
        titleZh: '西海岸豆包',
        titleEn: 'Bay Area Dumpling',
        rarityTag: 'featured',
        badgeTextZh: 'AI 热梗',
        badgeTextEn: 'AI Meme',
    },
    {
        id: 'shop_item:title_meme_banned',
        kind: 'title',
        cost: 140,
        nameZh: '您的账号已被停用',
        nameEn: 'Account Disabled',
        descriptionZh: '致敬 AI 圈最让人心跳骤停的红框封号提示，主打一个玄学风控',
        descriptionEn: 'Honoring the classic red-banner risk alert that stops every coder’s heart',
        cosmeticId: 'title:shop_meme_banned',
        titleZh: '您的账号已被停用',
        titleEn: 'Account Disabled',
        rarityTag: 'limited',
        badgeTextZh: '经典红框',
        badgeTextEn: 'Red Alert',
    },
    {
        id: 'shop_item:title_meme_no_heartburn',
        kind: 'title',
        cost: 170,
        nameZh: '丝滑不烧心',
        nameEn: 'Zero Heartburn',
        descriptionZh: '代码一把过、接口零报错，今天也是不烧心的舒爽工作日',
        descriptionEn: 'First-try green builds and zero prod fires all day long',
        cosmeticId: 'title:shop_meme_no_heartburn',
        titleZh: '丝滑不烧心',
        titleEn: 'Zero Heartburn',
        rarityTag: 'featured',
        badgeTextZh: '热梗',
        badgeTextEn: 'Meme',
    },
    {
        id: 'shop_item:title_prompt_wizard',
        kind: 'title',
        cost: 150,
        nameZh: '你说的完全正确',
        nameEn: 'You Are Absolutely Right',
        descriptionZh: '高情商哄 AI 专家，顺毛一捋直接一把过零返工',
        descriptionEn: 'The legendary five-word affirmation before fixing the exact same bug',
        cosmeticId: 'title:shop_prompt_wizard',
        titleZh: '你说的完全正确',
        titleEn: 'You Are Absolutely Right',
        rarityTag: 'featured',
        badgeTextZh: 'AI 热梗',
        badgeTextEn: 'AI Meme',
    },
    {
        id: 'shop_item:title_meme_soon',
        kind: 'title',
        cost: 160,
        nameZh: '下周一定发',
        nameEn: 'Shipping Next Week',
        descriptionZh: '致敬“Coming Soon”鸽王美学，发布会先画饼再慢慢调',
        descriptionEn: 'Dedicated to every hyped launch teaser that is forever one week away',
        cosmeticId: 'title:shop_meme_soon',
        titleZh: '下周一定发',
        titleEn: 'Shipping Next Week',
        rarityTag: 'featured',
        badgeTextZh: 'AI 热梗',
        badgeTextEn: 'AI Meme',
    },
    {
        id: 'shop_item:title_pixel_artisan',
        kind: 'title',
        cost: 180,
        nameZh: '像素级细节控',
        nameEn: '1px Perfectionist',
        descriptionZh: '歪了 1 像素都浑身难受，拒绝“看着差不多”',
        descriptionEn: 'Spotting a 1px misalignment from across the room',
        cosmeticId: 'title:shop_pixel_artisan',
        titleZh: '像素级细节控',
        titleEn: '1px Perfectionist',
    },
    {
        id: 'shop_item:title_meme_deepthink',
        kind: 'title',
        cost: 200,
        nameZh: '深度思考三分钟',
        nameEn: 'Thinking Too Hard',
        descriptionZh: '问个 1+1 也要先推理五百字，主打一个极致严谨',
        descriptionEn: 'Burning three minutes of chain-of-thought on a two-line question',
        cosmeticId: 'title:shop_meme_deepthink',
        titleZh: '深度思考三分钟',
        titleEn: 'Thinking Too Hard',
        rarityTag: 'featured',
        badgeTextZh: 'AI 热梗',
        badgeTextEn: 'AI Meme',
    },
    {
        id: 'shop_item:title_bug_hunter',
        kind: 'title',
        cost: 220,
        nameZh: '线上救火队长',
        nameEn: 'Prod Firefighter',
        descriptionZh: '专治“在我电脑上好好的”和“下次一定修”',
        descriptionEn: 'Turning "works on my machine" into actual root-cause fixes',
        cosmeticId: 'title:shop_bug_hunter',
        titleZh: '线上救火队长',
        titleEn: 'Prod Firefighter',
    },
    {
        id: 'shop_item:title_meme_quota_reset',
        kind: 'title',
        cost: 260,
        nameZh: '坐等额度重置',
        nameEn: 'Waiting for Reset',
        descriptionZh: '五小时窗口刚红就开始倒计时，重度玩家的共同执念',
        descriptionEn: 'Watching the 5-hour rate-limit countdown like a holiday clock',
        cosmeticId: 'title:shop_meme_quota_reset',
        titleZh: '坐等额度重置',
        titleEn: 'Waiting for Reset',
        rarityTag: 'limited',
        badgeTextZh: 'AI 热梗',
        badgeTextEn: 'AI Meme',
    },
    {
        id: 'shop_item:title_star_voyager',
        kind: 'title',
        cost: 320,
        nameZh: '赛博包工头',
        nameEn: 'Multi-Agent Foreman',
        descriptionZh: '左手派工右手验收，一人带一个 AI 施工队',
        descriptionEn: 'Orchestrating a whole squad of agents without breaking a sweat',
        cosmeticId: 'title:shop_star_voyager',
        titleZh: '赛博包工头',
        titleEn: 'Multi-Agent Foreman',
    },
    // 6 shop-exclusive profile card header banners (2 new illustrated + 4 classic)
    {
        id: 'shop_item:banner_pixel_sunset',
        kind: 'banner',
        cost: 320,
        nameZh: '像素落日城',
        nameEn: 'Pixel Sunset City',
        descriptionZh: '复古像素霓虹天际线与蒸汽波落日名片横幅',
        descriptionEn: 'Retro pixel skyline beneath a glowing synthwave sunset',
        cosmeticId: 'banner:shop_pixel_sunset',
        rarityTag: 'featured',
        badgeTextZh: '像素潮玩',
        badgeTextEn: 'Retro',
    },
    {
        id: 'shop_item:banner_zen_garden',
        kind: 'banner',
        cost: 280,
        nameZh: '抹茶云朵猫咖',
        nameEn: 'Matcha Cat Clouds',
        descriptionZh: '柔暖抹茶云海与打盹猫咪剪影的治愈系横幅',
        descriptionEn: 'Soft matcha pastel clouds with a cozy napping cat silhouette',
        cosmeticId: 'banner:shop_zen_garden',
        rarityTag: 'featured',
        badgeTextZh: '治愈萌系',
        badgeTextEn: 'Cozy',
    },
    {
        id: 'shop_item:banner_aurora',
        kind: 'banner',
        cost: 240,
        nameZh: '极光幕布',
        nameEn: 'Aurora Veil',
        descriptionZh: '青翠与靛蓝交织的极光顶部名片横幅',
        descriptionEn: 'Emerald and indigo northern lights header backdrop for your profile card',
        cosmeticId: 'banner:shop_aurora',
    },
    {
        id: 'shop_item:banner_cyber_grid',
        kind: 'banner',
        cost: 260,
        nameZh: '赛博星格',
        nameEn: 'Cyber Grid',
        descriptionZh: '精密光格与星芒透视的名片横幅背景',
        descriptionEn: 'Crisp luminous perspective grid backdrop for your profile card',
        cosmeticId: 'banner:shop_cyber_grid',
    },
    {
        id: 'shop_item:banner_ink_mountain',
        kind: 'banner',
        cost: 300,
        nameZh: '水墨远山',
        nameEn: 'Ink Peaks',
        descriptionZh: '东方留白层峦意境的名片横幅背景',
        descriptionEn: 'Layered ink-wash mountain silhouettes for a serene profile header',
        cosmeticId: 'banner:shop_ink_mountain',
    },
    {
        id: 'shop_item:banner_golden_dusk',
        kind: 'banner',
        cost: 380,
        nameZh: '流金余晖',
        nameEn: 'Golden Dusk',
        descriptionZh: '琥珀暮光与细密星尘的典雅名片横幅',
        descriptionEn: 'Warm amber twilight and fine stardust profile header backdrop',
        cosmeticId: 'banner:shop_golden_dusk',
    },
    // 6 shop-exclusive user message bubble themes for chat transcripts
    {
        id: 'shop_item:bubble_aurora_glass',
        kind: 'bubble',
        cost: 240,
        nameZh: '极光流云',
        nameEn: 'Aurora Mist',
        descriptionZh: '青翠与靛蓝交融的磨砂流光气泡，附带轻盈星芒角饰',
        descriptionEn: 'Frosted emerald-to-indigo aurora bubble accented with quiet starlight',
        cosmeticId: 'bubble:shop_aurora_glass',
        rarityTag: 'featured',
        badgeTextZh: '质感推荐',
        badgeTextEn: 'Featured',
    },
    {
        id: 'shop_item:bubble_sakura_ink',
        kind: 'bubble',
        cost: 220,
        nameZh: '樱笺绯云',
        nameEn: 'Sakura Stationery',
        descriptionZh: '柔粉信笺渐变配微樱花瓣角标，明暗模式皆清透易读',
        descriptionEn: 'Soft sakura stationery gradient with delicate corner petals in light and dark',
        cosmeticId: 'bubble:shop_sakura_ink',
        rarityTag: 'featured',
        badgeTextZh: '清雅笺纸',
        badgeTextEn: 'Editorial',
    },
    {
        id: 'shop_item:bubble_cyber_grid',
        kind: 'bubble',
        cost: 280,
        nameZh: '赛博脉流',
        nameEn: 'Cyber Pulse',
        descriptionZh: '冷青洋红脉冲光边配微网点角框，硬核极客对话氛围',
        descriptionEn: 'Crisp cyan-and-magenta cyber bevel with subtle holographic corner brackets',
        cosmeticId: 'bubble:shop_cyber_grid',
        rarityTag: 'featured',
        badgeTextZh: '赛博光感',
        badgeTextEn: 'Cyber',
    },
    {
        id: 'shop_item:bubble_matcha_cream',
        kind: 'bubble',
        cost: 220,
        nameZh: '抹茶云朵',
        nameEn: 'Matcha Cream',
        descriptionZh: '柔暖抹茶奶霜分层渐变配浅绿叶芽角饰，久看护眼舒心',
        descriptionEn: 'Calming matcha cream gradient with a gentle botanical corner leaf',
        cosmeticId: 'bubble:shop_matcha_cream',
    },
    {
        id: 'shop_item:bubble_sunset_retro',
        kind: 'bubble',
        cost: 260,
        nameZh: '落日蒸汽',
        nameEn: 'Synthwave Dusk',
        descriptionZh: '珊瑚琥珀与暮紫渐层气泡，点缀复古水平光条与星闪',
        descriptionEn: 'Warm coral-amber-violet dusk gradient with retro horizon glint',
        cosmeticId: 'bubble:shop_sunset_retro',
        rarityTag: 'featured',
        badgeTextZh: '蒸汽落日',
        badgeTextEn: 'Retro',
    },
    {
        id: 'shop_item:bubble_obsidian_gold',
        kind: 'bubble',
        cost: 340,
        nameZh: '黑曜鎏金',
        nameEn: 'Obsidian Gold',
        descriptionZh: '曜岩深调与香槟金细边框勾勒，点缀几何菱星徽角',
        descriptionEn: 'Deep obsidian-and-champagne gold trimmed bubble with a geometric crest',
        cosmeticId: 'bubble:shop_obsidian_gold',
        rarityTag: 'limited',
        badgeTextZh: '典藏鎏金',
        badgeTextEn: 'Prestige',
    },
];

export interface HonorTitleDef {
    id: string;
    zh: string;
    en: string;
    source: 'tier' | 'achievement' | 'special' | 'shop' | 'custom';
    unlockHintZh: string;
    unlockHintEn: string;
}

export const BUILTIN_TIER_TITLES: ReadonlyArray<HonorTitleDef & { minTierLevel: number }> = [
    {
        id: 'title:tier_explorer',
        zh: '元气小奶娃',
        en: 'Fresh Sprout',
        source: 'tier',
        minTierLevel: 1,
        unlockHintZh: '加入团队即可使用',
        unlockHintEn: 'Available to all team members',
    },
    {
        id: 'title:tier_practitioner',
        zh: '实战派老司机',
        en: 'Hands-On Pro',
        source: 'tier',
        minTierLevel: 2,
        unlockHintZh: '达到实践者 Lv.2 解锁',
        unlockHintEn: 'Reach Practitioner tier (Lv.2)',
    },
    {
        id: 'title:tier_builder',
        zh: '主力建造师',
        en: 'Core Builder',
        source: 'tier',
        minTierLevel: 3,
        unlockHintZh: '达到构建者 Lv.3 解锁',
        unlockHintEn: 'Reach Builder tier (Lv.3)',
    },
    {
        id: 'title:tier_architect',
        zh: '全栈架构师',
        en: 'System Architect',
        source: 'tier',
        minTierLevel: 4,
        unlockHintZh: '达到架构师 Lv.4 解锁',
        unlockHintEn: 'Reach Architect tier (Lv.4)',
    },
    {
        id: 'title:tier_evangelist',
        zh: 'AI 布道宗师',
        en: 'AI Grandmaster',
        source: 'tier',
        minTierLevel: 5,
        unlockHintZh: '达到布道师 Lv.5 解锁',
        unlockHintEn: 'Reach Evangelist tier (Lv.5)',
    },
];

export const SEASONAL_FRAME_ID_SET = new Set<string>(
    SEASONAL_FRAME_SKINS.map((skin) => `seasonal:${skin}`),
);
export const HONOR_FRAME_ID_SET = new Set<string>(HONOR_FRAME_IDS);
export const SHOP_FRAME_ID_SET = new Set<string>(SHOP_FRAME_IDS);
export const SHOP_BANNER_ID_SET = new Set<string>(SHOP_BANNER_IDS);
export const SHOP_BUBBLE_ID_SET = new Set<string>(SHOP_BUBBLE_IDS);
export const BUBBLE_ACCENT_TINT_SET = new Set<string>(BUBBLE_ACCENT_TINTS);
export const POINTS_SHOP_ITEM_BY_ID = new Map<string, PointsShopItemDef>(
    POINTS_SHOP_ITEMS.map((item) => [item.id, item]),
);
export const PERMANENT_ACHIEVEMENT_BY_ID = new Map<string, PermanentAchievementDef>(
    PERMANENT_ACHIEVEMENTS.map((def) => [def.id, def]),
);
export const BUILTIN_SPECIAL_MEDAL_IDS = new Set<string>(
    BUILTIN_SPECIAL_MEDALS.map((def) => def.id),
);
export const SPECIAL_MEDAL_ICON_SET = new Set<string>(SPECIAL_MEDAL_ICONS);
export const SPECIAL_MEDAL_STYLE_SET = new Set<string>(SPECIAL_MEDAL_STYLES);
export const SPECIAL_MEDAL_CATEGORY_SET = new Set<string>(SPECIAL_MEDAL_CATEGORIES);

export const SAFE_MEDAL_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;
export const SAFE_CUSTOM_SHOP_FRAME_ID_RE = /^shop:custom_frame_[a-z0-9][a-z0-9_-]{1,39}$/;
export const SAFE_CUSTOM_SHOP_BANNER_ID_RE = /^banner:custom_[a-z0-9][a-z0-9_-]{1,39}$/;
export const SAFE_CUSTOM_SHOP_BUBBLE_ID_RE = /^bubble:custom_[a-z0-9][a-z0-9_-]{1,39}$/;
export const SAFE_CUSTOM_SHOP_ITEM_ID_RE = /^shop_item:custom_[a-z0-9][a-z0-9_-]{1,39}$/;
export const SHOP_RARITY_TAG_SET = new Set<string>(SHOP_RARITY_TAGS);
export const MAX_SHOWCASE_BADGES = 3;
export const MAX_CUSTOM_MEDALS = 100;
export const MAX_CUSTOM_SHOP_ITEMS = 100;
export const MAX_SHOP_ITEM_COST = 100_000;
export const DEFAULT_CUSTOM_FRAME_SCALE = 1.32;
export const MIN_CUSTOM_FRAME_SCALE = 1.0;
export const MAX_CUSTOM_FRAME_SCALE = 1.75;
export const MIN_CUSTOM_FRAME_OFFSET_Y = -0.25;
export const MAX_CUSTOM_FRAME_OFFSET_Y = 0.25;
export const DEFAULT_BUBBLE_SCRIM = 0.72;
export const MIN_BUBBLE_SCRIM = 0.45;
export const MAX_BUBBLE_SCRIM = 0.92;
export const RARE_BADGE_THRESHOLD_PCT = 15;

export function clampFrameScale(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_CUSTOM_FRAME_SCALE;
    return Math.round(Math.max(MIN_CUSTOM_FRAME_SCALE, Math.min(MAX_CUSTOM_FRAME_SCALE, raw)) * 100) / 100;
}

export function clampFrameOffsetY(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
    return Math.round(Math.max(MIN_CUSTOM_FRAME_OFFSET_Y, Math.min(MAX_CUSTOM_FRAME_OFFSET_Y, raw)) * 100) / 100;
}

export function clampBubbleScrim(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_BUBBLE_SCRIM;
    return Math.round(Math.max(MIN_BUBBLE_SCRIM, Math.min(MAX_BUBBLE_SCRIM, raw)) * 100) / 100;
}

export function normalizeBubbleTint(raw: unknown): BubbleAccentTint {
    return typeof raw === 'string' && BUBBLE_ACCENT_TINT_SET.has(raw) ? raw as BubbleAccentTint : 'auto';
}

export function isValidPublicFrameId(frameId: string): boolean {
    return frameId === 'auto'
        || frameId === 'off'
        || SEASONAL_FRAME_ID_SET.has(frameId)
        || HONOR_FRAME_ID_SET.has(frameId)
        || SHOP_FRAME_ID_SET.has(frameId)
        || SAFE_CUSTOM_SHOP_FRAME_ID_RE.test(frameId);
}

export function isFreePublicFrameId(frameId: string): boolean {
    return frameId === 'auto' || frameId === 'off' || SEASONAL_FRAME_ID_SET.has(frameId);
}

export function isValidBannerId(bannerId: string): boolean {
    return bannerId === CUSTOM_MEMBER_BANNER_ID
        || SHOP_BANNER_ID_SET.has(bannerId)
        || SAFE_CUSTOM_SHOP_BANNER_ID_RE.test(bannerId);
}

export function isValidBubbleId(bubbleId: string): boolean {
    return bubbleId === CUSTOM_MEMBER_BUBBLE_ID
        || SHOP_BUBBLE_ID_SET.has(bubbleId)
        || SAFE_CUSTOM_SHOP_BUBBLE_ID_RE.test(bubbleId);
}

/** Strips C0/DEL, zero-width and bidi control characters and truncates strictly by UTF-16 length. */
export function cleanHonorText(raw: string, maxLength: number): string {
    const cleaned = raw
        .replace(/[\u0000-\u001f\u007f\u0085\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (cleaned.length <= maxLength) return cleaned;
    // Avoid splitting a surrogate pair at the boundary.
    let end = maxLength;
    const code = cleaned.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    return cleaned.slice(0, Math.max(0, end)).trim();
}
