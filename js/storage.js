import {
  DEFAULT_API_CONFIG,
  DEFAULT_APPEARANCE,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  STORAGE_KEYS,
} from './constants.js';

const IDB_NAME = 'ai_pdf_corpus_db';
const IDB_VERSION = 1;
const IDB_STORE = 'kv_store';
const MIGRATION_FLAG_KEY = 'ai_corpus_migrated_from_ls_v1';

const memoryFallback = new Map();
let dbPromise = null;
let migrationPromise = null;
let idbFailed = false;

export function isExtensionEnv() {
  return (
    typeof chrome !== 'undefined' &&
    Boolean(chrome.storage) &&
    Boolean(chrome.storage.local) &&
    typeof chrome.storage.local.get === 'function'
  );
}

export function hasIndexedDB() {
  return (
    !idbFailed &&
    typeof indexedDB !== 'undefined' &&
    indexedDB !== null &&
    typeof indexedDB.open === 'function'
  );
}

export function getStorageMode() {
  if (isExtensionEnv()) return 'chrome.storage.local';
  if (hasIndexedDB()) return 'IndexedDB';
  if (typeof localStorage !== 'undefined') return 'localStorage';
  return 'memory';
}

/**
 * 仅供单元测试重置内部缓存连接状态。
 */
export function _resetStorageInternalsForTest() {
  dbPromise = null;
  migrationPromise = null;
  idbFailed = false;
  memoryFallback.clear();
}

function openDatabase() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    try {
      const request = indexedDB.open(IDB_NAME, IDB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB open failed'));
    } catch (err) {
      reject(err);
    }
  }).catch((err) => {
    idbFailed = true;
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

async function idbGetRaw(key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : undefined);
    req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
  });
}

async function idbSetRaw(key, value) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    const req = store.put({ key, value, updatedAt: Date.now() });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error || new Error('IndexedDB write failed'));
  });
}

function readLegacyLocalStorage(key) {
  if (typeof localStorage === 'undefined') return undefined;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return undefined;
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function mergeLegacyCorpusLists(existingList, legacyList) {
  const existing = Array.isArray(existingList) ? existingList : [];
  const legacy = Array.isArray(legacyList) ? legacyList : [];
  if (existing.length === 0) return legacy;

  const seenIds = new Set(existing.map((i) => i?.id).filter(Boolean));
  const merged = [...existing];
  for (const item of legacy) {
    if (!item || (item.id && seenIds.has(item.id))) continue;
    merged.push(item);
    if (item.id) seenIds.add(item.id);
  }
  return merged;
}

/**
 * 网页版首次加载时自动检测并无痛迁移 localStorage 旧版语料、高亮与配置到 IndexedDB。
 */
async function ensureMigratedFromLocalStorage() {
  if (isExtensionEnv() || !hasIndexedDB()) return;
  if (migrationPromise) return migrationPromise;

  migrationPromise = (async () => {
    try {
      const alreadyInIdb = await idbGetRaw(MIGRATION_FLAG_KEY);
      if (alreadyInIdb) return;

      const legacyKeys = [
        STORAGE_KEYS.CORPUS,
        STORAGE_KEYS.API_CONFIG,
        STORAGE_KEYS.APPEARANCE,
      ];
      const migratedKeys = [];

      for (const key of legacyKeys) {
        const legacyVal = readLegacyLocalStorage(key);
        if (legacyVal === undefined) continue;

        const existingVal = await idbGetRaw(key);
        if (key === STORAGE_KEYS.CORPUS) {
          if (Array.isArray(legacyVal) && legacyVal.length > 0) {
            const merged = mergeLegacyCorpusLists(existingVal, legacyVal);
            await idbSetRaw(key, merged);
            migratedKeys.push(key);
          }
        } else if (existingVal === undefined) {
          await idbSetRaw(key, legacyVal);
          migratedKeys.push(key);
        }
      }

      await idbSetRaw(MIGRATION_FLAG_KEY, {
        migratedAt: Date.now(),
        migratedKeys,
      });

      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(MIGRATION_FLAG_KEY, String(Date.now()));
        } catch {
          // ignore localStorage flag write failure in restricted contexts
        }
      }
    } catch (err) {
      console.warn('IndexedDB migration fallback:', err);
    }
  })();

  return migrationPromise;
}

