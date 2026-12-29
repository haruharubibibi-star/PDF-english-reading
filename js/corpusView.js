import { CATEGORIES } from './constants.js';
import { formatRelativeReviewTime, getStageLabel, isDueForReview } from './srs.js';
import { escapeHtml, highlightTermInSentence } from './textUtils.js';

export function createCorpusView({
  getItems,
  onUpdateItem,
  onDeleteItem,
  onImportJsonFile,
  onExportExcel,
  onExportJson,
  onRequestClearAll,
  onJumpToReader,
  onToast,
}) {
  const searchInput = document.getElementById('corpus-search-input');
  const categoryListEl = document.getElementById('corpus-category-filters');
  const tagCloudEl = document.getElementById('corpus-tag-filters');
  const summaryEl = document.getElementById('corpus-summary-text');
  const sortSelect = document.getElementById('corpus-sort-select');
  const importJsonBtn = document.getElementById('import-json-btn');
  const importJsonInput = document.getElementById('import-json-input');
  const exportExcelBtn = document.getElementById('export-excel-btn');
  const exportBtn = document.getElementById('export-json-btn');
  const clearBtn = document.getElementById('clear-data-btn');
  const listEl = document.getElementById('corpus-cards-grid');

  let activeCategory = 'ALL';
  let activeTag = 'ALL';
  let searchQuery = '';
  let sortBy = 'created_desc';
  let lastFilteredItems = [];

  function getFilteredItems(items) {
    const q = searchQuery.trim().toLowerCase();
    const filtered = items.filter((item) => {
      if (activeCategory !== 'ALL' && item.category !== activeCategory) {
        return false;
      }
      if (activeTag !== 'ALL' && !(item.tags || []).includes(activeTag)) {
        return false;
      }
      if (q) {
        const haystack = [
          item.term,
          item.contextSentence,
          item.zh_meaning,
          item.en_meaning,
          item.usage_note,
          item.category,
          ...(item.tags || []),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    if (sortBy === 'review_asc') {
      filtered.sort(
        (a, b) => (a.srs?.nextReviewAt || 0) - (b.srs?.nextReviewAt || 0)
      );
    } else {
      filtered.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }

    return filtered;
  }

  function renderSidebarFilters(items) {
    // 分类筛选
    const counts = new Map();
    for (const cat of CATEGORIES) counts.set(cat, 0);
    for (const item of items) {
      counts.set(item.category, (counts.get(item.category) || 0) + 1);
    }

    categoryListEl.innerHTML = '';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `filter-item${activeCategory === 'ALL' ? ' active' : ''}`;
    allBtn.innerHTML = `<span>全部语料</span><span class="badge-count">${items.length}</span>`;
    allBtn.addEventListener('click', () => {
      activeCategory = 'ALL';
      render();
    });
    categoryListEl.appendChild(allBtn);

    for (const cat of CATEGORIES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `filter-item${activeCategory === cat ? ' active' : ''}`;
      btn.innerHTML = `<span>${escapeHtml(cat)}</span><span class="badge-count">${counts.get(cat) || 0}</span>`;
      btn.addEventListener('click', () => {
        activeCategory = cat;
        render();
      });
      categoryListEl.appendChild(btn);
    }

    // 标签筛选云
    const tagCounts = new Map();
    for (const item of items) {
      for (const tag of item.tags || []) {
        tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
      }
    }

    if (activeTag !== 'ALL' && !tagCounts.has(activeTag)) {
      activeTag = 'ALL';
    }

    tagCloudEl.innerHTML = '';
    if (tagCounts.size === 0) {
      tagCloudEl.innerHTML = `<span class="tiny-label" style="color:var(--text-muted);font-size:12px;">暂无细分标签</span>`;
      return;
    }

    const sortedTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]);
    for (const [tag, count] of sortedTags) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `tag-filter-btn${activeTag === tag ? ' active' : ''}`;
      btn.textContent = `# ${tag} (${count})`;
      btn.addEventListener('click', () => {
        activeTag = activeTag === tag ? 'ALL' : tag;
        render();
      });
      tagCloudEl.appendChild(btn);
    }
  }

  function isFilterActive() {
    return (
      activeCategory !== 'ALL' ||
      activeTag !== 'ALL' ||
      searchQuery.trim().length > 0
    );
  }

  function renderCards(items, filtered) {
    lastFilteredItems = filtered;
    const filteredMode = isFilterActive();

    summaryEl.innerHTML = `共 <strong>${items.length}</strong> 条语料，当前显示 <strong>${filtered.length}</strong> 条`;
    exportBtn.disabled = items.length === 0;
    clearBtn.disabled = items.length === 0;

    if (exportExcelBtn) {
      if (filteredMode && filtered.length > 0) {
        exportExcelBtn.textContent = `导出 Excel (${filtered.length}条)`;
        exportExcelBtn.title = `导出当前筛选出的 ${filtered.length} 条语料为 .xlsx 表格`;
      } else {
        exportExcelBtn.textContent = '导出 Excel (.xlsx)';
        exportExcelBtn.title =
          items.length > 0
            ? `导出全部 ${items.length} 条语料为 .xlsx 表格`
            : '暂无语料数据可导出';
      }
    }

    listEl.innerHTML = '';

    if (items.length === 0) {
      listEl.innerHTML = `
        <div class="empty-card">
          <h3>语料库还是空的</h3>
          <p>打开一份外语 PDF 文档，选中生词、地道短语或长难句，点击「AI 解析并收藏」即可自动入库。</p>
          <button type="button" class="btn btn-primary" id="empty-go-reader-btn">前往 PDF 阅读</button>
        </div>
      `;
      listEl.querySelector('#empty-go-reader-btn')?.addEventListener('click', () => {
        onJumpToReader?.();
      });
      return;
    }

    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div class="empty-card">
          <h3>未找到匹配的语料</h3>
          <p>尝试更换关键词，或清除当前的分类与标签筛选条件。</p>
          <button type="button" class="btn" id="reset-corpus-filters-btn">重置筛选</button>
        </div>
      `;
      listEl.querySelector('#reset-corpus-filters-btn')?.addEventListener('click', () => {
        activeCategory = 'ALL';
        activeTag = 'ALL';
        searchQuery = '';
        searchInput.value = '';
        render();
      });
      return;
    }

    const now = Date.now();
    for (const item of filtered) {
      const card = document.createElement('article');
      card.className = 'corpus-card';

      const due = isDueForReview(item, now);
      const dueText = formatRelativeReviewTime(item.srs?.nextReviewAt, now);
      const stageText = getStageLabel(item.srs);

      const categoryOptions = CATEGORIES.map(
        (cat) =>
          `<option value="${escapeHtml(cat)}"${item.category === cat ? ' selected' : ''}>${escapeHtml(cat)}</option>`
      ).join('');

      const tagsHtml = (item.tags || [])
        .map(
          (tag) => `
          <span class="tag-chip">
            ${escapeHtml(tag)}
            <button type="button" class="tag-remove-btn" data-remove-tag="${escapeHtml(tag)}" title="移除标签">×</button>
          </span>
        `
        )
        .join('');

      const sourceFileText = item.sourceFile ? item.sourceFile : '本地收藏';
      const sourceMetaText = item.sourceFile
        ? `· 第 ${item.sourcePage || 1} 页 · ${stageText}`
        : `· ${stageText}`;

      card.innerHTML = `
        <div class="corpus-card-top">
          <div class="corpus-term-wrap">
            <h3 class="corpus-term">${escapeHtml(item.term)}</h3>
            ${item.phonetic ? `<span class="phonetic">${escapeHtml(item.phonetic)}</span>` : ''}
          </div>
          <div class="corpus-card-meta">
            <span class="tag-chip category-chip">${escapeHtml(item.category)}</span>
            <span class="review-due-pill${due ? ' is-due' : ''}" title="记忆阶段：${escapeHtml(stageText)}">
              下次复习：${escapeHtml(dueText)}
            </span>
          </div>
        </div>

        ${
          item.contextSentence
            ? `<blockquote class="context-quote">${highlightTermInSentence(item.contextSentence, item.term)}</blockquote>`
            : ''
        }

        <div class="corpus-meanings">
          <div>
            <span class="section-label">语境中文释义</span>
            <p class="meaning-zh">${escapeHtml(item.zh_meaning)}</p>
          </div>
          <div>
            <span class="section-label">英文释义</span>
            <p class="meaning-en">${escapeHtml(item.en_meaning || '—')}</p>
          </div>
        </div>

        ${
          item.usage_note
            ? `<div class="corpus-usage"><span class="section-label">用法与语法拆解</span><p class="usage-note">${escapeHtml(item.usage_note)}</p></div>`
            : ''
        }

        <div class="corpus-card-bottom">
          <div class="corpus-card-tags-row">
            <select class="category-select" aria-label="修改分类">${categoryOptions}</select>
            <div class="tag-list">
              ${tagsHtml}
              <form class="tag-add-form">
                <input type="text" class="tag-input" placeholder="+ 添加标签" maxlength="16" />
              </form>
            </div>
          </div>
          <div class="corpus-card-source-row">
            <div class="source-footnote-group">
              <span class="source-file-name" title="${escapeHtml(sourceFileText)}">${escapeHtml(sourceFileText)}</span>
              <span class="source-page-meta">${escapeHtml(sourceMetaText)}</span>
            </div>
            <button type="button" class="btn btn-danger btn-sm" data-delete-item="${escapeHtml(item.id)}">删除</button>
          </div>
        </div>
      `;

      // 绑定分类修改
      card.querySelector('.category-select').addEventListener('change', (e) => {
        onUpdateItem?.(item.id, { category: e.target.value });
      });

      // 绑定移除标签
      card.querySelectorAll('[data-remove-tag]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const toRemove = btn.getAttribute('data-remove-tag');
          const nextTags = (item.tags || []).filter((t) => t !== toRemove);
          onUpdateItem?.(item.id, { tags: nextTags });
        });
      });

      // 绑定新增标签
      const addForm = card.querySelector('.tag-add-form');
      const addInput = addForm.querySelector('.tag-input');
      addForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const val = addInput.value.trim();
        if (!val) return;
        const nextTags = Array.from(new Set([...(item.tags || []), val]));
        onUpdateItem?.(item.id, { tags: nextTags });
      });

      // 绑定删除语料
      card.querySelector('[data-delete-item]').addEventListener('click', () => {
        onDeleteItem?.(item.id);
      });

      listEl.appendChild(card);
    }
  }

  function render() {
    const items = getItems();
    const filtered = getFilteredItems(items);
    renderSidebarFilters(items);
    renderCards(items, filtered);
  }

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    render();
  });

  sortSelect.addEventListener('change', () => {
    sortBy = sortSelect.value;
    render();
  });

  importJsonBtn?.addEventListener('click', () => {
    importJsonInput?.click();
  });

  importJsonInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    importJsonInput.value = '';
    if (!file) return;
    await onImportJsonFile?.(file);
  });

  exportExcelBtn?.addEventListener('click', () => {
    const allItems = getItems();
    if (allItems.length === 0) {
      onToast?.('语料库为空，暂无数据可导出', 'info');
      return;
    }
    if (lastFilteredItems.length === 0) {
      onToast?.('当前筛选结果为空，暂无数据可导出', 'info');
      return;
    }
    onExportExcel?.(lastFilteredItems, {
      isFiltered: isFilterActive(),
      totalCount: allItems.length,
    });
  });

  exportBtn.addEventListener('click', () => onExportJson?.());
  clearBtn.addEventListener('click', () => onRequestClearAll?.());

  return { render };
}
