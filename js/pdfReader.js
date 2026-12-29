import * as pdfjsLib from '../vendor/pdf.min.js';
import { CATEGORIES, getCategoryHighlightMeta } from './constants.js';
import {
  extractContextSentence,
  normalizeHighlightRects,
  normalizeSelectionText,
} from './textUtils.js';

function resolveAssetUrl(relativePath) {
  const normalized = String(relativePath || '').replace(/^\/+/, '');
  if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
    return chrome.runtime.getURL(normalized);
  }
  if (typeof document !== 'undefined' && document.baseURI) {
    return new URL(`./${normalized}`, document.baseURI).href;
  }
  return `./${normalized}`;
}

pdfjsLib.GlobalWorkerOptions.workerSrc = resolveAssetUrl('vendor/pdf.worker.min.js');

/**
 * 遍历 textLayer 内的所有文本节点，将选区 Range 精准映射为整页文本偏移量，
 * 再借助 extractContextSentence 提取选中内容所在的上下文原句。
 */
function extractContextFromSelection(textLayerEl, selection) {
  if (!textLayerEl || !selection || selection.rangeCount === 0) return '';
  const range = selection.getRangeAt(0);

  const walker = document.createTreeWalker(textLayerEl, NodeFilter.SHOW_TEXT);
  let fullText = '';
  let startOffset = -1;
  let endOffset = -1;

  const isStartElement = range.startContainer.nodeType !== Node.TEXT_NODE;
  const isEndElement = range.endContainer.nodeType !== Node.TEXT_NODE;

  let current = walker.nextNode();
  while (current) {
    const val = current.nodeValue || '';
    if (fullText.length > 0 && val.length > 0) {
      const prevChar = fullText[fullText.length - 1];
      const nextChar = val[0];
      if (prevChar === '-' && /[A-Za-z]/.test(nextChar)) {
        // 保留连字符，交由 normalizeSelectionText 处理
      } else if (!/\s/.test(prevChar) && !/\s/.test(nextChar)) {
        fullText += ' ';
      }
    }

    const nodeStart = fullText.length;
    fullText += val;

    if (!isStartElement && current === range.startContainer) {
      startOffset = nodeStart + range.startOffset;
    }
    if (!isEndElement && current === range.endContainer) {
      endOffset = nodeStart + range.endOffset;
    }

    current = walker.nextNode();
  }

  // 若选区起止点落在元素节点而非文本节点，使用选中字符串在整页中定位回退
  const selectedClean = normalizeSelectionText(selection.toString());
  if (startOffset === -1 || endOffset === -1 || endOffset < startOffset) {
    const idx = fullText.toLowerCase().indexOf(selectedClean.toLowerCase());
    if (idx !== -1) {
      startOffset = idx;
      endOffset = idx + selectedClean.length;
    } else {
      return selectedClean;
    }
  }

  return extractContextSentence(fullText, startOffset, endOffset);
}

