import { analyzeSelection, testApiConnection } from './aiService.js';
import { createAppearanceController } from './appearance.js';
import { API_PRESETS, CATEGORIES } from './constants.js';
import { createCorpusView } from './corpusView.js';
import { exportCorpusToExcel } from './exportExcel.js';
import { mergeImportedCorpus, parseImportJsonText } from './importUtils.js';
import { createPdfReader } from './pdfReader.js';
import { createReviewView } from './reviewView.js';
import { createInitialSrs, isDueForReview } from './srs.js';
import {
  addCorpusItem,
  buildExportPayload,
  clearCorpus,
  deleteCorpusItem,
  getApiConfig,
  getAppearance,
  getCorpus,
  getStorageMode,
  saveApiConfig,
  saveCorpus,
  updateCorpusItem,
} from './storage.js';
import { escapeHtml, generateId, highlightTermInSentence } from './textUtils.js';

const state = {
  apiConfig: null,
  corpus: [],
  activeView: 'reader',
  activeAnalysisId: null,
  analyzingPayload: null,
  analysisError: null,
  focusMode: false,
};

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.2s ease';
    setTimeout(() => toast.remove(), 220);
  }, 2600);
}

function updateNavBadges() {
  const corpusBadge = document.getElementById('nav-corpus-count');
  const dueBadge = document.getElementById('nav-due-count');
  const now = Date.now();
  const dueCount = state.corpus.filter((item) => isDueForReview(item, now)).length;

  corpusBadge.textContent = String(state.corpus.length);
  dueBadge.textContent = String(dueCount);
  dueBadge.classList.toggle('due-highlight', dueCount > 0);
}

