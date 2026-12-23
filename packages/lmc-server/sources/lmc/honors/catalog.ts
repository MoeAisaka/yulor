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

export type CustomFrameId = HonorFrameId | ShopFrameId | `shop:custom_frame_${string}`;
export type PublicBannerId = ShopBannerId | `banner:custom_${string}`;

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
    honorsEnabled: boolean;
    pointsShopEnabled: boolean;
    holidayFramesEnabled: boolean;
    feedbackBoardEnabled: boolean;
    marketplaceCommentsEnabled: boolean;
}

export const DEFAULT_COMMUNITY_FEATURES_CONFIG: Readonly<CommunityFeaturesConfig> = {
    leaderboardEnabled: true,
    honorsEnabled: true,
    pointsShopEnabled: true,
    holidayFramesEnabled: true,
    feedbackBoardEnabled: true,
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
        nameZh: '全勤达人',
        nameEn: 'Full Attendance',
        descriptionZh: '在任意自然周连续 7 天或单月满 30 天保持活跃',
        descriptionEn: 'Active all 7 days in a week or 30 days in a month',
    },
    {
        id: 'ach:streakFlame',
        key: 'streakFlame',
        category: 'usage',
        metal: 'silver',
        icon: 'flame',
        nameZh: '连击火苗',
        nameEn: '14-Day Streak',
        descriptionZh: '连续活跃达到 14 天',
        descriptionEn: 'Maintain a 14-day consecutive active streak',
    },
    {
        id: 'ach:triChannel',
        key: 'triChannel',
        category: 'usage',
        metal: 'bronze',
        icon: 'compass',
        nameZh: '全端行者',
        nameEn: 'All-Channel Navigator',
        descriptionZh: '在至少 3 个使用通道协同推进工作',
        descriptionEn: 'Work actively across at least 3 channels',
        titleId: 'title:ach_triChannel',
        titleZh: '全端行者',
        titleEn: 'Omnichannel Navigator',
    },
    {
        id: 'ach:highPurity',
        key: 'highPurity',
        category: 'knowledge',
        metal: 'gold',
        icon: 'sparkles',
        nameZh: '纯度大师',
        nameEn: 'Purity Master',
        descriptionZh: '业务记忆满 10 条且结晶纯度达到 90% 以上',
        descriptionEn: 'At least 10 business memories with 90%+ crystal purity',
        titleId: 'title:ach_highPurity',
        titleZh: '晶体炼金师',
        titleEn: 'Crystal Alchemist',
    },
    {
        id: 'ach:hundredCrystals',
        key: 'hundredCrystals',
        category: 'knowledge',
        metal: 'gold',
        icon: 'diamond',
        nameZh: '百晶沉淀',
        nameEn: 'Hundred Crystals',
        descriptionZh: '累计沉淀 100 条以上有效业务记忆',
        descriptionEn: 'Accumulate 100 or more business knowledge crystals',
    },
    {
        id: 'ach:sharedCrystal',
        key: 'sharedCrystal',
        category: 'knowledge',
        metal: 'gold',
        icon: 'prism',
        nameZh: '全员结晶',
        nameEn: 'Team Crystal',
        descriptionZh: '至少 1 条知识沉淀入选全员共享知识空间',
        descriptionEn: 'Have at least 1 entry distilled into the team-wide shared knowledge space',
    },
    {
        id: 'ach:sharePioneer',
        key: 'sharePioneer',
        category: 'ecosystem',
        metal: 'bronze',
        icon: 'bulb',
        nameZh: '共创先锋',
        nameEn: 'Share Pioneer',
        descriptionZh: '向团队能力市场发布至少 3 项共享能力',
        descriptionEn: 'Publish at least 3 shared capabilities to the team marketplace',
    },
    {
        id: 'ach:firstPromoted',
        key: 'firstPromoted',
        category: 'ecosystem',
        metal: 'silver',
        icon: 'ribbon',
        nameZh: '官方精选',
        nameEn: 'Team Featured',
        descriptionZh: '共享的能力入选团队官方推荐精选',
        descriptionEn: 'Have a shared capability promoted as team recommended',
    },
    {
        id: 'ach:breakout',
        key: 'breakout',
        category: 'ecosystem',
        metal: 'gold',
        icon: 'planet',
        nameZh: '口碑爆款',
        nameEn: 'Breakout Hit',
        descriptionZh: '共享能力累计获得 5 位以上同事订阅使用',
        descriptionEn: 'Reach 5 or more unique teammate subscribers on shared capabilities',
        titleId: 'title:ach_breakout',
        titleZh: '共创明星',
        titleEn: 'Community Star',
    },
    {
        id: 'ach:feedbackAdopted',
        key: 'feedbackAdopted',
        category: 'ecosystem',
        metal: 'silver',
        icon: 'heart',
        nameZh: '产品共建者',
        nameEn: 'Product Co-Builder',
        descriptionZh: '至少 1 条产品反馈被采纳排期或修复上线',
        descriptionEn: 'Have at least 1 product feedback item confirmed, planned, or resolved',
        titleId: 'title:ach_feedbackAdopted',
        titleZh: '产品共建者',
        titleEn: 'Product Co-Builder',
    },
    {
        id: 'ach:feedbackShipped3',
        key: 'feedbackShipped3',
        category: 'ecosystem',
        metal: 'gold',
        icon: 'shield-checkmark',
        nameZh: '体验架构师',
        nameEn: 'Experience Architect',
        descriptionZh: '累计 3 条以上产品反馈完成修复上线',
        descriptionEn: 'Have 3 or more product feedback items shipped and resolved',
        titleId: 'title:ach_feedbackShipped3',
        titleZh: '体验架构师',
        titleEn: 'Experience Architect',
    },
    {
        id: 'ach:weeklyChampion',
        key: 'weeklyChampion',
        category: 'prestige',
        metal: 'gold',
        icon: 'trophy',
        nameZh: '周榜冠军',
        nameEn: 'Weekly Champion',
        descriptionZh: '在周度贡献天梯榜登顶第一名',
        descriptionEn: 'Reach #1 overall on the weekly contribution leaderboard',
        titleId: 'title:ach_weeklyChampion',
        titleZh: '周榜王者',
        titleEn: 'Weekly Champion',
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
        nameZh: '内测纪念',
        nameEn: 'Alpha Pioneer',
        descriptionZh: '授予早期内测阶段深度试用并推动 Yulor 成形的拓荒成员',
        descriptionEn: 'Awarded to founding testers who shaped Yulor during early closed alpha',
        grantsFrameId: 'honor:alpha_spark',
        titleZh: '内测拓荒者',
        titleEn: 'Alpha Pioneer',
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
        nameZh: '公测纪念',
        nameEn: 'Beta Pioneer',
        descriptionZh: '授予团队公测阶段积极共创、反馈与落地推广的先锋成员',
        descriptionEn: 'Awarded to early adopters who drove adoption and feedback during team beta',
        grantsFrameId: 'honor:beta_voyager',
        titleZh: '公测先锋',
        titleEn: 'Beta Pioneer',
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
        nameZh: '构建者星环',
        nameEn: 'Builder Steel Ring',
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
        nameZh: '布道师极光冠',
        nameEn: 'Evangelist Aurora',
        unlockHintZh: '天梯段位达到布道师 Lv.5 解锁',
        unlockHintEn: 'Reach Evangelist tier (Lv.5) on the leaderboard',
        group: 'tier',
    },
    {
        id: 'honor:champion_laurel',
        nameZh: '周冠鎏金月桂',
        nameEn: 'Champion Laurel',
        unlockHintZh: '解锁「周榜冠军」成就获得',
        unlockHintEn: 'Unlock the Weekly Champion achievement',
        group: 'achievement',
    },
    {
        id: 'honor:crystal_halo',
        nameZh: '纯度晶棱环',
        nameEn: 'Crystal Prism Halo',
        unlockHintZh: '解锁「纯度大师」「百晶沉淀」或「全员结晶」任一知识成就',
        unlockHintEn: 'Unlock Purity Master, Hundred Crystals, or Team Crystal',
        group: 'achievement',
    },
    {
        id: 'honor:cocreator_nebula',
        nameZh: '共创星云环',
        nameEn: 'Co-Creator Nebula',
        unlockHintZh: '解锁「官方精选」「口碑爆款」或「体验架构师」任一生态成就',
        unlockHintEn: 'Unlock Team Featured, Breakout Hit, or Experience Architect',
        group: 'achievement',
    },
    {
        id: 'honor:alpha_spark',
        nameZh: '星火内测框',
        nameEn: 'Alpha Spark Frame',
        unlockHintZh: '获颁「内测纪念」绝版勋章解锁',
        unlockHintEn: 'Awarded with the limited Alpha Pioneer medal',
        group: 'commemorative',
    },
    {
        id: 'honor:beta_voyager',
        nameZh: '启航公测框',
        nameEn: 'Beta Voyager Frame',
        unlockHintZh: '获颁「公测纪念」绝版勋章解锁',
        unlockHintEn: 'Awarded with the limited Beta Pioneer medal',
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
        nameZh: '特授荣耀环',
        nameEn: 'Special Honor Crest',
        unlockHintZh: '获颁带有该头像框的特别成就勋章解锁',
        unlockHintEn: 'Awarded with a special achievement medal',
        group: 'commemorative',
    },
];

