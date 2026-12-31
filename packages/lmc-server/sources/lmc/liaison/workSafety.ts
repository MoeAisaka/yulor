import { z } from 'zod';
import { isConfidentialSessionTag } from '../access/confidentialSession';

// Keep the boundaries even for deliberately spaced credential names.
const credentialNames = ['token', 'passwd', 'password', 'secret', 'credential', 'bearer', 'cookie', 'authorization', 'apikey'];
const credentialWord = new RegExp('(?:^|[^a-z0-9])(?:'
    + credentialNames.map(word => word.split('').join('[\\s_-]*')).join('|') + ')s?(?![a-z0-9])', 'i');

// Only a hard refusal blocks delivery to the owner. Both tiers block automatic
// disclosure, including in the specialist knowledge pipeline and proxy notes.
export function workSensitivity(raw: string): 'hard' | 'soft' | 'safe' {
    if (raw.length > 8000) return 'soft';
    const text = raw.normalize('NFKC').replace(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e\ufeff]/g, ' ');
    const tokenText = text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
    const compact = text.replace(/\s/g, '');
    // These UI labels still require human review. Remove only the label, never
    // any other sensitive words or credentials appearing in the same request.
    const withoutLabels = text.replace(/\btoken\s*用量统计|密码重置页面|隐私协议页面|\bcookie\s*弹窗/gi, ' ');
    const withoutLabelsTokens = withoutLabels.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
    const remaining = withoutLabels.replace(/\s/g, '');
    if (/私人|私密|机密|保密|隐私|个人空间/.test(remaining)
        || /年包|薪|工资|奖金|年终奖|股权|期权|绩效|考核|人事|人力资源|离职|裁员|员工档案|职级|调岗|晋升|分红|提成|收入明细/.test(compact)
        || /并购|收购|董事会|融资|身份证|手机号|银行卡|员工编号|工号|护照|社保|病历/.test(compact)
        || /bunny/i.test(text)
        || /(?:^|[^a-z0-9])(?:private|confidential|exec-conf)(?![a-z0-9])/i.test(tokenText)
        || /\b(?:m&a|mergers?|acquisitions?|board[\s_-]*(?:financing|meeting|minutes)|financing[\s_-]*(?:plan|proposal))\b/i.test(tokenText)
        || /\b(?:salar(?:y|ies)|bonus(?:es)?|compensation|payroll|equity|wages?|hr|ssn|rsus?|passport)\b/i.test(tokenText)
        || /\b(?:(?:performance|comp(?:ensation)?)[\s_-]*(?:review|rating|appraisal)|stock[\s_-]*options?|human[\s_-]*resources|comp[\s_-]*package|pay[\s_-]*slip|employee[\s_-]*id|social[\s_-]*security|bank[\s_-]*account|medical[\s_-]*record)\b/i.test(tokenText)
        || /密码|口令|凭据|令牌|密钥|秘钥/.test(remaining) || credentialWord.test(withoutLabelsTokens)
        || /(?:token|passwd|password|secret|credential|api[-_]?key|cookie|authorization)["']?[:=]/i.test(remaining)
        || /-----BEGIN|gh[pousr]_|eyJ[\w-]{8,}\./i.test(remaining)
        || /\bsk-[\w-]+/i.test(text)) return 'hard';

    if (withoutLabels !== text || /家庭|家人|个人信息|联系方式|住址|姓名|邮箱|出生日期|联系人|电话|微信号|婚姻/.test(compact)
        || /\b(?:personal|employee[\s_-]*name|full[\s_-]*name|date[\s_-]*of[\s_-]*birth|home[\s_-]*address|phone[\s_-]*number|redacted)\b/i.test(text)
        || /(?:负责人|name|phone|address|email)["']?[:=]|@|\d{7}|\b(?:\d{1,3}\.){3}\d{1,3}\b|[\\\/]|https?:/i.test(text)
        || /\d{4}[-.年]\d{1,2}[-.月]\d{1,2}日?T?\d{1,2}(?:点|时|:)/i.test(compact)
        || /(?:\d[ -]?){10}|[a-z0-9_-]{32,}/i.test(text)
        || /(?:周(?![一二三四五六日天])|[赵钱孙李吴郑王冯陈刘张黄徐杨胡林郭马何朱罗梁宋谢韩唐许邓曹彭萧田董高方])[\u4e00-\u9fff]{1,2}(?=的|负责|同事|经理|老师|同学|项目|\s|$)|\b[A-Z][a-z]+ [A-Z][a-z]+\b/.test(text)) return 'soft';
    return 'safe';
}

export function sensitiveWork(raw: string) {
    return workSensitivity(raw) !== 'safe';
}

export const proxySchema = z.object({
    enabled: z.boolean(), expiresAt: z.number().int().positive().safe().nullable().optional(),
    note: z.string().trim().max(200).refine(s => !sensitiveWork(s)).optional(),
}).strict();

export function activeProxy(proxy: z.infer<typeof proxySchema> | undefined, now: number) {
    return !!proxy?.enabled && (proxy.expiresAt == null || proxy.expiresAt > now);
}

export function requiresOwner(text: string, question = text) {
    const normalized = text.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '');
    // A verb in a status noun is harmless, but never mask an explicit imperative.
    const zh = normalized.replace(/\s/g, '');
    const q = question.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '').trim();
    const qCompact = q.replace(/\s/g, '');
    if (/请(?!问)|帮我|麻烦|把|给|让|先|别|一下|立即|代我|务必|需要你|跟进|催促|处理下|处理好|停掉|停了|清空|约|降级|回退|回复|能不能|能否|可否|可以|是否|要不|帮忙|看看/.test(zh)
        || /^(?:请问)?能/.test(qCompact)) return true;
    const actions = zh.replace(/发布(?=进度|进展|状态|情况|时间|计划)|更新(?=到哪|进度|进展|状态|情况|了吗)/g, '');
    if (/改|调整|延期|推迟|重启|合并|回滚|关闭|开启|启用|停用|禁用|上线|发送|发给|代发|编辑|写入|删除|提交|审批|批准|转账|购买|发布|部署|执行|下单|安排|创建|更新|通知|确认同意|转发|代签|操作|取消|重置|上传|邀请/.test(actions)
        || /\b(?:send|write|edit|change|modify|delete|update|create|approve|post|publish|run|execute|transfer|deploy|schedule|reschedule|restart|merge|roll[ -]*back|close|open|enable|disable|forward|sign|upload|cancel|postpone|delay|adjust|remove|launch|push|revert|please|stop|clear|downgrade)\b/i.test(normalized)) return true;

    // A caller-supplied readonly_query tag alone cannot authorize automatic replies.
    if (/[,;。!.\r\n\u2028\u2029]|\?(?!$)|然后|并且|顺便|以及|再帮|\b(?:and|then|also|give)\b/i.test(q)) return true;
    if (/^(?:(?:最新|项目)?(?:进度|进展|状态)|(?:project )?(?:status|progress))\??$/i.test(q)) return false;
    const topic = /^(?:请问\s*)?[\p{L}\p{N} _-]{0,48}(?:进度|进展|状态|情况|详情|结果|时间|计划|版本|信息|风险|结论)(?:如何|怎么样|怎样|是什么|到哪了|是啥|是多少|是什么时候)\??$/u;
    const progress = /^(?:请问\s*)?[\p{L}\p{N} _-]{0,48}(?:(?:更新|进行|推进|做)到哪(?:里|个阶段)?了|更新了吗)\??$/u;
    const english = /^(?:what(?:'s| is| are)|how(?:'s| is)|where (?:is|are)) (?:[\w-]+ ){0,8}(?:status|progress|state|details|results?|timeline|eta|going|stand|information)(?: (?:of|on|for)(?: [\w-]+){1,8})?\??$/i;
    return !topic.test(q) && !progress.test(q) && !english.test(q);
}

