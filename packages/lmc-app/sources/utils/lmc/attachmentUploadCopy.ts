/**
 * Localized copy for attachment upload failures, local file read failures,
 * and folder drop handling across all 11 supported app languages.
 */
import type { SupportedLanguage } from '@/text/_all';
import { getCurrentLanguage } from '@/text';

export interface AttachmentUploadCopy {
    uploadFailedMessage: (count: number, hasNonImage: boolean) => string;
    localReadFailed: string;
    unreadableTitle: string;
    unreadableMessage: (count: number) => string;
    emptyFolderTitle: string;
    emptyFolderMessage: string;
    folderTruncatedTitle: string;
    folderTruncatedMessage: (max: number) => string;
}

const zhHans: AttachmentUploadCopy = {
    uploadFailedMessage: (count, hasNonImage) => hasNonImage
        ? (count === 1 ? '1 个附件上传失败，未发送。' : `${count} 个附件上传失败，未发送。`)
        : (count === 1 ? '一张图片上传失败，未发送。' : `${count} 张图片上传失败，未发送。`),
    localReadFailed: '无法读取本地文件（文件可能已被移动、修改，或包含文件夹），请重新选择后再发送。',
    unreadableTitle: '无法读取文件',
    unreadableMessage: (count) => count === 1
        ? '有 1 个文件无法在本地读取，未添加（可能是无效句柄、权限受限或已被移除）。'
        : `有 ${count} 个文件无法在本地读取，未添加（可能是无效句柄、权限受限或已被移除）。`,
    emptyFolderTitle: '文件夹内无可用文件',
    emptyFolderMessage: '拖入的文件夹中没有可发送的文件。',
    folderTruncatedTitle: '已按上限选取文件',
    folderTruncatedMessage: (max) => `单条消息最多附加 ${max} 个文件，已自动取前 ${max} 个，其余未添加。`,
};

const zhTrad: AttachmentUploadCopy = {
    uploadFailedMessage: (count, hasNonImage) => hasNonImage
        ? (count === 1 ? '1 個附件上傳失敗，未傳送。' : `${count} 個附件上傳失敗，未傳送。`)
        : (count === 1 ? '一張圖片上傳失敗，未傳送。' : `${count} 張圖片上傳失敗，未傳送。`),
    localReadFailed: '無法讀取本機檔案（檔案可能已被移動、修改，或包含資料夾），請重新選擇後再傳送。',
    unreadableTitle: '無法讀取檔案',
    unreadableMessage: (count) => count === 1
        ? '有 1 個檔案無法在本機讀取，未加入（可能是無效句柄、權限受限或已被移除）。'
        : `有 ${count} 個檔案無法在本機讀取，未加入（可能是無效句柄、權限受限或已被移除）。`,
    emptyFolderTitle: '資料夾內無可用檔案',
    emptyFolderMessage: '拖入的資料夾中沒有可傳送的檔案。',
    folderTruncatedTitle: '已按上限選取檔案',
    folderTruncatedMessage: (max) => `單則訊息最多附加 ${max} 個檔案，已自動選取前 ${max} 個，其餘未加入。`,
};

const zhHk: AttachmentUploadCopy = {
    uploadFailedMessage: (count, hasNonImage) => hasNonImage
        ? (count === 1 ? '1 個附件上載失敗，未傳送。' : `${count} 個附件上載失敗，未傳送。`)
        : (count === 1 ? '一張圖片上載失敗，未傳送。' : `${count} 張圖片上載失敗，未傳送。`),
    localReadFailed: '無法讀取本機檔案（檔案可能已被移動、修改，或包含資料夾），請重新選擇後再傳送。',
    unreadableTitle: '無法讀取檔案',
    unreadableMessage: (count) => count === 1
        ? '有 1 個檔案無法在本機讀取，未加入（可能是無效句柄、權限受限或已被移除）。'
        : `有 ${count} 個檔案無法在本機讀取，未加入（可能是無效句柄、權限受限或已被移除）。`,
    emptyFolderTitle: '資料夾內無可用檔案',
    emptyFolderMessage: '拖入的資料夾中沒有可傳送的檔案。',
    folderTruncatedTitle: '已按上限選取檔案',
    folderTruncatedMessage: (max) => `單則訊息最多附加 ${max} 個檔案，已自動選取前 ${max} 個，其餘未加入。`,
};