function renderAnalysisSidebar({ onUpdateItem, onDeleteItem, onOpenApiModal }) {
  const mainSlot = document.getElementById('analysis-current-slot');
  const recentSlot = document.getElementById('analysis-recent-slot');

  // 1. 主解析卡片区
  if (state.analyzingPayload) {
    mainSlot.innerHTML = `
      <div class="skeleton-card" aria-busy="true" aria-live="polite">
        <div class="skeleton-status-row">
          <span class="skeleton-dot"></span>
          <span>正在结合上下文深度解析…</span>
        </div>
        <div style="font-size:17px;font-weight:700;color:var(--text-primary);word-break:break-word;">
          ${escapeHtml(state.analyzingPayload.selectedText)}
        </div>
        <blockquote class="context-quote" style="margin:0;">
          ${highlightTermInSentence(
            state.analyzingPayload.contextSentence,
            state.analyzingPayload.selectedText
          )}
        </blockquote>
        <div class="skeleton-group">
          <div class="skeleton-line sm" style="width:26%;"></div>
          <div class="skeleton-line lg" style="width:86%;"></div>
          <div class="skeleton-line" style="width:68%;"></div>
        </div>
        <div class="skeleton-group">
          <div class="skeleton-line sm" style="width:22%;"></div>
          <div class="skeleton-line" style="width:94%;"></div>
          <div class="skeleton-line" style="width:78%;"></div>
        </div>
        <div class="skeleton-group">
          <div class="skeleton-line sm" style="width:30%;"></div>
          <div class="skeleton-line" style="width:100%;"></div>
          <div class="skeleton-line" style="width:90%;"></div>
          <div class="skeleton-line" style="width:64%;"></div>
        </div>
        <div class="skeleton-pills-row">
          <div class="skeleton-pill" style="width:76px;"></div>
          <div class="skeleton-pill" style="width:62px;"></div>
          <div class="skeleton-pill" style="width:54px;"></div>
        </div>
      </div>
    `;
  } else if (state.analysisError) {
    mainSlot.innerHTML = `
      <div class="editorial-card">
        <div class="inline-notice error" style="margin-bottom:14px;">
          <span>${escapeHtml(state.analysisError.message)}</span>
        </div>
        <p style="margin:0 0 14px;font-size:13.5px;color:var(--text-secondary);">
          选中内容：<strong>${escapeHtml(state.analysisError.payload.selectedText)}</strong>
        </p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" id="err-open-api-btn">配置 API</button>
          <button type="button" class="btn btn-sm" id="err-retry-btn">重新解析</button>
        </div>
      </div>
    `;
    mainSlot
      .querySelector('#err-open-api-btn')
      ?.addEventListener('click', () => onOpenApiModal());
    mainSlot.querySelector('#err-retry-btn')?.addEventListener('click', () => {
      const retryPayload = state.analysisError.payload;
      handleAnalyzeRequest(retryPayload);
    });
  } else {
    const activeItem = state.corpus.find((i) => i.id === state.activeAnalysisId);
    if (!activeItem) {
      const hasKey =
        Boolean(state.apiConfig?.apiKey) ||
        /^http:\/\/(localhost|127\.0\.0\.1)/i.test(state.apiConfig?.baseUrl || '');

      mainSlot.innerHTML = `
        <div class="editorial-card analysis-placeholder">
          <h3>划词即解析 · 语境自动入库</h3>
          <ol>
            <li>在左侧拖入或选择任意本地外语 PDF 文档。</li>
            <li>用鼠标选中单词、地道短语或长难句。</li>
            <li>点击浮现的「AI 解析并收藏」，系统会自动抓取上下文原句并给出精准解析。</li>
          </ol>
          ${
            !hasKey
              ? `
            <div class="inline-notice" style="margin-top:16px;">
              <span>尚未配置大模型 API Key</span>
              <button type="button" class="btn btn-primary btn-sm" id="placeholder-api-btn">立即配置</button>
            </div>
          `
              : ''
          }
        </div>
      `;
      mainSlot
        .querySelector('#placeholder-api-btn')
        ?.addEventListener('click', () => onOpenApiModal());
    } else {
      const categoryOptions = CATEGORIES.map(
        (cat) =>
          `<option value="${escapeHtml(cat)}"${activeItem.category === cat ? ' selected' : ''}>${escapeHtml(cat)}</option>`
      ).join('');

      const tagsHtml = (activeItem.tags || [])
        .map(
          (tag) => `
          <span class="tag-chip">
            ${escapeHtml(tag)}
            <button type="button" class="tag-remove-btn" data-remove-tag="${escapeHtml(tag)}" title="移除标签">×</button>
          </span>
        `
        )
        .join('');

      mainSlot.innerHTML = `
        <article class="editorial-card">
          <div class="analysis-term-head">
            <div>
              <h3 class="analysis-term">${escapeHtml(activeItem.term)}</h3>
              ${
                activeItem.phonetic
                  ? `<div class="phonetic">${escapeHtml(activeItem.phonetic)}</div>`
                  : ''
              }
            </div>
            <span class="saved-badge">✓ 已保存</span>
          </div>

          ${
            activeItem.contextSentence
              ? `<blockquote class="context-quote">${highlightTermInSentence(
                  activeItem.contextSentence,
                  activeItem.term
                )}</blockquote>`
              : ''
          }

          <div class="meaning-block">
            <span class="section-label">语境中文释义</span>
            <p class="meaning-zh">${escapeHtml(activeItem.zh_meaning)}</p>
          </div>

          ${
            activeItem.en_meaning
              ? `
            <div class="meaning-block">
              <span class="section-label">英文释义</span>
              <p class="meaning-en">${escapeHtml(activeItem.en_meaning)}</p>
            </div>
          `
              : ''
          }

          ${
            activeItem.usage_note
              ? `
            <div class="meaning-block">
              <span class="section-label">用法说明 / 语法拆解</span>
              <p class="usage-note">${escapeHtml(activeItem.usage_note)}</p>
            </div>
          `
              : ''
          }

          <div class="meta-editor">
            <div class="meta-row">
              <span class="section-label" style="margin:0;">分类</span>
              <select class="category-select" id="sidebar-category-select">${categoryOptions}</select>
            </div>
            <div class="meta-row">
              <span class="section-label" style="margin:0;">标签</span>
              <div class="tag-list">
                ${tagsHtml}
                <form class="tag-add-form" id="sidebar-tag-form">
                  <input type="text" class="tag-input" id="sidebar-tag-input" placeholder="+ 添加标签" maxlength="16" />
                </form>
              </div>
            </div>
          </div>

          <div class="card-footer-actions">
            <div class="source-footnote-group">
              <span class="source-file-name" title="${escapeHtml(activeItem.sourceFile || '本地语料')}">${escapeHtml(
                activeItem.sourceFile || '本地语料'
              )}</span>
              ${
                activeItem.sourceFile
                  ? `<span class="source-page-meta">· P.${activeItem.sourcePage || 1}</span>`
                  : ''
              }
            </div>
            <button type="button" class="btn btn-danger btn-sm" id="sidebar-delete-btn">删除此条</button>
          </div>
        </article>
      `;

      mainSlot
        .querySelector('#sidebar-category-select')
        .addEventListener('change', (e) => {
          onUpdateItem(activeItem.id, { category: e.target.value });
        });

      mainSlot.querySelectorAll('[data-remove-tag]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const toRemove = btn.getAttribute('data-remove-tag');
          const nextTags = (activeItem.tags || []).filter((t) => t !== toRemove);
          onUpdateItem(activeItem.id, { tags: nextTags });
        });
      });

      mainSlot.querySelector('#sidebar-tag-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const input = mainSlot.querySelector('#sidebar-tag-input');
        const val = input.value.trim();
        if (!val) return;
        const nextTags = Array.from(new Set([...(activeItem.tags || []), val]));
        onUpdateItem(activeItem.id, { tags: nextTags });
      });

      mainSlot.querySelector('#sidebar-delete-btn').addEventListener('click', () => {
        onDeleteItem(activeItem.id);
      });
    }
  }

  // 2. 最近收藏快捷列表
  const recentItems = state.corpus.slice(0, 8);
  if (recentItems.length === 0) {
    recentSlot.innerHTML = '';
    return;
  }

  recentSlot.innerHTML = `
    <div class="recent-section-title">最近收集 (${state.corpus.length})</div>
    <div class="recent-list" id="recent-items-list"></div>
  `;

  const list = recentSlot.querySelector('#recent-items-list');
  for (const item of recentItems) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `recent-item${item.id === state.activeAnalysisId ? ' selected' : ''}`;
    btn.innerHTML = `
      <span class="recent-item-term">${escapeHtml(item.term)}</span>
      <span class="recent-item-zh">${escapeHtml(item.zh_meaning)}</span>
    `;
    btn.addEventListener('click', () => {
      state.analysisError = null;
      state.activeAnalysisId = item.id;
      pdfReaderCtrl?.renderHighlights(state.corpus, state.activeAnalysisId);
      pdfReaderCtrl?.jumpToLocation(item.location);
      renderAnalysisSidebar({ onUpdateItem, onDeleteItem, onOpenApiModal });
    });
    list.appendChild(btn);
  }
}