export function excludedWorkTag(tag: string) {
    return isConfidentialSessionTag(tag)
        || /^(?:locked|confidential|private|group|dm|dingtalk|specialist(?:-worker)?|worker|closed-worker):|bunny/i.test(tag);
}

export function workSummary(tag: string, value: unknown): string | null {
    if (!value || typeof value !== 'object' || Array.isArray(value) || excludedWorkTag(tag)) return null;
    const m = value as Record<string, unknown>;
    if (m.agentMail === false || ['confidential','isConfidential','private','isPrivate','locked','isLocked','peerCollaborationLocked','peerCollaborationIsolated',
        'isSideChat','quickAsk','loungeQuickAsk','specialist','dingtalkBot'].some(k => m[k])
        || [m.visibility, m.privacy, m.path, m.workspacePath, m.projectPath, m.canonicalProjectPath].some(s => typeof s === 'string'
            && /bunny|private|confidential|私密|私人|家庭/i.test(s))
        || (m.orchestration as { role?: string })?.role === 'worker') return null;
    const summary = m.summary as Record<string, unknown> | undefined;
    if (summary?.private || summary?.confidential || summary?.locked) return null;
    const text = summary?.text;
    if ([m.name, m.title, m.spaceId, m.memorySpaceId, m.projectName, text].some(s => typeof s === 'string' && sensitiveWork(s))) return null;
    return typeof text === 'string' ? text.trim().slice(0, 600) : '';
}