const en: AttachmentUploadCopy = {
    uploadFailedMessage: (count, hasNonImage) => hasNonImage
        ? (count === 1 ? 'One attachment could not be uploaded and was not sent.' : `${count} attachments could not be uploaded and were not sent.`)
        : (count === 1 ? 'One image could not be uploaded and was not sent.' : `${count} images could not be uploaded and were not sent.`),
    localReadFailed: 'Could not read the local file (it may have been moved, modified, or is a folder). Please re-attach and try again.',
    unreadableTitle: 'Could Not Read File',
    unreadableMessage: (count) => count === 1
        ? '1 file could not be read locally and was skipped.'
        : `${count} files could not be read locally and were skipped.`,
    emptyFolderTitle: 'No Files in Folder',
    emptyFolderMessage: 'The dropped folder contains no readable files to attach.',
    folderTruncatedTitle: 'Attachment Limit Reached',
    folderTruncatedMessage: (max) => `Only the first ${max} files were attached (limit ${max} per message).`,
};

const ja: AttachmentUploadCopy = {
    uploadFailedMessage: (count, hasNonImage) => hasNonImage
        ? `${count}件の添付ファイルをアップロードできず、送信されませんでした。`
        : `${count}枚の画像をアップロードできず、送信されませんでした。`,
    localReadFailed: 'ローカルファイルを読み込めませんでした（移動・変更されたか、フォルダの可能性があります）。再度選択してお試しください。',
    unreadableTitle: 'ファイルを読み込めません',
    unreadableMessage: (count) => `${count}件のファイルをローカルで読み込めなかったため、追加されませんでした。`,
    emptyFolderTitle: 'フォルダ内にファイルがありません',
    emptyFolderMessage: 'ドロップされたフォルダに送信できるファイルがありません。',
    folderTruncatedTitle: '添付上限に達しました',
    folderTruncatedMessage: (max) => `1件のメッセージに添付できるのは最大${max}件です。先頭の${max}件のみ追加しました。`,
};

const de: AttachmentUploadCopy = {
    uploadFailedMessage: (count, hasNonImage) => hasNonImage
        ? (count === 1 ? 'Ein Anhang konnte nicht hochgeladen werden und wurde nicht gesendet.' : `${count} Anhänge konnten nicht hochgeladen werden und wurden nicht gesendet.`)
        : (count === 1 ? 'Ein Bild konnte nicht hochgeladen werden und wurde nicht gesendet.' : `${count} Bilder konnten nicht hochgeladen werden und wurden nicht gesendet.`),
    localReadFailed: 'Die lokale Datei konnte nicht gelesen werden (möglicherweise verschoben, geändert oder ein Ordner). Bitte erneut anhängen.',
    unreadableTitle: 'Datei nicht lesbar',
    unreadableMessage: (count) => count === 1
        ? '1 Datei konnte lokal nicht gelesen werden und wurde übersprungen.'
        : `${count} Dateien konnten lokal nicht gelesen werden und wurden übersprungen.`,
    emptyFolderTitle: 'Keine Dateien im Ordner',
    emptyFolderMessage: 'Der abgelegte Ordner enthält keine lesbaren Dateien.',
    folderTruncatedTitle: 'Anhangslimit erreicht',
    folderTruncatedMessage: (max) => `Es wurden nur die ersten ${max} Dateien angehängt (Limit: ${max} pro Nachricht).`,
};

