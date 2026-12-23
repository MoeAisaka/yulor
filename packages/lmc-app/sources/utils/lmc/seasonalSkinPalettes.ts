/**
 * Light and dark color palettes for the 10 additional full-year holiday skins
 * (Christmas and New Year palettes live in `seasonalSkin.ts` for backward compatibility).
 *
 * Every component rendering festive vector art reads colors strictly from these palettes,
 * keeping zero raw hex literals inside TSX files.
 */

export interface HolidaySkinPalette {
    /** Primary ornament body gradient (highlight -> mid -> deep shade). */
    primaryLight: string;
    primaryMid: string;
    primaryDeep: string;
    /** Secondary accent material (petal, jade, plum, sky, etc.). */
    accentLight: string;
    accentMid: string;
    accentDeep: string;
    /** Metallic or crisp trim gradient (gold, silver, cream, etc.). */
    trimBright: string;
    trimMid: string;
    trimDeep: string;
    /** Foil/ring color hugging the avatar circle. */
    ringStroke: string;
    /** Foliage / ribbon / stem tones (two alternating depths + rib/vein). */
    foliage1: string;
    foliage2: string;
    foliageRib: string;
    /** Subtle specular highlight and contact/drop shadows on the logo squircle. */
    highlight: string;
    contactShadow: string;
    dropShadow: string;
    /** 10-click celebratory pill ink + hairline border, plus 3-color 9-spark burst. */
    pillText: string;
    pillBorder: string;
    glyphLight: string;
    glyphMid: string;
    glyphDeep: string;
    spark1: string;
    spark2: string;
    spark3: string;
}

export type ExtendedHolidaySkin =
    | 'spring'
    | 'lantern'
    | 'valentine'
    | 'labor'
    | 'children'
    | 'dragonboat'
    | 'qixi'
    | 'midautumn'
    | 'national'
    | 'halloween';

const SHADOW_LIGHT = 'rgba(15, 23, 42, 0.30)';
const SHADOW_DARK = 'rgba(0, 0, 0, 0.55)';

function pair(
    shared: Omit<HolidaySkinPalette, 'ringStroke' | 'foliage1' | 'foliage2' | 'foliageRib' | 'dropShadow' | 'pillText' | 'pillBorder'>,
    light: Pick<HolidaySkinPalette, 'ringStroke' | 'foliage1' | 'foliage2' | 'foliageRib' | 'pillText' | 'pillBorder'>,
    dark: Pick<HolidaySkinPalette, 'ringStroke' | 'foliage1' | 'foliage2' | 'foliageRib' | 'pillText' | 'pillBorder'>,
): Record<'light' | 'dark', HolidaySkinPalette> {
    return {
        light: { ...shared, ...light, dropShadow: SHADOW_LIGHT },
        dark: { ...shared, ...dark, dropShadow: SHADOW_DARK },
    };
}