async function storageGet(key, fallback) {
  if (isExtensionEnv()) {
    const result = await chrome.storage.local.get(key);
    return result[key] !== undefined ? result[key] : fallback;
  }

  if (hasIndexedDB()) {
    try {
      await ensureMigratedFromLocalStorage();
      const value = await idbGetRaw(key);
      return value !== undefined ? value : fallback;
    } catch {
      // Fall through cleanly to localStorage / memory if IndexedDB is blocked
    }
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(key);
      return raw !== null ? JSON.parse(raw) : fallback;
    } catch {
      return memoryFallback.has(key) ? memoryFallback.get(key) : fallback;
    }
  }
  return memoryFallback.has(key) ? memoryFallback.get(key) : fallback;
}

async function storageSet(key, value) {
  if (isExtensionEnv()) {
    await chrome.storage.local.set({ [key]: value });
    return;
  }

  if (hasIndexedDB()) {
    try {
      await ensureMigratedFromLocalStorage();
      await idbSetRaw(key, value);
      return;
    } catch {
      // Fall through to localStorage if IndexedDB fails
    }
  }

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return;
    } catch (err) {
      memoryFallback.set(key, value);
      if (err?.name === 'QuotaExceededError') {
        throw new Error('浏览器本地存储空间已满，请先导出 JSON 并清理部分旧语料。');
      }
      return;
    }
  }
  memoryFallback.set(key, value);
}

export async function getApiConfig() {
  const saved = await storageGet(STORAGE_KEYS.API_CONFIG, {});
  return { ...DEFAULT_API_CONFIG, ...(saved || {}) };
}

export async function saveApiConfig(config) {
  const merged = {
    baseUrl: (config.baseUrl || DEFAULT_API_CONFIG.baseUrl).trim(),
    apiKey: (config.apiKey || '').trim(),
    model: (config.model || DEFAULT_API_CONFIG.model).trim(),
    useJsonFormat: config.useJsonFormat !== false,
  };
  await storageSet(STORAGE_KEYS.API_CONFIG, merged);
  return merged;
}

function clampFontSize(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_APPEARANCE.fontSize;
  return Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, Math.round(num)));
}

export async function getAppearance() {
  const saved = await storageGet(STORAGE_KEYS.APPEARANCE, {});
  const merged = { ...DEFAULT_APPEARANCE, ...(saved || {}) };
  merged.fontSize = clampFontSize(merged.fontSize);
  return merged;
}

export async function saveAppearance(appearance) {
  const merged = {
    theme: appearance.theme || DEFAULT_APPEARANCE.theme,
    fontSize: clampFontSize(appearance.fontSize),
    lineHeight: Number(appearance.lineHeight) || DEFAULT_APPEARANCE.lineHeight,
    customCss: typeof appearance.customCss === 'string' ? appearance.customCss : '',
    showHighlights: appearance.showHighlights !== false,
  };
  await storageSet(STORAGE_KEYS.APPEARANCE, merged);
  return merged;
}

export async function getCorpus() {
  const list = await storageGet(STORAGE_KEYS.CORPUS, []);
  return Array.isArray(list) ? list : [];
}

export async function saveCorpus(items) {
  await storageSet(STORAGE_KEYS.CORPUS, Array.isArray(items) ? items : []);
}

export async function addCorpusItem(item) {
  const items = await getCorpus();
  const next = [item, ...items];
  await saveCorpus(next);
  return next;
}

export async function updateCorpusItem(id, patch) {
  const items = await getCorpus();
  const next = items.map((item) =>
    item.id === id ? { ...item, ...patch, updatedAt: Date.now() } : item
  );
  await saveCorpus(next);
  return next;
}

export async function deleteCorpusItem(id) {
  const items = await getCorpus();
  const next = items.filter((item) => item.id !== id);
  await saveCorpus(next);
  return next;
}

export async function clearCorpus() {
  await saveCorpus([]);
  return [];
}

export function buildExportPayload(items) {
  return {
    app: 'AI 外语阅读语料收集与复习系统',
    version: '1.0.0',
    exportedAt: new Date().toISOString(),
    count: items.length,
    items,
  };
}
