import { describe, expect, it } from 'vitest';
import { decodeMimeWords, parseMail, parseParameters } from './emlPreview';
import { parseEpub } from './epubPreview';
import { parseCalendar, parseContentLine } from './icsPreview';
import { formatCueTime, parseSubtitles } from './subtitlePreview';
import { decodeTextBytes } from './textBytes';
import { parseContacts } from './vcfPreview';
import { zip } from './zipFixture';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const b64 = (data: Uint8Array | string) => Buffer.from(data as string).toString('base64');

describe('parseMail', () => {
    it('decodes RFC 2047 words, including characters split between them', () => {
        expect(decodeMimeWords('=?UTF-8?B?5Lit?= =?UTF-8?Q?=E6=96=87_x?= tail')).toBe('中文 x tail');
        const bytes = Buffer.from('中文');
        expect(decodeMimeWords(`=?utf-8?B?${bytes.subarray(0, 4).toString('base64')}?=\n =?utf-8?B?${bytes.subarray(4).toString('base64')}?=`)).toBe('中文');
        expect(decodeMimeWords('=?GB2312?B?1tDOxA==?=')).toBe('中文');
        expect(decodeMimeWords('plain =? text')).toBe('plain =? text');
    });

    it('walks nested multiparts, inlines sent pictures and lists attachments', () => {
        const mail = parseMail([
            'From: =?UTF-8?B?5byg5LiJ?= <a@example.com>', 'To: b@example.com,', '\tc@example.com', 'Subject: Hi', 'Date: Wed, 01 Jan 2025 10:00:00 +0800', 'Content-Type: multipart/mixed; boundary="outer"', '',
            'preamble', '--outer', 'Content-Type: multipart/related; boundary=rel', '', '--rel', 'Content-Type: multipart/alternative; boundary=alt', '',
            '--alt', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '', 'caf=C3=A9 long=', ' line', '--alt', 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64('<p>é<img src="cid:pic@x"></p>'), '--alt--',
            '--rel', 'Content-Type: image/png', 'Content-ID: <pic@x>', 'Content-Transfer-Encoding: base64', 'Content-Disposition: inline; filename=logo.png', '', b64(PNG), '--rel--',
            '--outer', 'Content-Type: application/pdf', "Content-Disposition: attachment; filename*0*=utf-8''%E6%8A%A5; filename*1*=%E5%91%8A.pdf", 'Content-Transfer-Encoding: base64', '', b64('%PDF'), '--outer--', '',
        ].join('\r\n'));
        expect(mail).toMatchObject({ from: '张三 <a@example.com>', to: 'b@example.com, c@example.com', subject: 'Hi', text: 'café long line' });
        expect(mail.html).toBe(`<p>é<img src="data:image/png;base64,${b64(PNG)}"></p>`);
        expect(mail.attachments.map(item => [item.name, item.mime])).toEqual([['logo.png', 'image/png'], ['报告.pdf', 'application/pdf']]);
        expect(new TextDecoder().decode(mail.attachments[1].bytes)).toBe('%PDF');
    });

    it('keeps 8-bit bodies in their declared encoding', () => {
        const bytes = new Uint8Array([...Buffer.from('Subject: x\nContent-Type: text/plain; charset=gbk\n\n'), 0xd6, 0xd0, 0xce, 0xc4]);
        expect(parseMail(bytes).text).toBe('中文');
        expect(parseMail('Subject: 中文\n\nbody').subject).toBe('中文');
    });

    it('bounds parts and survives a missing end marker', () => {
        const many = `Content-Type: multipart/mixed; boundary=b\n\n${'--b\n\nx\n'.repeat(2000)}`;
        expect(parseMail(many).truncated).toBe(true);
        expect(parseMail('Content-Type: multipart/mixed; boundary=b\n\n--b\n\nlast').text).toBe('last');
        expect(parseParameters('text/plain; name="a;b\\"c"').params.get('name')).toBe('a;b"c');
    });
});

