/** For administrators: write, publish, withdraw or delete issues, and see who has read them. */
import * as React from 'react';
import { Image, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { uiDangerSolid, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { deleteBriefingIssue, patchBriefingIssue, uploadBriefingAsset, upsertBriefingIssue, type BriefingIssue, type BriefingIssueStatus, type BriefingKpi } from '@/sync/apiBriefings';
import { BRIEFING_IMAGE_MIMES, briefingForm, briefingFormInput, briefingImageProblem, formatIssueNumber, type BriefingForm, type BriefingFormProblem } from '@/utils/lmc/briefingsViewModel';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import { loadBriefings, useBriefings } from './briefingsStore';
import { LoungeButton } from './loungeControls';
import { isWeb, isZh, useBriefingImage, useLoungePalette, webStyle } from './loungeTheme';

const MAX_KPIS = 6;

function problemText(problem: BriefingFormProblem, zh: boolean): string {
    const text: Record<BriefingFormProblem, [string, string]> = {
        issueNumber: ['请填写期号', 'Add an issue number'],
        periodLabel: ['请填写日期或周期', 'Add a date or period'],
        title: ['请填写标题', 'Add a title'],
        kpis: ['每项关键数据都需要名称和数值', 'Every key figure needs a name and a value'],
        sections: ['版块内容不是有效的 JSON，请检查格式', 'The sections are not valid JSON'],
    };
    return text[problem][zh ? 0 : 1];
}

export const BriefingPublisherDialog = React.memo(function BriefingPublisherDialog({ onClose }: { onClose?: () => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const { width } = useWindowDimensions();
    const wide = width >= 860;
    const { overview } = useBriefings();
    const issues = overview?.issues ?? [];
    const [form, setForm] = React.useState<BriefingForm>(() => briefingForm(issues[0] ?? null));
    const [busy, setBusy] = React.useState<string | null>(null);
    const [error, setError] = React.useState('');
    const [confirmingDelete, setConfirmingDelete] = React.useState(false);
    const current = issues.find((issue) => issue.id === form.id) ?? null;
    const saved = React.useMemo(() => JSON.stringify(briefingForm(current)), [current]);
    const dirty = JSON.stringify(form) !== saved;

    const patch = (next: Partial<BriefingForm>) => { setForm((value) => ({ ...value, ...next })); setError(''); setConfirmingDelete(false); };
    const select = (issue: BriefingIssue | null) => { setForm(briefingForm(issue)); setError(''); setConfirmingDelete(false); };
    const run = async (key: string, action: () => Promise<void>) => {
        if (busy) return;
        setBusy(key);
        setError('');
        try { await action(); } catch (failure) { setError(failure instanceof Error ? failure.message : zh ? '操作失败，请重试' : 'That did not work. Try again.'); } finally { setBusy(null); }
    };
    const save = (status: BriefingIssueStatus) => {
        const result = briefingFormInput(form, status);
        if ('problem' in result) { setError(problemText(result.problem, zh)); return; }
        void run(status, async () => {
            const { id, ...fields } = result.input;
            const { issue } = id ? await patchBriefingIssue(id, fields) : await upsertBriefingIssue(result.input);
            await loadBriefings(true);
            setForm(briefingForm(issue));
            showToast(status === 'published' ? (zh ? '已发布' : 'Published') : (zh ? '草稿已保存' : 'Draft saved'), 'success');
        });
    };
    const remove = () => {
        if (!form.id) return;
        if (!confirmingDelete) { setConfirmingDelete(true); return; }
        const id = form.id;
        void run('delete', async () => {
            await deleteBriefingIssue(id);
            await loadBriefings(true);
            select(null);
            showToast(zh ? '已删除' : 'Deleted', 'info');
        });
    };
    const setKpi = (index: number, next: Partial<BriefingKpi>) => patch({ kpis: form.kpis.map((kpi, at) => (at === index ? { ...kpi, ...next } : kpi)) });

    const list = (
        <View style={{ width: wide ? 264 : undefined, borderRightWidth: wide ? 1 : 0, borderBottomWidth: wide ? 0 : 1, borderColor: c.line }}>
            <ScrollView horizontal={!wide} contentContainerStyle={{ padding: 14, gap: 6 }}>
                <LoungeButton testID="publisher-new" kind="outline" size={38} icon="add" label={zh ? '新建一期' : 'New issue'} onPress={() => select(null)} />
                {issues.map((issue) => {
                    const active = issue.id === form.id;
                    return (
                        <Pressable key={issue.id} testID={`publisher-issue-${issue.id}`} accessibilityRole="button" accessibilityState={{ selected: active }} onPress={() => select(issue)}
                            style={{ borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, gap: 2, maxWidth: wide ? undefined : 220, backgroundColor: active ? c.soft : 'transparent' }}>
                            <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: c.ink, ...Typography.default('semiBold') }}>{issue.title}</Text>
                            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{formatIssueNumber(issue.issueNumber)} · {issue.status === 'draft' ? (zh ? '草稿' : 'Draft') : zh ? `${issue.readCount ?? 0} 人已读` : `${issue.readCount ?? 0} read`}</Text>
                        </Pressable>
                    );
                })}
                {wide && current ? <Readers issue={current} /> : null}
            </ScrollView>
        </View>
    );

    return (
        <UtilityDialog testID="briefing-publisher" title={zh ? '发布与管理' : 'Publish and manage'} onClose={onClose} maxWidth={1080}>
            <View style={{ flex: 1, minHeight: 0, flexDirection: wide ? 'row' : 'column' }}>
                {list}
                <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
                    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: wide ? 24 : 16, gap: 22 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 22 }}>
                            <ImageField testID="publisher-cover" label={zh ? '封面' : 'Cover'} hint={zh ? '可不传，默认取整刊顶部' : 'Optional. The top of the page is used otherwise.'} file={form.coverImageFile} disabled={busy !== null} onChange={(file) => patch({ coverImageFile: file })} onError={setError} />
                            <ImageField testID="publisher-full" label={zh ? '整刊长图' : 'Full page'} hint={zh ? 'PNG、JPG 或 WebP，最大 12 MB' : 'PNG, JPG or WebP, up to 12 MB'} file={form.fullImageFile} disabled={busy !== null} onChange={(file) => patch({ fullImageFile: file })} onError={setError} />
                            <View style={{ flexGrow: 1, flexBasis: 260, minWidth: 0, gap: 14 }}>
                                <View style={{ flexDirection: 'row', gap: 12 }}>
                                    <Field testID="publisher-number" label={zh ? '期号' : 'Number'} value={form.issueNumber} onChange={(issueNumber) => patch({ issueNumber })} max={24} placeholder="NO. 1" />
                                    <Field testID="publisher-period" label={zh ? '日期或周期' : 'Period'} value={form.periodLabel} onChange={(periodLabel) => patch({ periodLabel })} max={32} placeholder={zh ? '第 1 周' : 'Week 1'} />
                                </View>
                                <Field testID="publisher-title" label={zh ? '标题' : 'Title'} value={form.title} onChange={(title) => patch({ title })} max={90} />
                                <Field testID="publisher-subtitle" label={zh ? '副标题' : 'Subtitle'} value={form.subtitle} onChange={(subtitle) => patch({ subtitle })} max={160} />
                                <View style={{ flexDirection: 'row', gap: 12 }}>
                                    <Field testID="publisher-kicker" label={zh ? '刊物名' : 'Publication'} value={form.kicker} onChange={(kicker) => patch({ kicker })} max={48} />
                                    <Field testID="publisher-edition" label={zh ? '版次' : 'Edition'} value={form.editionTag} onChange={(editionTag) => patch({ editionTag })} max={32} />
                                </View>
                            </View>
                        </View>
                        <View style={{ gap: 10 }}>
                            <Label text={zh ? '关键数据' : 'Key figures'} />
                            {form.kpis.map((kpi, index) => (
                                <View key={index} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                    <Input label={zh ? '名称' : 'Name'} value={kpi.label} onChange={(label) => setKpi(index, { label })} max={40} flex={2} />
                                    <Input label={zh ? '数值' : 'Value'} value={kpi.value} onChange={(value) => setKpi(index, { value })} max={24} flex={1} />
                                    <Input label={zh ? '单位' : 'Unit'} value={kpi.unit ?? ''} onChange={(unit) => setKpi(index, { unit })} max={16} flex={1} />
                                    {wide ? <Input label={zh ? '说明' : 'Note'} value={kpi.sub ?? ''} onChange={(sub) => setKpi(index, { sub })} max={64} flex={3} /> : null}
                                    <Pressable accessibilityRole="button" accessibilityLabel={zh ? '删除这项数据' : 'Remove figure'} onPress={() => patch({ kpis: form.kpis.filter((_, at) => at !== index) })} style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}>
                                        <Ionicons name="close" size={16} color={c.sub} />
                                    </Pressable>
                                </View>
                            ))}
                            {form.kpis.length < MAX_KPIS ? <LoungeButton testID="publisher-add-kpi" size={36} icon="add" label={zh ? '添加数据' : 'Add figure'} onPress={() => patch({ kpis: [...form.kpis, { label: '', value: '' }] })} style={{ alignSelf: 'flex-start', marginLeft: -12 }} /> : null}
                        </View>
                        <View style={{ gap: 8 }}>
                            <Label text={zh ? '推荐提问，每行一条，最多 6 条' : 'Suggested questions, one per line, up to 6'} />
                            <Input testID="publisher-prompts" label={zh ? '推荐提问' : 'Suggested questions'} value={form.askPrompts} onChange={(askPrompts) => patch({ askPrompts })} max={800} lines={3} />
                        </View>
                        <View style={{ gap: 8 }}>
                            <Label text={zh ? '产线、数字员工、提效案例和团队数据（JSON）' : 'Production line, staff, highlights and adoption (JSON)'} />
                            <Input testID="publisher-sections" label={zh ? '版块内容' : 'Sections'} value={form.sections} onChange={(sections) => patch({ sections })} max={200_000} lines={9} mono />
                        </View>
                        {!wide && current ? <Readers issue={current} /> : null}
                    </ScrollView>
                    <View style={{ minHeight: 64, borderTopWidth: 1, borderTopColor: c.line, paddingHorizontal: wide ? 24 : 16, paddingVertical: 10, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                        {form.id ? <DeleteButton confirming={confirmingDelete} busy={busy === 'delete'} disabled={busy !== null} onPress={remove} /> : null}
                        <Text testID="publisher-error" accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 20, color: error ? uiTones(c.theme).danger.fg : c.mute }}>{error || (dirty ? (zh ? '有未保存的修改' : 'Unsaved changes') : '')}</Text>
                        <LoungeButton testID="publisher-draft" kind="outline" label={current?.status === 'published' ? (zh ? '撤回为草稿' : 'Withdraw to draft') : (zh ? '存为草稿' : 'Save draft')} busy={busy === 'draft'} disabled={busy !== null && busy !== 'draft'} onPress={() => save('draft')} />
                        <LoungeButton testID="publisher-publish" kind="primary" label={current?.status === 'published' ? (zh ? '保存修改' : 'Save changes') : (zh ? '发布' : 'Publish')} busy={busy === 'published'} disabled={busy !== null && busy !== 'published'} onPress={() => save('published')} />
                    </View>
                </View>
            </View>
        </UtilityDialog>
    );
});

