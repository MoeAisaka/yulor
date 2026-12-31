import { ShellSkinConfigSchema as shellSkinSchema, type ShellSkinConfig } from 'lmc-wire';
import { AccessError } from '../access/policy';

export { shellSkinSchema, type ShellSkinConfig };

// An edit may echo its own files. New artwork must pass the ordinary workshop upload checks.
export function validateSkin(kind: string, input?: ShellSkinConfig, prior?: {
    shellSkinConfig?: ShellSkinConfig; assetFileName: string | null; stickerAssetFileName: string | null;
}) {
    if (kind !== 'shell_skin' && input === undefined) return;
    const config = shellSkinSchema.parse(input ?? prior?.shellSkinConfig);
    if (kind !== 'shell_skin' || (config.backgroundImageFile && config.backgroundImageFile !== prior?.assetFileName)
        || (config.cornerStickerFile && config.cornerStickerFile !== prior?.stickerAssetFileName))
        throw new AccessError(400, 'invalid_skin_assets', '请随作品上传皮肤素材，不可引用其他作品的文件');
    return config;
}

export function skinAssets(config: ShellSkinConfig | undefined, backgroundImageFile: string | null, cornerStickerFile: string | null) {
    return config ? { shellSkinConfig: { ...config, backgroundImageFile, cornerStickerFile } } : {};
}