export type PointsShopItemKind = 'frame' | 'title' | 'banner';

export interface PointsShopItemDef {
    id: string;
    kind: PointsShopItemKind;
    cost: number;
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    /** Target cosmetic ID unlocked when redeemed (`shop:frame_*`, `shop:custom_frame_*`, `title:shop_*`, or `banner:*`). */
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
    /** Authenticated asset URL (`/v1/lmc/honors/assets/<file>`) for custom uploaded frames & banners. */
    assetUrl?: string | null;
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
        nameZh: '霓虹猫耳耳机',
        nameEn: 'Cyber Neko Ears',
        descriptionZh: '发光猫耳配星光耳罩与铃铛挂坠，萌酷拉满',
        descriptionEn: 'Luminous cat-ear headset with twin star charms and bell accent',
        cosmeticId: 'shop:frame_neko_ears',
        rarityTag: 'featured',
        badgeTextZh: '人气推荐',
        badgeTextEn: 'Popular',
    },
    {
        id: 'shop_item:frame_capy_chill',
        kind: 'frame',
        cost: 240,
        nameZh: '头顶橘子水豚',
        nameEn: 'Zen Capybara Citrus',
        descriptionZh: '头顶小橘子与温泉热气卷云，情绪稳定第一名',
        descriptionEn: 'Cozy capybara ears crowned with a tiny tangerine and warm steam curls',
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
        descriptionZh: '阶梯像素光框与十字键星芒，致敬经典游戏机',
        descriptionEn: 'Stepped pixel-art bezel with miniature D-pad, arcade buttons and pixel stars',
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
        descriptionZh: '双翼机甲装甲与悬浮瞄准光环，硬核科幻拉满',
        descriptionEn: 'Winged mecha cheek fins paired with a crisp holographic HUD arc',
        cosmeticId: 'shop:frame_mecha_visor',
        rarityTag: 'limited',
        badgeTextZh: '机甲限定',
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
    // 6 shop-exclusive playful profile titles
    {
        id: 'shop_item:title_coffee_coder',
        kind: 'title',
        cost: 80,
        nameZh: '咖啡因永动机',
        nameEn: 'Caffeine Powered',
        descriptionZh: '把浓缩咖啡转化成高质量产出的日常宣言',
        descriptionEn: 'Turning espresso into clean output every single day',
        cosmeticId: 'title:shop_coffee_coder',
        titleZh: '咖啡因永动机',
        titleEn: 'Caffeine Powered',
    },
    {
        id: 'shop_item:title_night_owl',
        kind: 'title',
        cost: 100,
        nameZh: '深夜巡航员',
        nameEn: 'Night Owl',
        descriptionZh: '夜深人静时灵感最旺的专注巡航者',
        descriptionEn: 'Sharpest focus when the rest of the world goes quiet',
        cosmeticId: 'title:shop_night_owl',
        titleZh: '深夜巡航员',
        titleEn: 'Night Owl',
    },
    {
        id: 'shop_item:title_prompt_wizard',
        kind: 'title',
        cost: 150,
        nameZh: '提示词炼丹师',
        nameEn: 'Prompt Alchemist',
        descriptionZh: '三言两语让 AI 精准落地的调教大师',
        descriptionEn: 'Distilling concise prompts into remarkable results',
        cosmeticId: 'title:shop_prompt_wizard',
        titleZh: '提示词炼丹师',
        titleEn: 'Prompt Alchemist',
    },
    {
        id: 'shop_item:title_pixel_artisan',
        kind: 'title',
        cost: 180,
        nameZh: '像素匠人',
        nameEn: 'Pixel Artisan',
        descriptionZh: '对 1px 细节和交互手感绝不妥协',
        descriptionEn: 'Obsessing over every pixel and micro-interaction',
        cosmeticId: 'title:shop_pixel_artisan',
        titleZh: '像素匠人',
        titleEn: 'Pixel Artisan',
    },
    {
        id: 'shop_item:title_bug_hunter',
        kind: 'title',
        cost: 220,
        nameZh: '除虫大师',
        nameEn: 'Bug Hunter',
        descriptionZh: '专治各种边角疑难杂症的团队守门员',
        descriptionEn: 'Tracking down elusive edge cases before they reach production',
        cosmeticId: 'title:shop_bug_hunter',
        titleZh: '除虫大师',
        titleEn: 'Bug Hunter',
    },
    {
        id: 'shop_item:title_star_voyager',
        kind: 'title',
        cost: 320,
        nameZh: '星际漫游者',
        nameEn: 'Star Voyager',
        descriptionZh: '穿梭多端与多 Agent 协作的远行者',
        descriptionEn: 'Navigating multi-agent workflows across every horizon',
        cosmeticId: 'title:shop_star_voyager',
        titleZh: '星际漫游者',
        titleEn: 'Star Voyager',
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
];

export interface HonorTitleDef {
    id: string;
    zh: string;
    en: string;
    source: 'tier' | 'achievement' | 'special' | 'shop';
    unlockHintZh: string;
    unlockHintEn: string;
}

export const BUILTIN_TIER_TITLES: ReadonlyArray<HonorTitleDef & { minTierLevel: number }> = [
    {
        id: 'title:tier_explorer',
        zh: '探索者',
        en: 'Explorer',
        source: 'tier',
        minTierLevel: 1,
        unlockHintZh: '加入团队即可使用',
        unlockHintEn: 'Available to all team members',
    },
    {
        id: 'title:tier_practitioner',
        zh: '实践者',
        en: 'Practitioner',
        source: 'tier',
        minTierLevel: 2,
        unlockHintZh: '达到实践者 Lv.2 解锁',
        unlockHintEn: 'Reach Practitioner tier (Lv.2)',
    },
    {
        id: 'title:tier_builder',
        zh: '构建者',
        en: 'Builder',
        source: 'tier',
        minTierLevel: 3,
        unlockHintZh: '达到构建者 Lv.3 解锁',
        unlockHintEn: 'Reach Builder tier (Lv.3)',
    },
    {
        id: 'title:tier_architect',
        zh: '架构师',
        en: 'Architect',
        source: 'tier',
        minTierLevel: 4,
        unlockHintZh: '达到架构师 Lv.4 解锁',
        unlockHintEn: 'Reach Architect tier (Lv.4)',
    },
    {
        id: 'title:tier_evangelist',
        zh: '布道师',
        en: 'Evangelist',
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
export const RARE_BADGE_THRESHOLD_PCT = 15;

export function clampFrameScale(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_CUSTOM_FRAME_SCALE;
    return Math.round(Math.max(MIN_CUSTOM_FRAME_SCALE, Math.min(MAX_CUSTOM_FRAME_SCALE, raw)) * 100) / 100;
}

export function clampFrameOffsetY(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
    return Math.round(Math.max(MIN_CUSTOM_FRAME_OFFSET_Y, Math.min(MAX_CUSTOM_FRAME_OFFSET_Y, raw)) * 100) / 100;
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
    return SHOP_BANNER_ID_SET.has(bannerId) || SAFE_CUSTOM_SHOP_BANNER_ID_RE.test(bannerId);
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