const es: AttachmentUploadCopy = {
    uploadFailedMessage: (count, hasNonImage) => hasNonImage
        ? (count === 1 ? 'No se pudo subir un archivo adjunto y no se envió.' : `No se pudieron subir ${count} archivos adjuntos y no se enviaron.`)
        : (count === 1 ? 'No se pudo subir una imagen y no se envió.' : `No se pudieron subir ${count} imágenes y no se enviaron.`),
    localReadFailed: 'No se pudo leer el archivo local (puede haberse movido, modificado o ser una carpeta). Vuelve a adjuntarlo e inténtalo de nuevo.',
    unreadableTitle: 'No se pudo leer el archivo',
    unreadableMessage: (count) => count === 1
        ? 'No se pudo leer 1 archivo localmente y se omitió.'
        : `No se pudieron leer ${count} archivos localmente y se omitieron.`,
    emptyFolderTitle: 'Carpeta sin archivos',
    emptyFolderMessage: 'La carpeta arrastrada no contiene archivos legibles para adjuntar.',
    folderTruncatedTitle: 'Límite de adjuntos alcanzado',
    folderTruncatedMessage: (max) => `Solo se adjuntaron los primeros ${max} archivos (límite de ${max} por mensaje).`,
};

const fr: AttachmentUploadCopy = {
    uploadFailedMessage: (count, hasNonImage) => hasNonImage
        ? (count === 1 ? 'Une pièce jointe n’a pas pu être envoyée et n’a pas été transmise.' : `${count} pièces jointes n’ont pas pu être envoyées et n’ont pas été transmises.`)
        : (count === 1 ? 'Une image n’a pas pu être envoyée et n’a pas été transmise.' : `${count} images n’ont pas pu être envoyées et n’ont pas été transmises.`),
    localReadFailed: 'Impossible de lire le fichier local (il a peut-être été déplacé, modifié ou il s’agit d’un dossier). Veuillez le joindre à nouveau.',
    unreadableTitle: 'Fichier illisible',
    unreadableMessage: (count) => count === 1
        ? '1 fichier n’a pas pu être lu localement et a été ignoré.'
        : `${count} fichiers n’ont pas pu être lus localement et ont été ignorés.`,
    emptyFolderTitle: 'Aucun fichier dans le dossier',
    emptyFolderMessage: 'Le dossier déposé ne contient aucun fichier lisible à joindre.',
    folderTruncatedTitle: 'Limite de pièces jointes atteinte',
    folderTruncatedMessage: (max) => `Seuls les ${max} premiers fichiers ont été joints (limite de ${max} par message).`,
};

const ru: AttachmentUploadCopy = {
    uploadFailedMessage: (count, hasNonImage) => hasNonImage
        ? (count === 1 ? 'Один файл не удалось загрузить, он не был отправлен.' : `Не удалось загрузить ${count} файлов, они не были отправлены.`)
        : (count === 1 ? 'Одно изображение не удалось загрузить, оно не было отправлено.' : `Не удалось загрузить ${count} изображений, они не были отправлены.`),
    localReadFailed: 'Не удалось прочитать локальный файл (возможно, он был перемещён, изменён или это папка). Прикрепите его заново.',
    unreadableTitle: 'Не удалось прочитать файл',
    unreadableMessage: (count) => count === 1
        ? '1 файл не удалось прочитать локально, он был пропущен.'
        : `Не удалось локально прочитать ${count} файлов, они были пропущены.`,
    emptyFolderTitle: 'В папке нет файлов',
    emptyFolderMessage: 'В перетащенной папке нет доступных для отправки файлов.',
    folderTruncatedTitle: 'Достигнут лимит вложений',
    folderTruncatedMessage: (max) => `Добавлены только первые ${max} файлов (лимит ${max} на сообщение).`,
};

export const ATTACHMENT_UPLOAD_COPY: Record<SupportedLanguage, AttachmentUploadCopy> = {
    en,
    'zh-Hans': zhHans,
    'zh-SG': zhHans,
    'zh-TW': zhTrad,
    'zh-HK': zhHk,
    'zh-MO': zhHk,
    ja,
    de,
    es,
    fr,
    ru,
};

export function getAttachmentUploadCopy(language: SupportedLanguage = getCurrentLanguage()): AttachmentUploadCopy {
    return ATTACHMENT_UPLOAD_COPY[language] ?? ATTACHMENT_UPLOAD_COPY.en;
}