function DeleteButton({ confirming, busy, disabled, onPress }: { confirming: boolean; busy: boolean; disabled: boolean; onPress: () => void }) {
    const c = useLoungePalette();
    const solid = uiDangerSolid(c.theme);
    const ink = confirming ? solid.fg : uiTones(c.theme).danger.fg;
    const label = confirming ? (isZh() ? '确认删除，无法恢复' : 'Delete for good') : (isZh() ? '删除' : 'Delete');
    return (
        <Pressable testID="publisher-delete" accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
            style={{ height: 40, borderRadius: 20, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: confirming ? solid.bg : 'transparent' }}>
            <BusySlot busy={busy} color={ink}><Text style={{ fontSize: 14, lineHeight: 20, color: ink }}>{label}</Text></BusySlot>
        </Pressable>
    );
}

function Readers({ issue }: { issue: BriefingIssue }) {
    const c = useLoungePalette();
    const zh = isZh();
    const readers = issue.readers ?? [];
    return (
        <View testID="publisher-readers" style={{ marginTop: 14, paddingTop: 16, paddingHorizontal: 12, gap: 12, borderTopWidth: 1, borderTopColor: c.line }}>
            <Label text={zh ? `谁读过本期（${readers.length}）` : `Readers (${readers.length})`} />
            {readers.length === 0 ? <Text style={{ fontSize: 13, lineHeight: 20, color: c.mute }}>{zh ? '还没有人打开过' : 'Nobody has opened it yet'}</Text> : null}
            {readers.map((reader) => (
                <View key={reader.accountId}>
                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 20, color: c.ink }}>{reader.displayName}</Text>
                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{new Date(reader.readAt).toLocaleString(zh ? 'zh-CN' : 'en', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {zh ? `打开 ${reader.openCount} 次` : `opened ${reader.openCount}×`}</Text>
                </View>
            ))}
        </View>
    );
}