export const HOLIDAY_SKIN_PALETTES: Record<ExtendedHolidaySkin, Record<'light' | 'dark', HolidaySkinPalette>> = {
    /** 春节 Spring Festival — vermilion lacquer, imperial gold, cloud cream & jade bead. */
    spring: pair(
        {
            primaryLight: '#F95B50',
            primaryMid: '#D61F26',
            primaryDeep: '#8E0E14',
            accentLight: '#FFE9A8',
            accentMid: '#E6A835',
            accentDeep: '#9F6914',
            trimBright: '#FFF3C8',
            trimMid: '#E2B44F',
            trimDeep: '#9A6C19',
            highlight: '#FFFFFF',
            contactShadow: '#000000',
            glyphLight: '#FFF2C2',
            glyphMid: '#E6B245',
            glyphDeep: '#A8741B',
            spark1: '#EF4444',
            spark2: '#F5BE4F',
            spark3: '#FF9A76',
        },
        {
            ringStroke: '#C88D26',
            foliage1: '#D92B2B',
            foliage2: '#A81820',
            foliageRib: '#E5B44C',
            pillText: '#B91C1C',
            pillBorder: 'rgba(200, 141, 38, 0.45)',
        },
        {
            ringStroke: '#F0C96E',
            foliage1: '#EE4B44',
            foliage2: '#C4282E',
            foliageRib: '#F5D37E',
            pillText: '#FF8A80',
            pillBorder: 'rgba(240, 201, 110, 0.42)',
        },
    ),

    /** 元宵节 Lantern Festival — glowing palace amber, tangerine silk & lotus blossom pink. */
    lantern: pair(
        {
            primaryLight: '#FFDF7D',
            primaryMid: '#F59E2D',
            primaryDeep: '#B85314',
            accentLight: '#FF9888',
            accentMid: '#E0443E',
            accentDeep: '#951B20',
            trimBright: '#FFF6D6',
            trimMid: '#E5B24C',
            trimDeep: '#946318',
            highlight: '#FFFFFF',
            contactShadow: '#000000',
            glyphLight: '#FFF4C4',
            glyphMid: '#F5B544',
            glyphDeep: '#B96F17',
            spark1: '#FBBF24',
            spark2: '#F87171',
            spark3: '#FDE68A',
        },
        {
            ringStroke: '#C98924',
            foliage1: '#E8832A',
            foliage2: '#BD5218',
            foliageRib: '#FFE09A',
            pillText: '#B45309',
            pillBorder: 'rgba(201, 137, 36, 0.45)',
        },
        {
            ringStroke: '#F3C86A',
            foliage1: '#F6A445',
            foliage2: '#D46B27',
            foliageRib: '#FFF0BD',
            pillText: '#FCD34D',
            pillBorder: 'rgba(243, 200, 106, 0.42)',
        },
    ),

    /** 情人节 Valentine's Day — velvet crimson rose, blush petal & rose-gold ribbon. */
    valentine: pair(
        {
            primaryLight: '#FF8AA8',
            primaryMid: '#E13D6C',
            primaryDeep: '#98153E',
            accentLight: '#FFD6E3',
            accentMid: '#F47299',
            accentDeep: '#B52B58',
            trimBright: '#FFE8DD',
            trimMid: '#DF9B8C',
            trimDeep: '#9F6258',
            highlight: '#FFFFFF',
            contactShadow: '#000000',
            glyphLight: '#FFD8E5',
            glyphMid: '#EC487A',
            glyphDeep: '#A61C48',
            spark1: '#F43F5E',
            spark2: '#FB92B4',
            spark3: '#F6C2B0',
        },
        {
            ringStroke: '#C46C7B',
            foliage1: '#DB4B75',
            foliage2: '#A92A54',
            foliageRib: '#F7C2D0',
            pillText: '#BE123C',
            pillBorder: 'rgba(196, 108, 123, 0.45)',
        },
        {
            ringStroke: '#E89EB0',
            foliage1: '#F26B93',
            foliage2: '#C8426E',
            foliageRib: '#FFDCE6',
            pillText: '#FDA4AF',
            pillBorder: 'rgba(232, 158, 176, 0.42)',
        },
    ),

    /** 劳动节 Labor Day — sunlit sunflower gold, harvest wheat & warm meadow leaf. */
    labor: pair(
        {
            primaryLight: '#FFE678',
            primaryMid: '#F0AE1E',
            primaryDeep: '#B36C0A',
            accentLight: '#965A2B',
            accentMid: '#6E3B16',
            accentDeep: '#45210A',
            trimBright: '#FFF5C4',
            trimMid: '#DFA83C',
            trimDeep: '#946515',
            highlight: '#FFFFFF',
            contactShadow: '#000000',
            glyphLight: '#FFF0A6',
            glyphMid: '#EBB025',
            glyphDeep: '#A86D0D',
            spark1: '#F59E0B',
            spark2: '#4ADE80',
            spark3: '#FDE047',
        },
        {
            ringStroke: '#B8831C',
            foliage1: '#D89E28',
            foliage2: '#3B8A57',
            foliageRib: '#7C5312',
            pillText: '#A16207',
            pillBorder: 'rgba(184, 131, 28, 0.45)',
        },
        {
            ringStroke: '#EBC25F',
            foliage1: '#F0BE4C',
            foliage2: '#4EA86E',
            foliageRib: '#9E6E22',
            pillText: '#FCD34D',
            pillBorder: 'rgba(235, 194, 95, 0.42)',
        },
    ),

    /** 儿童节 Children's Day — playful sky cerulean, buttercup yellow, coral & mint. */
    children: pair(
        {
            primaryLight: '#7DD3FC',
            primaryMid: '#2E9CF5',
            primaryDeep: '#1A62C4',
            accentLight: '#FFE57F',
            accentMid: '#FB7185',
            accentDeep: '#2DD4BF',
            trimBright: '#FFFFFF',
            trimMid: '#FBBF24',
            trimDeep: '#D97706',
            highlight: '#FFFFFF',
            contactShadow: '#000000',
            glyphLight: '#FEF08A',
            glyphMid: '#38BDF8',
            glyphDeep: '#FB7185',
            spark1: '#38BDF8',
            spark2: '#FACC15',
            spark3: '#FB7185',
        },
        {
            ringStroke: '#3894E2',
            foliage1: '#38A3F1',
            foliage2: '#F47286',
            foliageRib: '#F5B82E',
            pillText: '#0369A1',
            pillBorder: 'rgba(56, 148, 226, 0.45)',
        },
        {
            ringStroke: '#7CC6FC',
            foliage1: '#60B8FA',
            foliage2: '#FB8598',
            foliageRib: '#FCD34D',
            pillText: '#7DD3FC',
            pillBorder: 'rgba(124, 198, 252, 0.42)',
        },
    ),

    /** 端午节 Dragon Boat — bamboo-leaf emerald, mugwort sage, celadon jade & cinnabar cord. */
    dragonboat: pair(
        {
            primaryLight: '#6AD49B',
            primaryMid: '#24915C',
            primaryDeep: '#125937',
            accentLight: '#FF9882',
            accentMid: '#D94032',
            accentDeep: '#8E1E17',
            trimBright: '#E4F7E9',
            trimMid: '#D7AE52',
            trimDeep: '#8F6A20',
            highlight: '#FFFFFF',
            contactShadow: '#000000',
            glyphLight: '#A7F3D0',
            glyphMid: '#2DA36B',
            glyphDeep: '#16653E',
            spark1: '#34D399',
            spark2: '#EAB308',
            spark3: '#F87171',
        },
        {
            ringStroke: '#2E8A5E',
            foliage1: '#2D9361',
            foliage2: '#1B6B44',
            foliageRib: '#B7E7C8',
            pillText: '#15803D',
            pillBorder: 'rgba(46, 138, 94, 0.45)',
        },
        {
            ringStroke: '#66C995',
            foliage1: '#48B57E',
            foliage2: '#2B875A',
            foliageRib: '#D1F7DE',
            pillText: '#6EE7B7',
            pillBorder: 'rgba(102, 201, 149, 0.42)',
        },
    ),

    /** 七夕节 Qixi — midnight-indigo sky, luminous silver crescent, iris violet & rose-gold star. */
    qixi: pair(
        {
            primaryLight: '#B4B8FF',
            primaryMid: '#6E66E8',
            primaryDeep: '#352C94',
            accentLight: '#FBCFE8',
            accentMid: '#E27BB6',
            accentDeep: '#9D3B76',
            trimBright: '#F8FAFF',
            trimMid: '#CBD5F5',
            trimDeep: '#7C8EC4',
            highlight: '#FFFFFF',
            contactShadow: '#000000',
            glyphLight: '#F5F3FF',
            glyphMid: '#A5A8FF',
            glyphDeep: '#635AD6',
            spark1: '#A78BFA',
            spark2: '#F472B6',
            spark3: '#E0E7FF',
        },
        {
            ringStroke: '#6D65D4',
            foliage1: '#7B74E4',
            foliage2: '#554CC2',
            foliageRib: '#E5E7FF',
            pillText: '#5B21B6',
            pillBorder: 'rgba(109, 101, 212, 0.45)',
        },
        {
            ringStroke: '#B5B0FA',
            foliage1: '#9E98F5',
            foliage2: '#756DE0',
            foliageRib: '#F5F3FF',
            pillText: '#C4B5FD',
            pillBorder: 'rgba(181, 176, 250, 0.42)',
        },
    ),

    /** 中秋节 Mid-Autumn — luminous full-moon cream, osmanthus honey gold & autumn olive. */
    midautumn: pair(
        {
            primaryLight: '#FFF9DE',
            primaryMid: '#F8D46E',
            primaryDeep: '#C98A22',
            accentLight: '#FFE79E',
            accentMid: '#E59A28',
            accentDeep: '#995810',
            trimBright: '#FFFBEB',
            trimMid: '#E2B652',
            trimDeep: '#966A1B',
            highlight: '#FFFFFF',
            contactShadow: '#000000',
            glyphLight: '#FFFBE0',
            glyphMid: '#F3C64E',
            glyphDeep: '#B37818',
            spark1: '#FDE047',
            spark2: '#F59E0B',
            spark3: '#FFF4C4',
        },
        {
            ringStroke: '#BC8A2A',
            foliage1: '#6D8540',
            foliage2: '#4C6429',
            foliageRib: '#F5C445',
            pillText: '#9A5B12',
            pillBorder: 'rgba(188, 138, 42, 0.45)',
        },
        {
            ringStroke: '#ECD07D',
            foliage1: '#8CA856',
            foliage2: '#66803A',
            foliageRib: '#FDE078',
            pillText: '#FDE68A',
            pillBorder: 'rgba(236, 208, 125, 0.42)',
        },
    ),

    /** 国庆节 National Day — ceremonial China red, radiant imperial gold wheat & star. */
    national: pair(
        {
            primaryLight: '#F44B48',
            primaryMid: '#CE1922',
            primaryDeep: '#890C14',
            accentLight: '#FFF1AA',
            accentMid: '#F0BC34',
            accentDeep: '#AD7410',
            trimBright: '#FFF5C4',
            trimMid: '#E6B640',
            trimDeep: '#A06D14',
            highlight: '#FFFFFF',
            contactShadow: '#000000',
            glyphLight: '#FFF2B2',
            glyphMid: '#F2BE38',
            glyphDeep: '#B27A14',
            spark1: '#EF4444',
            spark2: '#FACC15',
            spark3: '#FDBA74',
        },
        {
            ringStroke: '#C68A20',
            foliage1: '#DC9F24',
            foliage2: '#C82229',
            foliageRib: '#8E5B0E',
            pillText: '#B91C1C',
            pillBorder: 'rgba(198, 138, 32, 0.45)',
        },
        {
            ringStroke: '#F2C962',
            foliage1: '#F4C54C',
            foliage2: '#EB4448',
            foliageRib: '#B57F1E',
            pillText: '#FCA5A5',
            pillBorder: 'rgba(242, 201, 98, 0.42)',
        },
    ),

    /** 万圣节 Halloween — spiced pumpkin amber, nocturnal witch-plum & eerie moon gold. */
    halloween: pair(
        {
            primaryLight: '#FFB357',
            primaryMid: '#EA6B16',
            primaryDeep: '#9E3808',
            accentLight: '#A87CE8',
            accentMid: '#683CA8',
            accentDeep: '#32185C',
            trimBright: '#FFE8A3',
            trimMid: '#D89E32',
            trimDeep: '#845412',
            highlight: '#FFFFFF',
            contactShadow: '#000000',
            glyphLight: '#FDE68A',
            glyphMid: '#F97316',
            glyphDeep: '#7E22CE',
            spark1: '#FB923C',
            spark2: '#A855F7',
            spark3: '#FACC15',
        },
        {
            ringStroke: '#B8621A',
            foliage1: '#7246A8',
            foliage2: '#462673',
            foliageRib: '#F09034',
            pillText: '#C2410C',
            pillBorder: 'rgba(184, 98, 26, 0.45)',
        },
        {
            ringStroke: '#F2A052',
            foliage1: '#9A6CD4',
            foliage2: '#6A42A3',
            foliageRib: '#FFB868',
            pillText: '#FDBA74',
            pillBorder: 'rgba(242, 160, 82, 0.42)',
        },
    ),
};

export function holidaySkinColors(skin: ExtendedHolidaySkin, dark: boolean): HolidaySkinPalette {
    return dark ? HOLIDAY_SKIN_PALETTES[skin].dark : HOLIDAY_SKIN_PALETTES[skin].light;
}

export function holidaySparkColor(colors: HolidaySkinPalette, index: number): string {
    const cycle = [colors.spark1, colors.spark2, colors.spark3];
    return cycle[index % cycle.length];
}
