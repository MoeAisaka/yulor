import { Platform } from 'react-native';
import { SHOP_ASSET_IMAGE_MIMES, SHOP_MAX_ASSET_BYTES, type ShopAssetImageMime } from '@/sync/apiHonors';

export interface PickedShopImage {
    mimeType: ShopAssetImageMime;
    base64: string;
    /** Data URL for the preview. */
    src: string;
}

export type ShopImageProblem = 'type' | 'size' | 'read';

/** Splits a data URL and enforces the server's picture rules before anything is sent. */
export function parseShopImageDataUrl(dataUrl: string): PickedShopImage | ShopImageProblem {
    const match = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(dataUrl);
    if (!match) return 'read';
    const mimeType = match[1].toLowerCase().replace('image/jpg', 'image/jpeg') as ShopAssetImageMime;
    if (!SHOP_ASSET_IMAGE_MIMES.includes(mimeType)) return 'type';
    const base64 = match[2];
    const bytes = (base64.length / 4) * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
    if (bytes > SHOP_MAX_ASSET_BYTES) return 'size';
    return { mimeType, base64, src: `data:${mimeType};base64,${base64}` };
}

function readFile(file: File): Promise<PickedShopImage | ShopImageProblem> {
    if (!SHOP_ASSET_IMAGE_MIMES.includes(file.type as ShopAssetImageMime)) return Promise.resolve('type');
    if (file.size > SHOP_MAX_ASSET_BYTES) return Promise.resolve('size');
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onerror = () => resolve('read');
        reader.onload = () => {
            const parsed = parseShopImageDataUrl(String(reader.result ?? ''));
            if (typeof parsed === 'string') { resolve(parsed); return; }
            // A renamed or damaged file is caught here, not after points are spent.
            const probe = new window.Image();
            probe.onload = () => resolve(parsed);
            probe.onerror = () => resolve('read');
            probe.src = parsed.src;
        };
        reader.readAsDataURL(file);
    });
}

/** Opens the system picker for one PNG, WebP, GIF or JPEG and reports the picture or what is wrong with it. */
export async function pickShopImage(onPicked: (result: PickedShopImage | ShopImageProblem) => void): Promise<void> {
    if (Platform.OS === 'web') {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = SHOP_ASSET_IMAGE_MIMES.join(',');
        input.onchange = () => {
            const file = input.files?.[0];
            if (file) void readFile(file).then(onPicked);
        };
        input.click();
        return;
    }
    try {
        const ImagePicker = await import('expo-image-picker');
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (permission.status !== 'granted') return;
        const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], base64: true, quality: 1, exif: false });
        const asset = result.canceled ? null : result.assets[0];
        if (asset) onPicked(asset.base64 ? parseShopImageDataUrl(`data:${asset.mimeType ?? 'image/png'};base64,${asset.base64}`) : 'read');
    } catch {
        onPicked('read');
    }
}