let corpusViewCtrl = null;
let reviewViewCtrl = null;
let pdfReaderCtrl = null;
let openApiModalFn = () => {};

function syncAllViews() {
  updateNavBadges();
  renderAnalysisSidebar({
    onUpdateItem: handleUpdateItem,
    onDeleteItem: handleDeleteItem,
    onOpenApiModal: openApiModalFn,
  });
  pdfReaderCtrl?.renderHighlights(state.corpus, state.activeAnalysisId);
  corpusViewCtrl?.render();
  reviewViewCtrl?.refresh();
}

async function handleAnalyzeRequest(payload) {
  state.analyzingPayload = payload;
  state.analysisError = null;
  renderAnalysisSidebar({
    onUpdateItem: handleUpdateItem,
    onDeleteItem: handleDeleteItem,
    onOpenApiModal: openApiModalFn,
  });

  try {
    const result = await analyzeSelection({
      apiConfig: state.apiConfig,
      selectedText: payload.selectedText,
      contextSentence: payload.contextSentence,
    });

    const now = Date.now();
    const newItem = {
      id: generateId(),
      term: result.term || payload.selectedText,
      phonetic: result.phonetic,
      zh_meaning: result.zh_meaning,
      en_meaning: result.en_meaning,
      usage_note: result.usage_note,
      category: result.category,
      tags: result.tags,
      contextSentence: payload.contextSentence,
      sourceFile: payload.sourceFile || '',
      sourcePage: payload.sourcePage || 1,
      location: payload.location || null,
      createdAt: now,
      updatedAt: now,
      srs: createInitialSrs(now),
    };

    state.corpus = await addCorpusItem(newItem);
    state.analyzingPayload = null;
    state.activeAnalysisId = newItem.id;
    syncAllViews();
    reviewViewCtrl?.refresh({ rebuildQueue: true });
    showToast(`已解析并保存「${newItem.term}」`, 'success');
  } catch (err) {
    state.analyzingPayload = null;
    state.analysisError = {
      message: err.message || 'AI 解析请求失败',
      payload,
    };
    renderAnalysisSidebar({
      onUpdateItem: handleUpdateItem,
      onDeleteItem: handleDeleteItem,
      onOpenApiModal: openApiModalFn,
    });
    showToast(err.message || 'AI 解析失败', 'error');
  }
}

