import { CATEGORIES } from './constants.js';
import { createInitialSrs } from './srs.js';
import { generateId } from './textUtils.js';

function normalizeKeyPart(str) {
  return String(str || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function getSemanticDedupeKey(item) {
  const termKey = normalizeKeyPart(item?.term);
  const ctxKey = normalizeKeyPart(item?.contextSentence || item?.context);
  return `${termKey}||${ctxKey}`;
}

function normalizeLocation(loc) {
  if (!loc || typeof loc !== 'object') return null;
  const pdfFingerprint = String(loc.pdfFingerprint || '').trim();
  const pageNumber = Number(loc.pageNumber);
  const rects = Array.isArray(loc.rects)
    ? loc.rects
        .filter(
          (r) =>
            r &&
            Number.isFinite(Number(r.left)) &&
            Number.isFinite(Number(r.top)) &&
            Number.isFinite(Number(r.width)) &&
            Number.isFinite(Number(r.height))
        )
        .map((r) => ({
          left: Number(r.left),
          top: Number(r.top),
          width: Number(r.width),
          height: Number(r.height),
        }))
    : [];

  if (!pdfFingerprint || !Number.isFinite(pageNumber) || pageNumber < 1 || rects.length === 0) {
    return null;
  }
  return { pdfFingerprint, pageNumber, rects };
}

export function normalizeImportedItem(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const term = String(raw.term || '').trim();
  if (!term) return null;

  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
      ? raw.createdAt
      : now;
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? raw.updatedAt
      : createdAt;

  let category = String(raw.category || '').trim();
  if (!CATEGORIES.includes(category)) {
    category = CATEGORIES.find((c) => category.includes(c)) || '核心词汇';
  }

  let tags = [];
  if (Array.isArray(raw.tags)) {
    tags = Array.from(
      new Set(raw.tags.map((t) => String(t || '').trim()).filter(Boolean))
    );
  } else if (typeof raw.tags === 'string' && raw.tags.trim()) {
    tags = Array.from(
      new Set(
        raw.tags
          .split(/[,，、;；]/)
          .map((t) => t.trim())
          .filter(Boolean)
      )
    );
  }

  const baseSrs = createInitialSrs(createdAt);
  const srs =
    raw.srs && typeof raw.srs === 'object'
      ? {
          ...baseSrs,
          ...raw.srs,
          stage: Math.max(0, Number(raw.srs.stage) || 0),
          intervalDays: Math.max(0, Number(raw.srs.intervalDays) || 0),
          easeFactor: Math.max(1.3, Number(raw.srs.easeFactor) || baseSrs.easeFactor),
          reviewCount: Math.max(0, Number(raw.srs.reviewCount) || 0),
          lapseCount: Math.max(0, Number(raw.srs.lapseCount) || 0),
          nextReviewAt:
            typeof raw.srs.nextReviewAt === 'number' && Number.isFinite(raw.srs.nextReviewAt)
              ? raw.srs.nextReviewAt
              : baseSrs.nextReviewAt,
        }
      : baseSrs;

  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateId(),
    term,
    phonetic: String(raw.phonetic || '').trim(),
    zh_meaning: String(raw.zh_meaning || '').trim() || '（暂无中文释义）',
    en_meaning: String(raw.en_meaning || '').trim(),
    usage_note: String(raw.usage_note || '').trim(),
    category,
    tags,
    contextSentence: String(raw.contextSentence || raw.context || '').trim(),
    sourceFile: String(raw.sourceFile || '').trim(),
    sourcePage: Math.max(1, Number(raw.sourcePage || raw.location?.pageNumber) || 1),
    location: normalizeLocation(raw.location),
    createdAt,
    updatedAt,
    srs,
  };
}

/**
 * 解析并校验导入的 JSON 备份文本。
 * 同时兼容系统导出的 { items: [...] } 对象结构以及纯数组 [...] 结构。
 */
export function parseImportJsonText(rawText, now = Date.now()) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('所选 JSON 文件为空，请检查备份文件。');
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('JSON 文件格式无效：无法解析，请确认选择了正确的语料备份文件。');
  }

  let rawList = null;
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.items)) {
    rawList = parsed.items;
  }

  if (!rawList) {
    throw new Error('备份文件结构不正确：未找到有效的 items 语料数组。');
  }

  if (rawList.length === 0) {
    throw new Error('该备份文件中没有包含任何语料记录。');
  }

  const validItems = [];
  let invalidCount = 0;
  for (const entry of rawList) {
    const normalized = normalizeImportedItem(entry, now);
    if (normalized) {
      validItems.push(normalized);
    } else {
      invalidCount += 1;
    }
  }

  if (validItems.length === 0) {
    throw new Error('备份文件中未检测到有效的语料条目（缺少必需的 term 字段）。');
  }

  return { validItems, invalidCount };
}

/**
 * 智能合并去重策略：
 * - 按 id 或 (term + contextSentence) 识别重复项
 * - 已存在且导入项 updatedAt 更新（或补充了原条目缺失的高亮 location）时，就地合并更新
 * - 否则跳过重复项，保留现有语料不被误覆盖
 * - 新词条插入语料库顶部
 */
export function mergeImportedCorpus(existingItems, importedItems) {
  const existing = Array.isArray(existingItems) ? existingItems.map((i) => ({ ...i })) : [];
  const incoming = Array.isArray(importedItems) ? importedItems : [];

  const indexById = new Map();
  const indexBySemantic = new Map();

  existing.forEach((item, idx) => {
    if (item?.id) indexById.set(item.id, idx);
    indexBySemantic.set(getSemanticDedupeKey(item), idx);
  });

  const newlyAdded = [];
  const addedIds = new Set();
  const addedSemantics = new Set();

  let addedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;

  for (const cand of incoming) {
    if (!cand || !cand.term) {
      skippedCount += 1;
      continue;
    }

    const semKey = getSemanticDedupeKey(cand);
    let matchIdx = -1;
    if (cand.id && indexById.has(cand.id)) {
      matchIdx = indexById.get(cand.id);
    } else if (indexBySemantic.has(semKey)) {
      matchIdx = indexBySemantic.get(semKey);
    }

    if (matchIdx !== -1) {
      const current = existing[matchIdx];
      const currentUpdated = Number(current.updatedAt || current.createdAt || 0);
      const candUpdated = Number(cand.updatedAt || cand.createdAt || 0);
      const enrichesLocation = !current.location && Boolean(cand.location);

      if (candUpdated > currentUpdated || enrichesLocation) {
        existing[matchIdx] = {
          ...current,
          ...cand,
          id: current.id,
          location: cand.location || current.location || null,
          updatedAt: Math.max(currentUpdated, candUpdated),
        };
        updatedCount += 1;
      } else {
        skippedCount += 1;
      }
      continue;
    }

    // 防止单份导入文件内部自身存在重复词条
    if ((cand.id && addedIds.has(cand.id)) || addedSemantics.has(semKey)) {
      skippedCount += 1;
      continue;
    }

    newlyAdded.push(cand);
    if (cand.id) addedIds.add(cand.id);
    addedSemantics.add(semKey);
    addedCount += 1;
  }

  return {
    mergedItems: [...newlyAdded, ...existing],
    addedCount,
    updatedCount,
    skippedCount,
  };
}