export function createPdfReader({
  initialShowHighlights = true,
  onAnalyzeRequest,
  onHighlightClick,
  onToggleHighlights,
  onToast,
}) {
  const pdfPane = document.getElementById('pdf-pane');
  const pdfViewport = document.getElementById('pdf-viewport');
  const emptyState = document.getElementById('pdf-empty-state');
  const pageWrapper = document.getElementById('pdf-page-wrapper');
  const canvas = document.getElementById('pdf-canvas');
  const highlightLayerDiv = document.getElementById('pdf-highlight-layer');
  const textLayerDiv = document.getElementById('pdf-text-layer');

  const fileNameLabel = document.getElementById('pdf-file-name');
  const progressFill = document.getElementById('pdf-progress-fill');
  const prevPageBtn = document.getElementById('prev-page-btn');
  const nextPageBtn = document.getElementById('next-page-btn');
  const pageInput = document.getElementById('page-num-input');
  const pageCountLabel = document.getElementById('page-count-label');
  const zoomOutBtn = document.getElementById('zoom-out-btn');
  const zoomInBtn = document.getElementById('zoom-in-btn');
  const zoomFitBtn = document.getElementById('zoom-fit-btn');
  const zoomLabel = document.getElementById('zoom-level-label');

  const legendItemsEl = document.getElementById('highlight-legend-items');
  const pageHighlightCountEl = document.getElementById('page-highlight-count');
  const toggleHighlightsBtn = document.getElementById('toggle-highlights-btn');

  const popover = document.getElementById('selection-popover');
  const popoverAnalyzeBtn = document.getElementById('popover-analyze-btn');

  let pdfDoc = null;
  let currentFileName = '';
  let currentFingerprint = '';
  let currentPage = 1;
  let totalPages = 0;
  let scale = 1.35;
  let activeRenderTask = null;
  let activeTextLayer = null;
  let pendingSelection = null;

  let highlightsVisible = initialShowHighlights !== false;
  let latestCorpusItems = [];
  let latestActiveItemId = null;
  let hoveredItemId = null;
  let pointerDownPos = null;

  function renderLegendBar() {
    legendItemsEl.innerHTML = '';
    for (const cat of CATEGORIES) {
      const meta = getCategoryHighlightMeta(cat);
      const span = document.createElement('span');
      span.className = 'legend-item';
      span.innerHTML = `<span class="legend-swatch" style="background-color:var(${meta.cssVar})"></span><span>${meta.label}</span>`;
      legendItemsEl.appendChild(span);
    }
    syncHighlightsVisibilityUi();
  }

  function syncHighlightsVisibilityUi() {
    highlightLayerDiv.classList.toggle('highlights-hidden', !highlightsVisible);
    toggleHighlightsBtn.classList.toggle('is-off', !highlightsVisible);
    toggleHighlightsBtn.setAttribute('aria-pressed', String(highlightsVisible));
    toggleHighlightsBtn.textContent = highlightsVisible ? '隐藏高亮' : '显示高亮';
    if (!highlightsVisible) {
      clearHoverState();
    }
  }

  function clearHoverState() {
    if (hoveredItemId) {
      highlightLayerDiv
        .querySelectorAll('.highlight-mark.is-hovered')
        .forEach((el) => el.classList.remove('is-hovered'));
      hoveredItemId = null;
    }
    textLayerDiv.classList.remove('pointer-on-highlight');
  }

  function setHoverItemId(nextId) {
    if (nextId === hoveredItemId) return;
    if (hoveredItemId) {
      highlightLayerDiv
        .querySelectorAll(`.highlight-mark[data-item-id="${CSS.escape(hoveredItemId)}"]`)
        .forEach((el) => el.classList.remove('is-hovered'));
    }
    hoveredItemId = nextId;
    if (hoveredItemId) {
      highlightLayerDiv
        .querySelectorAll(`.highlight-mark[data-item-id="${CSS.escape(hoveredItemId)}"]`)
        .forEach((el) => el.classList.add('is-hovered'));
    }
    textLayerDiv.classList.toggle('pointer-on-highlight', Boolean(hoveredItemId));
  }

  /**
   * 命中测试：若多条高亮在同一点重叠（例如长难句中又单独划了核心词汇），优先选中面积更小的精准词条。
   */
  function hitTestHighlightItemId(clientX, clientY) {
    if (!highlightsVisible || !pdfDoc) return null;
    const marks = highlightLayerDiv.querySelectorAll('.highlight-mark');
    if (marks.length === 0) return null;

    const hitItemIds = new Set();
    for (const mark of marks) {
      const r = mark.getBoundingClientRect();
      if (
        clientX >= r.left - 1 &&
        clientX <= r.right + 1 &&
        clientY >= r.top - 1 &&
        clientY <= r.bottom + 1
      ) {
        const id = mark.dataset.itemId;
        if (id) hitItemIds.add(id);
      }
    }

    if (hitItemIds.size === 0) return null;
    if (hitItemIds.size === 1) return [...hitItemIds][0];

    let bestId = null;
    let bestArea = Infinity;
    for (const id of hitItemIds) {
      let area = 0;
      const itemMarks = highlightLayerDiv.querySelectorAll(
        `.highlight-mark[data-item-id="${CSS.escape(id)}"]`
      );
      itemMarks.forEach((m) => {
        const r = m.getBoundingClientRect();
        area += r.width * r.height;
      });
      if (area < bestArea) {
        bestArea = area;
        bestId = id;
      }
    }
    return bestId;
  }

  function renderHighlights(items = latestCorpusItems, activeItemId = latestActiveItemId) {
    latestCorpusItems = Array.isArray(items) ? items : [];
    latestActiveItemId = activeItemId || null;

    clearHoverState();
    highlightLayerDiv.innerHTML = '';

    if (!pdfDoc || !currentFingerprint) {
      pageHighlightCountEl.textContent = '';
      return;
    }

    const docMatches = latestCorpusItems.filter(
      (item) =>
        item?.location?.pdfFingerprint === currentFingerprint &&
        Array.isArray(item.location.rects) &&
        item.location.rects.length > 0
    );

    const pageMatches = docMatches.filter(
      (item) => Number(item.location.pageNumber) === currentPage
    );

    if (pageMatches.length > 0) {
      pageHighlightCountEl.textContent = `本页留痕 ${pageMatches.length} 处 · 本文共 ${docMatches.length} 处`;
    } else if (docMatches.length > 0) {
      pageHighlightCountEl.textContent = `本文共留痕 ${docMatches.length} 处`;
    } else {
      pageHighlightCountEl.textContent = '本页暂无留痕';
    }

    const frag = document.createDocumentFragment();
    for (const item of pageMatches) {
      const meta = getCategoryHighlightMeta(item.category);
      const isActive = item.id === latestActiveItemId;

      for (const rect of item.location.rects) {
        const mark = document.createElement('div');
        mark.className = `highlight-mark${isActive ? ' is-active' : ''}`;
        mark.dataset.itemId = item.id;
        mark.dataset.categoryKey = meta.key;
        mark.title = `${item.term} · ${item.category}（点击回显解析）`;
        mark.style.left = `${rect.left}%`;
        mark.style.top = `${rect.top}%`;
        mark.style.width = `${rect.width}%`;
        mark.style.height = `${rect.height}%`;

        // 直接点击高亮块本身时也能触发回显（兼容落在文字层间隙的点击）
        mark.addEventListener('click', (e) => {
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
          e.stopPropagation();
          onHighlightClick?.(item.id);
        });

        frag.appendChild(mark);
      }
    }

    highlightLayerDiv.appendChild(frag);
  }

  function updateToolbarState() {
    const loaded = Boolean(pdfDoc);
    prevPageBtn.disabled = !loaded || currentPage <= 1;
    nextPageBtn.disabled = !loaded || currentPage >= totalPages;
    pageInput.disabled = !loaded;
    zoomOutBtn.disabled = !loaded || scale <= 0.6;
    zoomInBtn.disabled = !loaded || scale >= 3.0;
    zoomFitBtn.disabled = !loaded;

    pageInput.value = loaded ? String(currentPage) : '';
    pageInput.max = loaded ? String(totalPages) : '1';
    pageCountLabel.textContent = loaded ? `/ ${totalPages}` : '/ 0';
    zoomLabel.textContent = `${Math.round(scale * 100)}%`;
    fileNameLabel.textContent = currentFileName || '未打开 PDF 文档';
    fileNameLabel.title = currentFileName || '';

    if (progressFill) {
      const pct = loaded && totalPages > 0 ? Math.min(100, (currentPage / totalPages) * 100) : 0;
      progressFill.style.width = `${pct.toFixed(2)}%`;
    }
  }

  function hidePopover() {
    popover.classList.add('hidden');
    pendingSelection = null;
  }

  function showPopoverAt(rect, selectionData) {
    pendingSelection = selectionData;
    const centerX = rect.left + rect.width / 2;
    const clampedX = Math.max(90, Math.min(window.innerWidth - 90, centerX));
    const topY = rect.top > 72 ? rect.top - 10 : rect.bottom + 42;

    popover.style.left = `${clampedX}px`;
    popover.style.top = `${topY}px`;
    popover.classList.remove('hidden');
  }

  async function renderPage(pageNum) {
    if (!pdfDoc) return;
    hidePopover();

    const targetPage = Math.max(1, Math.min(totalPages, pageNum));
    currentPage = targetPage;
    updateToolbarState();

    // 取消上一个尚未完成的渲染任务
    if (activeRenderTask) {
      try {
        activeRenderTask.cancel();
      } catch {
        // ignore cancel error
      }
      activeRenderTask = null;
    }
    if (activeTextLayer) {
      try {
        activeTextLayer.cancel();
      } catch {
        // ignore
      }
      activeTextLayer = null;
    }

    try {
      const page = await pdfDoc.getPage(targetPage);
      const viewport = page.getViewport({ scale });
      const dpr = window.devicePixelRatio || 1;

      pageWrapper.style.width = `${Math.floor(viewport.width)}px`;
      pageWrapper.style.height = `${Math.floor(viewport.height)}px`;

      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;

      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      activeRenderTask = page.render({
        canvasContext: ctx,
        viewport,
      });
      await activeRenderTask.promise;
      activeRenderTask = null;

      // 渲染精准 TextLayer 以支持鼠标划词
      textLayerDiv.innerHTML = '';
      textLayerDiv.style.setProperty('--scale-factor', String(viewport.scale));

      const textContent = await page.getTextContent();
      activeTextLayer = new pdfjsLib.TextLayer({
        textContentSource: textContent,
        container: textLayerDiv,
        viewport,
      });
      await activeTextLayer.render();
      activeTextLayer = null;

      // 渲染本页所有历史纸面留痕高亮
      renderHighlights(latestCorpusItems, latestActiveItemId);

      pdfViewport.scrollTop = 0;
    } catch (err) {
      if (err?.name === 'RenderingCancelledException') return;
      console.error('PDF render failed:', err);
      onToast?.(`PDF 页面渲染失败：${err.message || err}`, 'error');
    }
  }

  async function computeFitWidthScale(page) {
    const baseViewport = page.getViewport({ scale: 1 });
    const availableWidth = Math.max(360, pdfViewport.clientWidth - 64);
    const ideal = availableWidth / baseViewport.width;
    return Math.max(0.75, Math.min(2.2, Number(ideal.toFixed(2))));
  }

  async function openPdfArrayBuffer(arrayBuffer, displayName, byteSize) {
    hidePopover();

    try {
      if (pdfDoc) {
        await pdfDoc.destroy();
        pdfDoc = null;
      }

      const loadingTask = pdfjsLib.getDocument({
        data: arrayBuffer,
        cMapUrl: resolveAssetUrl('vendor/cmaps/'),
        cMapPacked: true,
        standardFontDataUrl: resolveAssetUrl('vendor/standard_fonts/'),
      });

      pdfDoc = await loadingTask.promise;
      currentFileName = displayName;
      const primaryFp = Array.isArray(pdfDoc.fingerprints) ? pdfDoc.fingerprints[0] : '';
      currentFingerprint = primaryFp || `${displayName}::${byteSize}`;
      totalPages = pdfDoc.numPages;
      currentPage = 1;

      const firstPage = await pdfDoc.getPage(1);
      scale = await computeFitWidthScale(firstPage);

      emptyState.classList.add('hidden');
      pageWrapper.classList.remove('hidden');

      await renderPage(1);
      const restoredCount = latestCorpusItems.filter(
        (i) => i?.location?.pdfFingerprint === currentFingerprint
      ).length;
      const restoredHint = restoredCount > 0 ? `，已恢复 ${restoredCount} 处历史留痕` : '';
      onToast?.(`已打开《${displayName}》（共 ${totalPages} 页${restoredHint}）`, 'success');
      return true;
    } catch (err) {
      console.error('Failed to load PDF:', err);
      onToast?.(`无法解析此 PDF 文件：${err.message || err}`, 'error');
      return false;
    }
  }

  async function loadPdfFile(file) {
    if (!file) return false;
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      onToast?.('请选择有效的 PDF 文件 (.pdf)', 'error');
      return false;
    }
    const arrayBuffer = await file.arrayBuffer();
    return openPdfArrayBuffer(arrayBuffer, file.name, file.size);
  }

  async function loadPdfFromUrl(relativePath, displayName = 'sample.pdf') {
    try {
      const url = resolveAssetUrl(relativePath);
      const resp = await fetch(url);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const arrayBuffer = await resp.arrayBuffer();
      return openPdfArrayBuffer(arrayBuffer, displayName, arrayBuffer.byteLength);
    } catch (err) {
      console.error('Failed to fetch sample PDF:', err);
      onToast?.(`示例 PDF 载入失败：${err.message || err}`, 'error');
      return false;
    }
  }

  // 记录按下位置以区分「点击回显高亮」与「拖拽划词」
  pageWrapper.addEventListener('mousedown', (e) => {
    pointerDownPos = { x: e.clientX, y: e.clientY };
  });

  // 悬停高亮块时给予柔和反馈（拖拽时不触发）
  pageWrapper.addEventListener('mousemove', (e) => {
    if (!highlightsVisible || e.buttons !== 0) {
      clearHoverState();
      return;
    }
    const hitId = hitTestHighlightItemId(e.clientX, e.clientY);
    setHoverItemId(hitId);
  });

  pageWrapper.addEventListener('mouseleave', clearHoverState);

  // 点击已有纸面留痕 -> 右侧边栏直接回显（不影响正常拖选与双击选词）
  textLayerDiv.addEventListener('click', (e) => {
    if (!highlightsVisible || e.detail >= 2) return;

    if (pointerDownPos) {
      const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      if (dist > 4) return;
    }

    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
      return;
    }

    const hitId = hitTestHighlightItemId(e.clientX, e.clientY);
    if (hitId) {
      hidePopover();
      onHighlightClick?.(hitId);
    }
  });

  // 划词监听：仅响应 PDF TextLayer 内的有效选中文本，并同步捕获百分比坐标 location
  textLayerDiv.addEventListener('mouseup', () => {
    setTimeout(() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        hidePopover();
        return;
      }

      const range = selection.getRangeAt(0);
      if (!textLayerDiv.contains(range.commonAncestorContainer)) {
        hidePopover();
        return;
      }

      const selectedText = normalizeSelectionText(selection.toString());
      if (!selectedText || selectedText.length < 1) {
        hidePopover();
        return;
      }

      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        hidePopover();
        return;
      }

      const contextSentence = extractContextFromSelection(textLayerDiv, selection);
      const containerRect = pageWrapper.getBoundingClientRect();
      const rects = normalizeHighlightRects(range.getClientRects(), containerRect);

      showPopoverAt(rect, {
        selectedText,
        contextSentence: contextSentence || selectedText,
        sourceFile: currentFileName,
        sourcePage: currentPage,
        location: {
          pdfFingerprint: currentFingerprint,
          pageNumber: currentPage,
          rects,
        },
      });
    }, 10);
  });

  // 防止点击悬浮按钮时提前清除选区
  popover.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  popoverAnalyzeBtn.addEventListener('click', () => {
    if (!pendingSelection) return;
    const payload = { ...pendingSelection };
    hidePopover();
    window.getSelection()?.removeAllRanges();
    onAnalyzeRequest?.(payload);
  });

  // 显示 / 隐藏纸面高亮开关
  toggleHighlightsBtn.addEventListener('click', () => {
    highlightsVisible = !highlightsVisible;
    syncHighlightsVisibilityUi();
    onToggleHighlights?.(highlightsVisible);
  });

  // 滚动或点击空白处隐藏悬浮按钮
  pdfViewport.addEventListener('scroll', hidePopover, { passive: true });
  document.addEventListener('mousedown', (e) => {
    if (!popover.contains(e.target) && !textLayerDiv.contains(e.target)) {
      hidePopover();
    }
  });

  // 翻页与缩放控制
  prevPageBtn.addEventListener('click', () => {
    if (currentPage > 1) renderPage(currentPage - 1);
  });

  nextPageBtn.addEventListener('click', () => {
    if (currentPage < totalPages) renderPage(currentPage + 1);
  });

  pageInput.addEventListener('change', () => {
    const num = parseInt(pageInput.value, 10);
    if (!Number.isNaN(num)) {
      renderPage(num);
    } else {
      pageInput.value = String(currentPage);
    }
  });

  zoomOutBtn.addEventListener('click', () => {
    scale = Math.max(0.6, Number((scale - 0.15).toFixed(2)));
    renderPage(currentPage);
  });

  zoomInBtn.addEventListener('click', () => {
    scale = Math.min(3.0, Number((scale + 0.15).toFixed(2)));
    renderPage(currentPage);
  });

  zoomFitBtn.addEventListener('click', async () => {
    if (!pdfDoc) return;
    const page = await pdfDoc.getPage(currentPage);
    scale = await computeFitWidthScale(page);
    renderPage(currentPage);
  });

  // 拖放 PDF 打开
  let dragDepth = 0;
  pdfPane.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth += 1;
    pdfPane.classList.add('drag-over');
  });

  pdfPane.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  pdfPane.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      pdfPane.classList.remove('drag-over');
    }
  });

  pdfPane.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    pdfPane.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      loadPdfFile(file);
    }
  });

  // 键盘左右键翻页（不在输入框内时生效）
  document.addEventListener('keydown', (e) => {
    const readerView = document.getElementById('view-reader');
    if (!readerView.classList.contains('active') || !pdfDoc) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'ArrowLeft' && currentPage > 1) {
      renderPage(currentPage - 1);
    } else if (e.key === 'ArrowRight' && currentPage < totalPages) {
      renderPage(currentPage + 1);
    }
  });

  renderLegendBar();
  updateToolbarState();

  return {
    loadPdfFile,
    loadPdfFromUrl,
    hidePopover,
    renderHighlights,
    getCurrentFingerprint: () => currentFingerprint,
    jumpToLocation: async (location) => {
      if (!pdfDoc || !location || location.pdfFingerprint !== currentFingerprint) {
        return false;
      }
      const target = Number(location.pageNumber);
      if (target >= 1 && target <= totalPages && target !== currentPage) {
        await renderPage(target);
      }
      return true;
    },
  };
}