function Label({ text }: { text: string }) {
    const c = useLoungePalette();
    return <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub, ...Typography.default('semiBold') }}>{text}</Text>;
}

function Input({ label, value, onChange, max, flex, lines, mono, testID, placeholder }: { label: string; value: string; onChange: (value: string) => void; max: number; flex?: number; lines?: number; mono?: boolean; testID?: string; placeholder?: string }) {
    const c = useLoungePalette();
    return (
        <TextInput testID={testID} accessibilityLabel={label} placeholder={placeholder ?? (flex ? label : undefined)} placeholderTextColor={c.mute} value={value} onChangeText={onChange} maxLength={max} multiline={Boolean(lines)} numberOfLines={lines}
            style={[{ flex, minWidth: 0, width: flex ? undefined : '100%', minHeight: lines ? lines * 22 + 20 : 40, borderRadius: 10, borderWidth: 1, borderColor: c.line, paddingHorizontal: 12, paddingVertical: lines ? 10 : 0, fontSize: mono ? 12 : 14, lineHeight: lines ? (mono ? 18 : 22) : undefined, color: c.ink, backgroundColor: c.paper, textAlignVertical: lines ? 'top' : 'center', ...(mono ? Typography.mono() : Typography.default()) }, webStyle({ outlineColor: c.sub })]} />
    );
}