describe('parseEpub', () => {
    const base = {
        'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>',
        'OEBPS/text/c1.xhtml': '<html><head><title/></head><body><svg><image xlink:href="../img/cover.png"/></svg><p>One</p><img src="../img/cover.png"/><img src="https://evil.example/x.png"/><img src="../img/fake.png"/></body></html>',
        'OEBPS/text/c2.xhtml': '<p>Two</p>', 'OEBPS/img/cover.png': PNG, 'OEBPS/img/fake.png': '<script>',
    };
    const opf = (extra: string, spine = '') => `<package><metadata><dc:title>Book</dc:title><dc:creator>A</dc:creator><dc:creator>B</dc:creator></metadata><manifest><item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/c2.xhtml" media-type="application/xhtml+xml"/>${extra}</manifest><spine ${spine}><itemref idref="c1"/><itemref idref="c2"/><itemref idref="gone"/></spine></package>`;

    it('reads an EPUB 3 table of contents and inlines only its own pictures', async () => {
        const book = await parseEpub(zip({ ...base, 'OEBPS/book.opf': opf('<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>'), 'OEBPS/nav.xhtml': '<nav epub:type="toc"><ol><li><a href="text/c1.xhtml">First</a><ol><li><a href="text/c2.xhtml#s">Second</a></li></ol></li></ol></nav><nav epub:type="landmarks"><ol><li><a href="text/c1.xhtml">no</a></li></ol></nav>' }));
        expect(book).toMatchObject({ title: 'Book', author: 'A, B', spine: ['OEBPS/text/c1.xhtml', 'OEBPS/text/c2.xhtml'], toc: [{ title: 'First', depth: 0 }, { title: 'Second', depth: 1, path: 'OEBPS/text/c2.xhtml' }] });
        const html = await book.readChapter('OEBPS/text/c1.xhtml');
        expect(html.match(/src="data:image\/png;base64/g)).toHaveLength(2);
        expect(html).not.toContain('evil.example');
        expect(html).toContain('<title></title>');
        await expect(book.readChapter('OEBPS/img/fake.png')).rejects.toThrow();
    });

    it('reads an EPUB 2 NCX, and numbers chapters when there is no contents at all', async () => {
        const ncx = '<ncx><navMap><navPoint><navLabel><text>One</text></navLabel><content src="text/c1.xhtml"/><navPoint><navLabel><text>Sub</text></navLabel><content src="text/c2.xhtml"/></navPoint></navPoint></navMap></ncx>';
        expect((await parseEpub(zip({ ...base, 'OEBPS/book.opf': opf('<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>', 'toc="ncx"'), 'OEBPS/toc.ncx': ncx }))).toc.map(item => [item.title, item.depth])).toEqual([['One', 0], ['Sub', 1]]);
        expect((await parseEpub(zip({ ...base, 'OEBPS/book.opf': opf('') }))).toc.map(item => item.title)).toEqual(['1', '2']);
        await expect(parseEpub(zip({ a: 'b' }))).rejects.toThrow(/container/);
    });
});

describe('parseCalendar', () => {
    it('reads events and tasks, unfolding and unescaping, and skips alarms', () => {
        const calendar = parseCalendar(['BEGIN:VCALENDAR', 'X-WR-CALNAME:Team', 'BEGIN:VEVENT', 'SUMMARY:Plan\\, part 1', 'DTSTART;TZID=Asia/Shanghai:20250102T090000', 'DTEND;TZID=Asia/Shanghai:20250102T100000', 'LOCATION:Room\\; 1',
            'ORGANIZER;CN="Li, Lei":mailto:l@example.com', 'ATTENDEE;CN=Han;PARTSTAT=ACCEPTED:mailto:h@example.com', 'RRULE:FREQ=WEEKLY', 'DESCRIPTION:line one\\nline', '  two', 'BEGIN:VALARM', 'DESCRIPTION:alarm', 'END:VALARM', 'URL:javascript:alert(1)', 'END:VEVENT',
            'BEGIN:VTODO', 'SUMMARY:Ship', 'DUE;VALUE=DATE:20250105', 'STATUS:COMPLETED', 'END:VTODO', 'END:VCALENDAR'].join('\r\n'))!;
        expect(calendar.name).toBe('Team');
        expect(calendar.items[0]).toEqual({
            type: 'event', summary: 'Plan, part 1', location: 'Room; 1', recurrence: 'FREQ=WEEKLY', description: 'line one\nline two', url: undefined,
            start: { year: 2025, month: 1, day: 2, hour: 9, minute: 0, dateOnly: false, zone: 'Asia/Shanghai' }, end: { year: 2025, month: 1, day: 2, hour: 10, minute: 0, dateOnly: false, zone: 'Asia/Shanghai' },
            organizer: { name: 'Li, Lei', email: 'l@example.com' }, attendees: [{ name: 'Han', email: 'h@example.com', status: 'ACCEPTED' }],
        });
        expect(calendar.items[1]).toMatchObject({ type: 'todo', due: { dateOnly: true, day: 5 }, status: 'COMPLETED' });
        expect(parseCalendar('hello')).toBeNull();
        expect(parseContentLine('X;A="b:c";D=e:v:w')).toEqual({ name: 'X', params: { A: 'b:c', D: 'e' }, value: 'v:w' });
    });
});

describe('parseContacts', () => {
    it('reads vCard 2.1, 3.0 and 4.0', () => {
        const { contacts } = parseContacts(['BEGIN:VCARD', 'VERSION:2.1', 'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=E5=BC=A0;=E4=', '=B8=89', 'TEL;CELL;PREF:123', 'END:VCARD',
            'BEGIN:VCARD', 'VERSION:3.0', 'FN:Ann Lee', 'ORG:Acme;R&D', 'TITLE:Lead', 'item1.EMAIL;TYPE=INTERNET,WORK:a@example.com', 'ADR;TYPE=HOME:;;1 Road;City;;100;Land', 'URL:https://example.com', 'URL:javascript:1', 'NOTE:a\\nb', `PHOTO;ENCODING=b;TYPE=PNG:${b64(PNG)}`, 'END:VCARD',
            'BEGIN:VCARD', 'VERSION:4.0', 'N:Smith;Jo;;;', 'TEL;VALUE=uri;TYPE="voice,home":tel:+1-555', `PHOTO:data:image/svg+xml;base64,${b64('<svg/>')}`, 'END:VCARD'].join('\n'));
        expect(contacts[0]).toMatchObject({ name: '张三', phones: [{ value: '123', types: ['cell'] }] });
        expect(contacts[1]).toMatchObject({ name: 'Ann Lee', organization: 'Acme · R&D', title: 'Lead', emails: [{ value: 'a@example.com', types: ['work'] }], addresses: [{ value: '1 Road, City, 100, Land' }], urls: ['https://example.com/'], note: 'a\nb', photo: { mime: 'image/png' } });
        expect(contacts[2]).toMatchObject({ name: 'Jo Smith', phones: [{ value: '+1-555', types: ['home'] }] });
        expect(contacts[2].photo).toBeUndefined();
    });
});

describe('parseSubtitles', () => {
    it('reads SRT, also without blank lines between cues', () => {
        expect(parseSubtitles('\uFEFF1\r\n00:00:01,500 --> 00:00:02,000\r\n<i>Hi</i>\r\nthere\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nA\r\n3\r\n00:00:05,000 --> 00:00:06,000\r\nB').cues)
            .toEqual([{ start: 1500, end: 2000, text: 'Hi\nthere' }, { start: 3000, end: 4000, text: 'A' }, { start: 5000, end: 6000, text: 'B' }]);
    });
    it('reads WebVTT with notes, styles, settings and voices', () => {
        expect(parseSubtitles('WEBVTT\n\nNOTE skip\nthis\n\nSTYLE\n::cue{}\n\nid\n00:01.000 --> 00:02.000 align:start\n<v Ann>Hi &amp; bye</v>').cues).toEqual([{ start: 1000, end: 2000, text: 'Hi & bye', speaker: 'Ann' }]);
    });
    it('reads ASS dialogue, dropping overrides and drawings', () => {
        const ass = '[Script Info]\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:05.00,0:00:06.50,Title,Bob,0,0,0,,{\\b1}Hello,{\\i1} you\\Nthere\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,first\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\p1}m 0 0 l 1 1\nComment: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,no';
        expect(parseSubtitles(ass).cues).toEqual([{ start: 1000, end: 2000, text: 'first' }, { start: 5000, end: 6500, text: 'Hello, you\nthere', speaker: 'Bob', style: 'Title' }]);
        expect(formatCueTime(3_723_045)).toBe('01:02:03.045');
    });
});

describe('decodeTextBytes', () => {
    it('recognises UTF-8, UTF-16 and GB18030, and forgives one bad byte', () => {
        expect(decodeTextBytes(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]))).toBe('中文');
        expect(decodeTextBytes(new Uint8Array([0xff, 0xfe, 0x2d, 0x4e]))).toBe('中');
        expect(decodeTextBytes(new Uint8Array([...Buffer.from('中文字幕'), 0xff]))).toBe('中文字幕\uFFFD');
    });
});

describe('hostile side files', () => {
    it('are read in linear time', () => {
        const started = Date.now();
        parseContacts(`BEGIN:VCARD\nN:${'a'.repeat(500_000)}\\\nORG:${'\\;'.repeat(300_000)}\nEND:VCARD`);
        parseMail(`Content-Type: a; ${'"\\'.repeat(300_000)}\nSubject: ${'=?a?b?'.repeat(200_000)}\n\nx`);
        parseMail(`Content-Type: multipart/mixed; boundary=b\n\n${'\n--'.repeat(400_000)}`);
        parseSubtitles(`1\n00:00:01,000 --> 00:00:02,000\n${'<v '.repeat(200_000)}`);
        parseSubtitles(`[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,D,,0,0,0,,${'{\\\\'.repeat(200_000)}`);
        parseCalendar(`BEGIN:VCALENDAR\nBEGIN:VEVENT\n${'"'.repeat(300_000)}:x\nEND:VEVENT\nEND:VCALENDAR`);
        expect(Date.now() - started).toBeLessThan(4000);
    });
});
