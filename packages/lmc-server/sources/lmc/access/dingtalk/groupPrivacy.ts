// Absolute paths may follow Chinese prose without a separator. Match whole root names only.
export const systemPath = /\/(?:Users|Volumes|home|tmp|var|private|root)\/|(?<![a-z0-9_.-])\/(?:etc|srv|opt|data|mnt|usr|root|var|tmp|home|Users|Volumes|private|bin|sbin|boot|dev|proc|sys|run|lib(?:64)?|media|System|Library)(?![a-z0-9_.-])|[a-z]:\\/i;

// Only opening delimiters or relative ./ ../ prefixes introduce a root. Closing
// quotes, percentages and Markdown emphasis often separate two ordinary values.
const delimitedPath = /(?:^|[\s:：,，。;；、=~(\[{（【「『“‘"'|<>《〈→！？!?#`]|(?<![\p{L}\p{N}_.])\.{1,2})[\\/][\p{L}\p{N}_.]|\\\\[\p{L}\p{N}_.]/u;
// Attached prose needs a location cue and two segments. Ambiguous verbs require
// a particle, and a parallel option (打开/关闭/切换) is not a directory name.
const pathCue = /(?:打开|(?<!\/)读取|进入|查阅|请(?:看|查看|访问)|参考|(?<!\/)输出|(?<!\/)写入|放入|存放|路径|目录|文件夹|地址|(?<=^|[\s\p{P}请详参])见)[了为是到至在于]?/u;
const locationPhrase = /(?:结果|位置|文件|生成|查看|访问|检查|核验|保存|导出|下载|上传|复制|移动|同步|归档|放置)[了为是到至在于]|位于|存到|放在了?/u;
const parallelOption = /关闭|切换|重启|写入|读取|删除|停留|离开|下载|打印|导出|引用|借鉴|输入|校验|领取|归还|取出|文件|标签|正文|附录|目录|电话|邮箱|手机/u;
const attachedPath = new RegExp(
    '(?:' + pathCue.source + '|' + locationPhrase.source + ')/(?!(?:' + parallelOption.source + ')/)'
    + /[^\s/，。；！？]+\/[^\s/，。；！？]/u.source, 'u',
);

export function containsGroupPath(value: string): boolean {
    if (!value.includes('/') && !value.includes('\\')) return false;
    if (systemPath.test(value)) return true;
    // URLs are removed separately. Unwrap paired bold/code spans so `/path` and
    // **/path** are checked as paths while **pass**/fail and `build`/`test` stay readable.
    const text = value
        .replace(/https?:\/\/[^\s，。；！？]+|<\/[a-z][\w-]*>/gi, '')
        .replace(/(?<!\\)(\*{1,3}|`{1,3})([^*`\n]+)\1/g, (_, _mark, body: string) => /^[\\/]/.test(body) ? ' ' + body : body);
    return delimitedPath.test(text)
        || attachedPath.test(text)
        || (text.includes('.') && /[\\/][^\s\\/]+\.[a-z][a-z0-9]{0,11}\b/i.test(text));
}

// Public replies may discuss privacy, code or staffing. Only explicit notes,
// leaked identifiers, credentials and local paths are grounds for hiding text.
const privateNote = /^[\s>*#\x60_|-]*(?:(?:内部|私密|私有|私人)(?:备注|说明|注释|批注|记录)[\s*]*[：:]|仅供(?:私聊|内部|单聊)(?:查看|使用|参考)?|(?:internal|private) note\s*:)/i;
const personalPath = /(?:^|[^\w./-])\/(?:Users|Volumes|home)\/[^\s/]+|[A-Za-z]:\\(?:[Uu][Ss][Ee][Rr][Ss]|[Ww][Oo][Rr][Kk])\\/;
const secret = /eyJ[\w-]+\.[\w-]+\.[\w-]+|(?:authorization|(?:set-)?cookie|password|api[_-]?key|token|secret|密码|密钥|令牌)["']?\s*[:=：]\s*["']?(?=[\w.~+/=-]*\d)[\w.~+/=-]{8,}|\bbearer\s+[\w.~+/=-]{12,}|\b(?:sk-|ghp_)[\w-]{6,}/i;
const internalId = /\b(?:group|staff|account|conversation|session|machine|run)[_-]?id["']?\s*[:=：]\s*["']?(?:cm[a-z0-9]{16,}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|(?=[a-z0-9_-]*\d)[a-z0-9_-]{12,})|\bcid[\w-]{5,}|\b(?:sr|sp|cr)_[a-z0-9]{8,}/i;
const email = /(?<![\w.+-])[\w.+-]+[@＠](?:[a-z0-9-]+\.)+[a-z]{2,}(?![a-z0-9-])/gi;
const urlOrMobile = /https?:\/\/[^\s)\]}>"'，。；！？：、\p{Script=Han}]+|(?<!\d)1[3-9]\d{9}(?!\d)/giu;

export function sanitizeGroupChatLine(line: string): string {
    const plain = line.replace(/[\u200b-\u200f\ufeff]/g, '');
    // Exclude links only from detection. The attachment transport still needs
    // relative saved-file IDs for its own origin and per-turn ownership checks.
    const prose = plain
        .replace(/https?:\/\/[^\s)，。；！？\p{Script=Han}]+/giu, '')
        .replace(/\/saved-files\/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}(?=$|[\s)\]，。！？?])/gi, '');
    if (privateNote.test(prose) || secret.test(plain) || internalId.test(prose) || personalPath.test(prose)) return '';
    return plain.replace(email, '[已脱敏]').replace(urlOrMobile, value => value.length === 11 && /^1/.test(value) ? '[已脱敏]' : value);
}
