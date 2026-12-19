import { parquetMetadata, parquetRead, parquetSchema } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

const MAX_CELL_CHARS = 1000;
const MAX_COLUMNS = 120;
const PAGE_ROWS = 200;
const MAX_DECOMPRESSED_CALL_BYTES = 32 * 1024 * 1024; // 32 MiB actual decompressed bytes cap per read
const MAX_MATERIALIZED_CHARS = 8_000_000;

let cachedBuffer = null;
let cachedMeta = null;
let cachedColumns = [];

function checkParquetMagic(bytes) {
    if (bytes.byteLength < 12) return false;
    const isPar1 = (off) => bytes[off] === 0x50 && bytes[off + 1] === 0x41 && bytes[off + 2] === 0x52 && bytes[off + 3] === 0x31;
    return isPar1(0) && isPar1(bytes.byteLength - 4);
}

function formatCell(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'bigint') return value.toString();
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
    if (value instanceof Uint8Array) {
        const hex = Array.from(value.subarray(0, 12)).map((b) => b.toString(16).padStart(2, '0')).join('');
        return `<${value.byteLength}B 0x${hex}${value.byteLength > 12 ? '…' : ''}>`;
    }
    if (typeof value === 'object') {
        try {
            const json = JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
            return json.length > MAX_CELL_CHARS ? `${json.slice(0, MAX_CELL_CHARS)}…` : json;
        } catch {
            return '[Object]';
        }
    }
    const str = String(value);
    return str.length > MAX_CELL_CHARS ? `${str.slice(0, MAX_CELL_CHARS)}…` : str;
}

function flattenSchema(tree) {
    const out = [];
    function walk(node, prefix) {
        if (!node || !Array.isArray(node.children)) return;
        for (const child of node.children) {
            const el = child.element || {};
            const name = prefix ? `${prefix}.${el.name}` : String(el.name || '');
            const typeName = el.logical_type?.type || el.converted_type || el.type || (child.children?.length ? 'GROUP' : 'UNKNOWN');
            out.push({
                name,
                type: String(typeName),
                repetition: String(el.repetition_type || ''),
                children: child.children?.length || 0,
            });
            if (child.children?.length && out.length < 500) walk(child, name);
        }
    }
    walk(tree, '');
    return out;
}

function toAsyncFile(arrayBuffer) {
    return {
        byteLength: arrayBuffer.byteLength,
        slice(start, end) {
            return arrayBuffer.slice(start, end);
        },
    };
}

function createBoundedCompressors() {
    let usedBytes = 0;
    const wrapped = {};
    for (const [codec, fn] of Object.entries(compressors)) {
        wrapped[codec] = (input, outputLength) => {
            if (typeof outputLength === 'number') {
                if (!Number.isFinite(outputLength) || outputLength < 0 || usedBytes + outputLength > MAX_DECOMPRESSED_CALL_BYTES) {
                    throw new Error(`Parquet ${codec} page exceeds safe 32 MiB decompression budget`);
                }
            }
            const out = fn(input, outputLength);
            const size = out?.byteLength ?? 0;
            usedBytes += size;
            if (usedBytes > MAX_DECOMPRESSED_CALL_BYTES) {
                throw new Error(`Parquet ${codec} decompression exceeded safe 32 MiB budget`);
            }
            return out;
        };
    }
    return wrapped;
}

async function readRowSlice(rowStart, rowEnd) {
    const columns = cachedColumns.slice(0, MAX_COLUMNS);
    const boundedCompressors = createBoundedCompressors();
    let rows = [];
    let truncatedRows = false;
    await parquetRead({
        file: toAsyncFile(cachedBuffer),
        metadata: cachedMeta,
        compressors: boundedCompressors,
        columns,
        rowStart,
        rowEnd,
        onComplete: (data) => {
            let chars = 0;
            const out = [];
            for (const row of data) {
                const formatted = row.map(formatCell);
                for (const cell of formatted) chars += cell.length;
                if (chars > MAX_MATERIALIZED_CHARS) {
                    truncatedRows = true;
                    break;
                }
                out.push(formatted);
            }
            rows = out;
        },
    });
    return { columns, rows, truncatedColumns: cachedColumns.length > MAX_COLUMNS, truncatedRows };
}

self.onmessage = async (event) => {
    const { id, type, buffer, rowGroupIndex = 0, page = 0 } = event.data || {};
    try {
        if (type === 'open') {
            const bytes = new Uint8Array(buffer);
            if (!checkParquetMagic(bytes)) throw new Error('Not a valid Parquet file (missing PAR1 magic)');
            cachedBuffer = buffer;
            cachedMeta = parquetMetadata(buffer);
            const schemaTree = parquetSchema(cachedMeta);
            const schema = flattenSchema(schemaTree);
            cachedColumns = (schemaTree.children || []).map((c) => String(c.element?.name || '')).filter(Boolean);
            const totalRows = Number(cachedMeta.num_rows || 0);
            const rowGroups = (cachedMeta.row_groups || []).map((rg, index) => ({
                index,
                numRows: Number(rg.num_rows || 0),
                totalByteSize: Number(rg.total_byte_size || 0),
            }));
            const initial = totalRows > 0
                ? await readRowSlice(0, Math.min(totalRows, PAGE_ROWS))
                : { columns: cachedColumns.slice(0, MAX_COLUMNS), rows: [], truncatedColumns: false, truncatedRows: false };
            self.postMessage({
                id,
                ok: true,
                result: {
                    totalRows,
                    rowGroups,
                    schema,
                    createdBy: String(cachedMeta.created_by || ''),
                    pageSize: PAGE_ROWS,
                    ...initial,
                },
            });
            return;
        }
        if (type === 'page') {
            if (!cachedBuffer || !cachedMeta) throw new Error('Parquet not loaded');
            const totalRows = Number(cachedMeta.num_rows || 0);
            const rgs = cachedMeta.row_groups || [];
            let rgBase = 0;
            let rgRows = totalRows;
            if (rowGroupIndex >= 0 && rowGroupIndex < rgs.length) {
                for (let i = 0; i < rowGroupIndex; i += 1) rgBase += Number(rgs[i].num_rows || 0);
                rgRows = Number(rgs[rowGroupIndex].num_rows || 0);
            }
            const safePage = Math.max(0, Math.floor(Number(page) || 0));
            const rowStart = Math.min(rgBase + safePage * PAGE_ROWS, rgBase + rgRows);
            const rowEnd = Math.min(rowStart + PAGE_ROWS, rgBase + rgRows);
            const slice = rowEnd > rowStart
                ? await readRowSlice(rowStart, rowEnd)
                : { columns: cachedColumns.slice(0, MAX_COLUMNS), rows: [], truncatedColumns: cachedColumns.length > MAX_COLUMNS, truncatedRows: false };
            self.postMessage({
                id,
                ok: true,
                result: {
                    rowGroupIndex,
                    page: safePage,
                    rowStart,
                    rowEnd,
                    rgRows,
                    ...slice,
                },
            });
            return;
        }
        if (type === 'close') {
            cachedBuffer = null;
            cachedMeta = null;
            cachedColumns = [];
            self.postMessage({ id, ok: true });
            return;
        }
        throw new Error('Unknown Parquet worker command');
    } catch (error) {
        self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
};
