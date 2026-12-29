const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc',
  'fig', 'eq', 'no', 'vol', 'pp', 'al', 'eg', 'ie', 'inc', 'ltd',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);

/**
 * 规整 PDF 划词文本：修复断词连字符并折叠多余空白。
 */
export function normalizeSelectionText(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/(\p{L})-\s*\r?\n\s*(\p{L})/gu, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSentenceEndingPeriod(text, index) {
  const ch = text[index];
  if (ch === '!' || ch === '?' || ch === '。' || ch === '！' || ch === '？') {
    return true;
  }
  if (ch !== '.') return false;

  // 小数点或版本号（如 3.14 / v2.0）
  const prevChar = text[index - 1] || '';
  const nextChar = text[index + 1] || '';
  if (/\d/.test(prevChar) && /\d/.test(nextChar)) {
    return false;
  }

  // 常见英文缩写（如 Dr. / Fig. / e.g. / i.e. / U.S.）
  const before = text.slice(Math.max(0, index - 12), index);
  const wordMatch = before.match(/([A-Za-z]+)$/);
  if (wordMatch) {
    const token = wordMatch[1].toLowerCase();
    if (ABBREVIATIONS.has(token)) {
      return false;
    }
    // 单字母缩写如 U.S. / e.g. / A. Smith
    if (token.length === 1 && (before.endsWith(`.${wordMatch[1]}`) || nextChar === '.')) {
      return false;
    }
  }

  // 句号后通常紧跟空白、右引号、右括号或文本结束
  return !nextChar || /[\s"'”’)\]]/.test(nextChar);
}

/**
 * 基于整页拼接文本和选区字符起止偏移量，自动提取选中词/短语所在的完整上下文原句。
 */
export function extractContextSentence(fullText, startOffset, endOffset, maxLength = 480) {
  if (!fullText) return '';
  const len = fullText.length;
  const safeStart = Math.max(0, Math.min(startOffset, len));
  const safeEnd = Math.max(safeStart, Math.min(endOffset, len));

  // 向前寻找句首
  let sentStart = safeStart;
  while (sentStart > 0) {
    const prevIdx = sentStart - 1;
    if (fullText[prevIdx] === '\n' && fullText[prevIdx - 1] === '\n') {
      break;
    }
    if (isSentenceEndingPeriod(fullText, prevIdx)) {
      break;
    }
    sentStart -= 1;
  }

  // 跳过句首多余空白或残留右引号
  while (sentStart < safeStart && /[\s"'”’)\]]/.test(fullText[sentStart])) {
    sentStart += 1;
  }

  // 向后寻找句尾
  let sentEnd = safeEnd;
  while (sentEnd < len) {
    if (fullText[sentEnd] === '\n' && fullText[sentEnd + 1] === '\n') {
      break;
    }
    if (isSentenceEndingPeriod(fullText, sentEnd)) {
      sentEnd += 1;
      // 包含紧跟句末标点的右引号
      while (sentEnd < len && /["'”’)]/.test(fullText[sentEnd])) {
        sentEnd += 1;
      }
      break;
    }
    sentEnd += 1;
  }

  let sentence = normalizeSelectionText(fullText.slice(sentStart, sentEnd));

  // 极端情况（如无标点的表格或超长段落）做优雅截断，确保包含选中词
  if (sentence.length > maxLength) {
    const selected = normalizeSelectionText(fullText.slice(safeStart, safeEnd));
    const idx = sentence.indexOf(selected);
    if (idx !== -1) {
      const half = Math.floor((maxLength - selected.length) / 2);
      const sliceStart = Math.max(0, idx - Math.max(40, half));
      const sliceEnd = Math.min(sentence.length, sliceStart + maxLength);
      const prefix = sliceStart > 0 ? '…' : '';
      const suffix = sliceEnd < sentence.length ? '…' : '';
      sentence = `${prefix}${sentence.slice(sliceStart, sliceEnd).trim()}${suffix}`;
    } else {
      sentence = `${sentence.slice(0, maxLength).trim()}…`;
    }
  }

  return sentence;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 在原句中安全高亮命中的词或短语。
 */
export function highlightTermInSentence(sentence, term) {
  const safeSentence = escapeHtml(sentence || '');
  const cleanTerm = (term || '').trim();
  if (!cleanTerm || !sentence) return safeSentence;

  const escapedPattern = escapeRegExp(escapeHtml(cleanTerm));
  try {
    const regex = new RegExp(`(${escapedPattern})`, 'i');
    return safeSentence.replace(regex, '<mark class="term-mark">$1</mark>');
  } catch {
    return safeSentence;
  }
}

export function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `corpus_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function roundPct(val) {
  return Number(Math.max(0, Math.min(100, val)).toFixed(4));
}

/**
 * 将选区的 clientRects 转换为相对于 PDF 页容器宽高的百分比坐标 [{ left, top, width, height }]，
 * 并自动合并同一行中相邻或重叠的零碎 span 矩形，避免 multiply 叠加出现接缝色差。
 */
export function normalizeHighlightRects(clientRects, containerRect) {
  if (!clientRects || !containerRect || containerRect.width <= 0 || containerRect.height <= 0) {
    return [];
  }

  const raw = [];
  for (const r of clientRects) {
    if (!r || r.width < 1 || r.height < 1) continue;
    const clampedLeft = Math.max(containerRect.left, r.left);
    const clampedTop = Math.max(containerRect.top, r.top);
    const clampedRight = Math.min(containerRect.right, r.right);
    const clampedBottom = Math.min(containerRect.bottom, r.bottom);
    const w = clampedRight - clampedLeft;
    const h = clampedBottom - clampedTop;
    if (w < 1 || h < 1) continue;

    raw.push({
      left: ((clampedLeft - containerRect.left) / containerRect.width) * 100,
      top: ((clampedTop - containerRect.top) / containerRect.height) * 100,
      right: ((clampedRight - containerRect.left) / containerRect.width) * 100,
      bottom: ((clampedBottom - containerRect.top) / containerRect.height) * 100,
    });
  }

  if (raw.length === 0) return [];

  // 按行从上到下、从左到右排序
  raw.sort((a, b) => {
    const lineDiff = a.top - b.top;
    if (Math.abs(lineDiff) > 0.45) return lineDiff;
    return a.left - b.left;
  });

  const merged = [];
  for (const rect of raw) {
    let didMerge = false;
    for (const prev of merged) {
      const overlapY = Math.min(prev.bottom, rect.bottom) - Math.max(prev.top, rect.top);
      const minH = Math.min(prev.bottom - prev.top, rect.bottom - rect.top);
      const sameLine = minH > 0 && overlapY / minH >= 0.55;
      const horizontalGap = rect.left - prev.right;
      const overlapsOrAdjacent = rect.left <= prev.right + 1.2 && rect.right >= prev.left - 1.2;

      if (sameLine && overlapsOrAdjacent && horizontalGap <= 1.2) {
        prev.left = Math.min(prev.left, rect.left);
        prev.top = Math.min(prev.top, rect.top);
        prev.right = Math.max(prev.right, rect.right);
        prev.bottom = Math.max(prev.bottom, rect.bottom);
        didMerge = true;
        break;
      }
    }
    if (!didMerge) {
      merged.push({ ...rect });
    }
  }

  return merged.map((m) => ({
    left: roundPct(m.left),
    top: roundPct(m.top),
    width: roundPct(m.right - m.left),
    height: roundPct(m.bottom - m.top),
  }));
}

