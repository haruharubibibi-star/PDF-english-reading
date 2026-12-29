import * as XLSX from '../vendor/xlsx.min.js';
import { buildExcelFilename, createCorpusWorkbook } from './excelUtils.js';

export function exportCorpusToExcel(items, now = Date.now()) {
  const workbook = createCorpusWorkbook(XLSX, items, now);
  const data = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([data], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

  const filename = buildExcelFilename(now);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  return filename;
}
