import { describe, expect, it } from 'vitest';
import { formatExcelNumber } from './excelFormat';

const custom = (raw: string, code: string, date1904 = false) => formatExcelNumber(raw, 164, { codes: new Map([[164, code]]), date1904 });
const builtIn = (raw: string, id: number) => formatExcelNumber(raw, id, { codes: new Map(), date1904: false });

describe('formatExcelNumber', () => {
    it.each([
        ['45658.5', 14, '2025-01-01'], ['45658.5', 22, '2025-01-01 12:00'], ['0.75', 18, '6:00 PM'], ['0.5', 20, '12:00'],
        ['1.5', 46, '36:00:00'], ['1234567', 3, '1,234,567'], ['-1234.5', 4, '-1,234.50'], ['-1234.5', 39, '(1,234.50)'],
        ['0.256', 9, '26%'], ['0.2561', 10, '25.61%'], ['12345', 11, '1.23E+04'], ['1.005', 2, '1.01'], ['-0.001', 2, '0.00'],
        ['123456789012345678', 0, '123456789012345678'], ['1E-3', 0, '0.001'],
        ['1', 14, '1900-01-01'], ['59', 14, '1900-02-28'], ['61', 14, '1900-03-01'],
    ])('formats %s with built-in %i as %s', (raw, id, expected) => {
        expect(builtIn(raw, id)).toBe(expected);
    });

    it.each([
        ['45658', 'yyyy"年"m"月"d"日"', '2025年1月1日'], ['45658', 'ddd, mmm d, yyyy', 'Wed, Jan 1, 2025'], ['45658.5069', 'hh:mm:ss', '12:09:56'],
        ['1234.5', '[$¥-804]#,##0.00', '¥1,234.50'], ['1234.5', '#,##0.00\\ "元"', '1,234.50 元'], ['1500000', '0.0,,"M"', '1.5M'],
        ['7', '000', '007'], ['0.5', '#.##', '.5'], ['-5', '0;[Red]-0', '-5'], ['0', '0;-0;"-"', '-'],
        ['150', '[>=100]"high";"low"', 'high'], ['50', '[>=100]"high";"low"', 'low'],
    ])('formats %s with %s as %s', (raw, code, expected) => {
        expect(custom(raw, code)).toBe(expected);
    });

    it('falls back to the plain value rather than showing a wrong one', () => {
        expect(custom('13800138000', '000-0000-0000')).toBe('13800138000');
        expect(custom('-5', 'yyyy-mm-dd')).toBe('-5');
        expect(builtIn('0.5', 12)).toBe('0.5');
        expect(builtIn('n/a', 14)).toBe('n/a');
    });
});