async function handleUpdateItem(id, patch) {
  state.corpus = await updateCorpusItem(id, patch);
  syncAllViews();
}

async function handleDeleteItem(id) {
  state.corpus = await deleteCorpusItem(id);
  if (state.activeAnalysisId === id) {
    state.activeAnalysisId = state.corpus[0]?.id || null;
  }
  syncAllViews();
  showToast('已删除该条语料', 'info');
}

async function handleImportJsonFile(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.json') && file.type !== 'application/json') {
    showToast('请选择有效的 .json 语料备份文件', 'error');
    return;
  }

  try {
    const rawText = await file.text();
    const { validItems } = parseImportJsonText(rawText);
    const { mergedItems, addedCount, updatedCount, skippedCount } =
      mergeImportedCorpus(state.corpus, validItems);

    await saveCorpus(mergedItems);
    state.corpus = mergedItems;
    if (!state.activeAnalysisId && mergedItems.length > 0) {
      state.activeAnalysisId = mergedItems[0].id;
    }

    syncAllViews();
    reviewViewCtrl?.refresh({ rebuildQueue: true });

    const parts = [`成功导入 ${addedCount} 条语料`];
    if (updatedCount > 0) parts.push(`更新 ${updatedCount} 条`);
    parts.push(`跳过 ${skippedCount} 条重复项`);
    showToast(parts.join('，'), addedCount > 0 || updatedCount > 0 ? 'success' : 'info');
  } catch (err) {
    console.error('Import JSON failed:', err);
    showToast(err.message || '导入 JSON 失败，请检查文件格式', 'error');
  }
}

function handleExportExcel(itemsToExport, { isFiltered = false } = {}) {
  if (!Array.isArray(itemsToExport) || itemsToExport.length === 0) {
    showToast('暂无数据可导出', 'info');
    return;
  }
  try {
    const filename = exportCorpusToExcel(itemsToExport);
    const scopeText = isFiltered ? '当前筛选的' : '全部';
    showToast(`已导出${scopeText} ${itemsToExport.length} 条语料：${filename}`, 'success');
  } catch (err) {
    console.error('Export Excel failed:', err);
    showToast(`导出 Excel 失败：${err.message || err}`, 'error');
  }
}