function Field({ label, ...input }: { label: string; value: string; onChange: (value: string) => void; max: number; testID: string; placeholder?: string }) {
    return <View style={{ flex: 1, minWidth: 0, gap: 6 }}><Label text={label} /><Input label={label} {...input} /></View>;
}

function ImageField({ label, hint, file, disabled, onChange, onError, testID }: { label: string; hint: string; file: string | null; disabled: boolean; onChange: (file: string | null) => void; onError: (message: string) => void; testID: string }) {
    const c = useLoungePalette();
    const zh = isZh();
    const [uploading, setUploading] = React.useState(false);
    const image = useBriefingImage(file ? `/v1/lmc/briefings/assets/${file}` : null);
    const pick = () => {
        if (!isWeb) { onError(zh ? '请在网页版上传图片' : 'Upload pictures from the web app'); return; }
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = BRIEFING_IMAGE_MIMES.join(',');
        input.onchange = () => {
            const picked = input.files?.[0];
            if (!picked) return;
            const problem = briefingImageProblem(picked);
            if (problem) { onError(problem === 'type' ? (zh ? '仅支持 PNG、JPG 或 WebP' : 'Use a PNG, JPG or WebP') : (zh ? '图片不能超过 12 MB' : 'Pictures can be up to 12 MB')); return; }
            setUploading(true);
            const reader = new FileReader();
            const fail = (failure?: unknown) => onError(failure instanceof Error ? failure.message : zh ? '上传失败，请重试' : 'Upload failed. Try again.');
            reader.onerror = () => { setUploading(false); fail(); };
            reader.onload = () => { void uploadBriefingAsset(String(reader.result)).then(({ filename }) => onChange(filename), fail).finally(() => setUploading(false)); };
            reader.readAsDataURL(picked);
        };
        input.click();
    };
    const boxWidth = 126;
    return (
        <View style={{ width: boxWidth, gap: 6 }}>
            <Label text={label} />
            <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={file ? (zh ? `更换${label}` : `Replace ${label}`) : (zh ? `上传${label}` : `Upload ${label}`)} disabled={disabled || uploading} onPress={pick}
                style={{ width: boxWidth, height: 168, borderRadius: 6, overflow: 'hidden', borderWidth: 1, borderStyle: file ? 'solid' : 'dashed', borderColor: file ? c.line : c.mute, alignItems: 'center', justifyContent: image.src && !uploading ? 'flex-start' : 'center', gap: 6, backgroundColor: c.soft }}>
                {image.src && !uploading
                    ? <Image source={{ uri: image.src }} style={{ width: boxWidth, height: Math.max(168, Math.round((boxWidth * image.height) / image.width)) }} />
                    : <BusySlot busy={uploading || image.state === 'loading'} color={c.sub} gap={6}>
                        <Ionicons name="cloud-upload-outline" size={18} color={c.sub} />
                        <Text style={{ fontSize: 13, lineHeight: 18, color: c.sub }}>{zh ? '上传图片' : 'Upload'}</Text>
                    </BusySlot>}
            </Pressable>
            {file ? (
                <Pressable testID={`${testID}-remove`} accessibilityRole="button" disabled={disabled} onPress={() => onChange(null)} style={{ alignSelf: 'flex-start', borderRadius: 6, paddingVertical: 3 }}>
                    <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{zh ? '移除图片' : 'Remove'}</Text>
                </Pressable>
            ) : <Text style={{ fontSize: 12, lineHeight: 17, color: c.mute }}>{hint}</Text>}
        </View>
    );
}
