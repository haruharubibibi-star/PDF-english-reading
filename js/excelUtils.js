export const EXCEL_HEADERS = [
  '词条 / 短语',
  '音标',
  '语境中文释义',
  '英文释义',
  '用法与语法拆解',
  '分类',
  '标签',
  '上下文原句',
  '来源与页码',
  '下次复习时间',
];

export const EXCEL_COL_WIDTHS = [
  { wch: 24 }, // 词条 / 短语
  { wch: 18 }, // 音标
  { wch: 28 }, // 语境中文释义
  { wch: 34 }, // 英文释义
  { wch: 44 }, // 用法与语法拆解
  { wch: 12 }, // 分类
  { wch: 18 }, // 标签
  { wch: 50 }, // 上下文原句
  { wch: 30 }, // 来源与页码
  { wch: 14 }, // 下次复习时间
];

export function formatDateYYYYMMDD(timestamp, fallbackNow = Date.now()) {
  const ts = typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : fallbackNow;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function buildExcelFilename(now = Date.now()) {
  return `AI语料库_${formatDateYYYYMMDD(now, now)}.xlsx`;
}

export function formatSourceAndPage(item) {
  const file = String(item?.sourceFile || '').trim();
  if (!file) return '本地收藏';
  const page = Number(item?.sourcePage || item?.location?.pageNumber) || 1;
  return `${file} (第${page}页)`;
}

export function buildExcelRows(items, now = Date.now()) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => ({
    '词条 / 短语': String(item?.term || '').trim(),
    '音标': String(item?.phonetic || '').trim(),
    '语境中文释义': String(item?.zh_meaning || '').trim(),
    '英文释义': String(item?.en_meaning || '').trim(),
    '用法与语法拆解': String(item?.usage_note || '').trim(),
    '分类': String(item?.category || '').trim(),
    '标签': Array.isArray(item?.tags) ? item.tags.filter(Boolean).join('、') : '',
    '上下文原句': String(item?.contextSentence || item?.context || '').trim(),
    '来源与页码': formatSourceAndPage(item),
    '下次复习时间': formatDateYYYYMMDD(item?.srs?.nextReviewAt ?? item?.createdAt, now),
  }));
}

export function createCorpusWorkbook(XLSX, items, now = Date.now()) {
  const rows = buildExcelRows(items, now);
  const worksheet = XLSX.utils.json_to_sheet(rows, { header: EXCEL_HEADERS });
  worksheet['!cols'] = EXCEL_COL_WIDTHS;

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'AI语料库');
  return workbook;
}
