import * as Clipboard from 'expo-clipboard';

export async function writeRichTextToClipboard(_html: string, plainText: string): Promise<boolean> {
    return Clipboard.setStringAsync(plainText);
}

export async function writePlainTextToClipboard(text: string): Promise<boolean> {
    return Clipboard.setStringAsync(text);
}