function handleExportJson() {
  const payload = buildExportPayload(state.corpus);
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStr = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `ai-pdf-corpus-${dateStr}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`已导出 ${state.corpus.length} 条语料为 JSON`, 'success');
}

function setupApiSettingsModal() {
  const modal = document.getElementById('api-modal');
  const baseUrlInput = document.getElementById('api-base-url-input');
  const apiKeyInput = document.getElementById('api-key-input');
  const toggleKeyBtn = document.getElementById('toggle-api-key-btn');
  const modelInput = document.getElementById('api-model-input');
  const jsonFormatCheck = document.getElementById('api-json-format-check');
  const presetsWrap = document.getElementById('api-presets-row');
  const testBtn = document.getElementById('test-api-btn');
  const testResultEl = document.getElementById('api-test-status');
  const saveBtn = document.getElementById('save-api-btn');
  const closeBtns = modal.querySelectorAll('[data-close-modal="api"]');

  const storageHintEl = document.getElementById('api-storage-hint');
  if (storageHintEl) {
    storageHintEl.textContent = `仅保存在当前浏览器本地 ${getStorageMode()}，绝不上传至任何第三方。`;
  }

  presetsWrap.innerHTML = '';
  for (const preset of API_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-sm';
    btn.textContent = preset.label;
    btn.addEventListener('click', () => {
      baseUrlInput.value = preset.baseUrl;
      modelInput.value = preset.model;
      showToast(`已填充 ${preset.label} 接口模板`, 'info');
    });
    presetsWrap.appendChild(btn);
  }

  toggleKeyBtn.addEventListener('click', () => {
    const isPassword = apiKeyInput.type === 'password';
    apiKeyInput.type = isPassword ? 'text' : 'password';
    toggleKeyBtn.textContent = isPassword ? '隐藏' : '显示';
  });

  function readFormConfig() {
    return {
      baseUrl: baseUrlInput.value.trim(),
      apiKey: apiKeyInput.value.trim(),
      model: modelInput.value.trim(),
      useJsonFormat: jsonFormatCheck.checked,
    };
  }

  function open(prefill = null) {
    baseUrlInput.value = prefill?.baseUrl ?? state.apiConfig.baseUrl ?? '';
    apiKeyInput.value = state.apiConfig.apiKey || '';
    apiKeyInput.type = 'password';
    toggleKeyBtn.textContent = '显示';
    modelInput.value = prefill?.model ?? state.apiConfig.model ?? '';
    jsonFormatCheck.checked =
      prefill?.useJsonFormat !== undefined
        ? prefill.useJsonFormat
        : state.apiConfig.useJsonFormat !== false;
    testResultEl.className = 'inline-notice hidden';
    testResultEl.textContent = '';
    modal.classList.remove('hidden');
    if (prefill?.focusApiKey) {
      setTimeout(() => apiKeyInput.focus(), 40);
    }
  }

  function close() {
    modal.classList.add('hidden');
  }

  testBtn.addEventListener('click', async () => {
    const candidate = readFormConfig();
    testBtn.disabled = true;
    testBtn.textContent = '正在测试…';
    testResultEl.className = 'inline-notice';
    testResultEl.textContent = '正在向模型发送连通性测试请求…';

    try {
      await testApiConnection(candidate);
      testResultEl.className = 'inline-notice success';
      testResultEl.textContent = '✓ 连接成功，模型响应正常！';
    } catch (err) {
      testResultEl.className = 'inline-notice error';
      testResultEl.textContent = err.message || '连接失败';
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = '测试连接';
    }
  });

  saveBtn.addEventListener('click', async () => {
    state.apiConfig = await saveApiConfig(readFormConfig());
    close();
    syncAllViews();
    showToast('API 设置已保存至本地', 'success');
  });

  closeBtns.forEach((btn) => btn.addEventListener('click', close));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });

  return { open, close };
}

function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard.writeText(text);
  }
  return new Promise((resolve, reject) => {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
      resolve();
    } catch (err) {
      reject(err);
    }
  });
}

function setupGuideModal({ onOpenApiModal }) {
  const modal = document.getElementById('guide-modal');
  const closeBtns = modal.querySelectorAll('[data-close-modal="guide"]');
  const copyBtns = modal.querySelectorAll('[data-copy-text]');
  const fillZhipuBtn = document.getElementById('guide-fill-zhipu-btn');
  const goApiBtn = document.getElementById('guide-go-api-btn');

  function open() {
    modal.classList.remove('hidden');
  }

  function close() {
    modal.classList.add('hidden');
  }

  copyBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = btn.getAttribute('data-copy-text') || '';
      const label = btn.getAttribute('data-copy-label') || '内容';
      try {
        await copyTextToClipboard(text);
        const orig = btn.textContent;
        btn.textContent = '已复制';
        showToast(`已复制 ${label}`, 'success');
        setTimeout(() => {
          btn.textContent = orig;
        }, 1200);
      } catch {
        showToast('复制失败，请手动选中复制', 'error');
      }
    });
  });

  fillZhipuBtn?.addEventListener('click', () => {
    close();
    onOpenApiModal({
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-4-flash',
      useJsonFormat: true,
      focusApiKey: true,
    });
    showToast('已填入智谱免费接口参数，请粘贴你的 API Key 并保存', 'success');
  });

  goApiBtn?.addEventListener('click', () => {
    close();
    onOpenApiModal();
  });

  closeBtns.forEach((btn) => btn.addEventListener('click', close));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });

  return { open, close };
}

function setupClearConfirmModal() {
  const modal = document.getElementById('confirm-clear-modal');
  const confirmBtn = document.getElementById('confirm-clear-btn');
  const closeBtns = modal.querySelectorAll('[data-close-modal="confirm-clear"]');

  function open() {
    modal.classList.remove('hidden');
  }

  function close() {
    modal.classList.add('hidden');
  }

  confirmBtn.addEventListener('click', async () => {
    state.corpus = await clearCorpus();
    state.activeAnalysisId = null;
    close();
    syncAllViews();
    reviewViewCtrl?.refresh({ rebuildQueue: true });
    showToast('已清空全部语料数据', 'info');
  });

  closeBtns.forEach((btn) => btn.addEventListener('click', close));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });

  return { open, close };
}

async function bootstrap() {
  const [apiConfig, appearance, corpus] = await Promise.all([
    getApiConfig(),
    getAppearance(),
    getCorpus(),
  ]);

  state.apiConfig = apiConfig;
  state.corpus = corpus;
  state.activeAnalysisId = corpus[0]?.id || null;

  const appearanceCtrl = createAppearanceController({
    initialAppearance: appearance,
    onToast: showToast,
  });

  const apiModal = setupApiSettingsModal();
  openApiModalFn = apiModal.open;

  const guideModal = setupGuideModal({ onOpenApiModal: apiModal.open });
  const clearModal = setupClearConfirmModal();

  const pdfReader = createPdfReader({
    initialShowHighlights: appearance.showHighlights !== false,
    onAnalyzeRequest: handleAnalyzeRequest,
    onHighlightClick: (itemId) => {
      state.analysisError = null;
      state.analyzingPayload = null;
      state.activeAnalysisId = itemId;
      pdfReaderCtrl?.renderHighlights(state.corpus, state.activeAnalysisId);
      renderAnalysisSidebar({
        onUpdateItem: handleUpdateItem,
        onDeleteItem: handleDeleteItem,
        onOpenApiModal: openApiModalFn,
      });
    },
    onToggleHighlights: (visible) => {
      appearanceCtrl.setShowHighlights(visible);
    },
    onToast: showToast,
  });
  pdfReaderCtrl = pdfReader;

  function switchView(viewName) {
    state.activeView = viewName;
    pdfReader.hidePopover();

    document.querySelectorAll('[data-view-tab]').forEach((tab) => {
      tab.classList.toggle('active', tab.getAttribute('data-view-tab') === viewName);
    });
    document.querySelectorAll('.view-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `view-${viewName}`);
    });

    if (viewName === 'corpus') {
      corpusViewCtrl.render();
    } else if (viewName === 'review') {
      reviewViewCtrl.onEnterView();
    }
  }

  corpusViewCtrl = createCorpusView({
    getItems: () => state.corpus,
    onUpdateItem: handleUpdateItem,
    onDeleteItem: handleDeleteItem,
    onImportJsonFile: handleImportJsonFile,
    onExportExcel: handleExportExcel,
    onExportJson: handleExportJson,
    onRequestClearAll: clearModal.open,
    onJumpToReader: () => switchView('reader'),
    onToast: showToast,
  });

  reviewViewCtrl = createReviewView({
    getItems: () => state.corpus,
    getApiConfig: () => state.apiConfig,
    onUpdateItem: handleUpdateItem,
    onOpenApiSettings: apiModal.open,
    onJumpToReader: () => switchView('reader'),
    onToast: showToast,
  });

  const appShell = document.querySelector('.app-shell');
  const toggleFocusBtn = document.getElementById('toggle-focus-btn');
  const exitFocusBtn = document.getElementById('exit-focus-btn');
  const loadSampleBtn = document.getElementById('load-sample-pdf-btn');

  function setFocusMode(enabled) {
    state.focusMode = Boolean(enabled);
    if (state.focusMode && state.activeView !== 'reader') {
      switchView('reader');
    }
    appShell.classList.toggle('focus-mode', state.focusMode);
    exitFocusBtn.classList.toggle('hidden', !state.focusMode);
    toggleFocusBtn?.setAttribute('aria-pressed', String(state.focusMode));
  }

  toggleFocusBtn?.addEventListener('click', () => {
    setFocusMode(!state.focusMode);
    if (state.focusMode) {
      showToast('已进入专注阅读模式，按 Esc 或点击右上角退出', 'info');
    }
  });

  exitFocusBtn?.addEventListener('click', () => setFocusMode(false));

  loadSampleBtn?.addEventListener('click', async () => {
    loadSampleBtn.disabled = true;
    const prevText = loadSampleBtn.textContent;
    loadSampleBtn.textContent = '正在载入示例 PDF…';
    try {
      switchView('reader');
      await pdfReader.loadPdfFromUrl('sample.pdf', 'The Dandelion Girl (sample.pdf)');
    } finally {
      loadSampleBtn.disabled = false;
      loadSampleBtn.textContent = prevText;
    }
  });

  // 顶部导航事件
  document.querySelectorAll('[data-view-tab]').forEach((tab) => {
    tab.addEventListener('click', () => switchView(tab.getAttribute('data-view-tab')));
  });

  const fileInput = document.getElementById('pdf-file-input');
  const openPdfBtns = [
    document.getElementById('nav-open-pdf-btn'),
    document.getElementById('empty-open-pdf-btn'),
  ];
  openPdfBtns.forEach((btn) => {
    btn?.addEventListener('click', () => {
      switchView('reader');
      fileInput.click();
    });
  });

  fileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) {
      switchView('reader');
      pdfReader.loadPdfFile(file);
    }
    fileInput.value = '';
  });

  document.getElementById('open-appearance-btn').addEventListener('click', appearanceCtrl.open);
  document.getElementById('open-api-btn').addEventListener('click', () => apiModal.open());
  document.getElementById('open-guide-btn')?.addEventListener('click', guideModal.open);
  document.getElementById('empty-open-guide-btn')?.addEventListener('click', guideModal.open);

  // ESC 优先关闭打开的弹窗，若无弹窗则退出专注阅读模式
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const openModal = document.querySelector('.modal-backdrop:not(.hidden)');
      if (openModal) {
        appearanceCtrl.close();
        apiModal.close();
        guideModal.close();
        clearModal.close();
      } else if (state.focusMode) {
        setFocusMode(false);
      }
      pdfReader.hidePopover();
    }
  });

  syncAllViews();
}

bootstrap();
