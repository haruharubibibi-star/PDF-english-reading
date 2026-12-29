import { generateContextQuiz } from './aiService.js';
import {
  applyReviewRating,
  getStageLabel,
  isDueForReview,
  previewIntervals,
} from './srs.js';
import { escapeHtml, highlightTermInSentence } from './textUtils.js';

function formatPassageHtml(passage, mode) {
  const safe = escapeHtml(passage || '');
  if (mode === 'cloze') {
    return safe.replace(
      /___\((\d+)\)___/g,
      '<mark class="term-mark" style="font-family:var(--font-sans);font-weight:600;">___($1)___</mark>'
    );
  }
  return safe.replace(/\*\*([^*]+)\*\*/g, '<mark class="term-mark"><strong>$1</strong></mark>');
}

export function createReviewView({
  getItems,
  getApiConfig,
  onUpdateItem,
  onOpenApiSettings,
  onJumpToReader,
  onToast,
}) {
  const subTabs = document.querySelectorAll('[data-review-mode]');
  const statsStrip = document.getElementById('review-stats-strip');
  const flashcardPanel = document.getElementById('review-flashcard-panel');
  const storyPanel = document.getElementById('review-story-panel');

  let activeMode = 'flashcard'; // 'flashcard' | 'story'
  let sessionQueue = [];
  let sessionCompleted = 0;
  let sessionInitialTotal = 0;
  let isFlipped = false;
  let practiceAllMode = false;

  // 串词测试状态
  let selectedQuizIds = new Set();
  let quizMode = 'reading'; // 'reading' | 'cloze'
  let quizLoading = false;
  let quizResult = null;
  let quizError = '';

  function rebuildFlashcardQueue({ forceAll = false } = {}) {
    const items = getItems();
    const now = Date.now();
    practiceAllMode = forceAll;
    const candidates = forceAll
      ? [...items]
      : items.filter((item) => isDueForReview(item, now));

    candidates.sort(
      (a, b) => (a.srs?.nextReviewAt || 0) - (b.srs?.nextReviewAt || 0)
    );

    sessionQueue = candidates.map((item) => item.id);
    sessionInitialTotal = sessionQueue.length;
    sessionCompleted = 0;
    isFlipped = false;
  }

  function ensureQuizSelection() {
    const items = getItems();
    const validIds = new Set(items.map((i) => i.id));
    for (const id of [...selectedQuizIds]) {
      if (!validIds.has(id)) selectedQuizIds.delete(id);
    }

    if (selectedQuizIds.size === 0 && items.length > 0) {
      const now = Date.now();
      const due = items.filter((i) => isDueForReview(i, now));
      const pool = due.length >= 3 ? due : [...due, ...items.filter((i) => !isDueForReview(i, now))];
      pool.slice(0, Math.min(5, pool.length)).forEach((i) => selectedQuizIds.add(i.id));
    }
  }

  function renderHeaderStats() {
    const items = getItems();
    const now = Date.now();
    const dueCount = items.filter((i) => isDueForReview(i, now)).length;
    const masteredCount = items.filter((i) => (i.srs?.stage || 0) >= 5).length;
    statsStrip.innerHTML = `
      <span>今日待复习：<strong>${dueCount}</strong></span>
      <span>·</span>
      <span>总语料：<strong>${items.length}</strong></span>
      <span>·</span>
      <span>已掌握：<strong>${masteredCount}</strong></span>
    `;
  }

  async function handleRate(rating) {
    if (sessionQueue.length === 0) return;
    const currentId = sessionQueue[0];
    const items = getItems();
    const currentItem = items.find((i) => i.id === currentId);
    if (!currentItem) {
      sessionQueue.shift();
      renderFlashcard();
      return;
    }

    const nextSrs = applyReviewRating(currentItem, rating, Date.now());
    await onUpdateItem?.(currentItem.id, { srs: nextSrs });

    sessionQueue.shift();
    if (rating === 'again') {
      // 「忘记」会重置间隔为 1 天，并在本轮队尾再巩固一次
      sessionQueue.push(currentId);
      onToast?.('已重置复习间隔（1 天后），本轮稍后将再次巩固', 'info');
    } else {
      sessionCompleted += 1;
      const label = rating === 'good' ? `熟练 · 下次复习 ${nextSrs.intervalDays} 天后` : `模糊 · 下次复习 ${nextSrs.intervalDays} 天后`;
      onToast?.(label, 'success');
    }

    isFlipped = false;
    renderHeaderStats();
    renderFlashcard();
  }

  function renderFlashcard() {
    const items = getItems();
    const byId = new Map(items.map((i) => [i.id, i]));
    sessionQueue = sessionQueue.filter((id) => byId.has(id));

    if (items.length === 0) {
      flashcardPanel.innerHTML = `
        <div class="empty-card">
          <h3>还没有可复习的语料</h3>
          <p>请先在【PDF 阅读】中划词收集语料，系统会自动按照 1 / 2 / 4 / 7 / 15 天间隔安排复习。</p>
          <button type="button" class="btn btn-primary" id="review-go-reader-btn">前往 PDF 阅读</button>
        </div>
      `;
      flashcardPanel
        .querySelector('#review-go-reader-btn')
        ?.addEventListener('click', () => onJumpToReader?.());
      return;
    }

    if (sessionQueue.length === 0) {
      flashcardPanel.innerHTML = `
        <div class="empty-card">
          <h3>${sessionCompleted > 0 ? '今日复习任务已全部完成' : '今日暂无到期语料'}</h3>
          <p>${
            sessionCompleted > 0
              ? `本轮共完成 ${sessionCompleted} 条语料巩固。间隔重复算法已为你更新下次复习时间。`
              : '所有已收集语料目前都在记忆安全期内，你也可以主动提前复习或进行 AI 串词测试。'
          }</p>
          <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" id="practice-all-btn">提前复习全部语料 (${items.length})</button>
            <button type="button" class="btn" id="switch-to-story-btn">尝试 AI 语境串词测试</button>
          </div>
        </div>
      `;
      flashcardPanel.querySelector('#practice-all-btn')?.addEventListener('click', () => {
        rebuildFlashcardQueue({ forceAll: true });
        renderFlashcard();
      });
      flashcardPanel.querySelector('#switch-to-story-btn')?.addEventListener('click', () => {
        switchMode('story');
      });
      return;
    }

    const currentItem = byId.get(sessionQueue[0]);
    const intervals = previewIntervals(currentItem);
    const total = Math.max(1, sessionInitialTotal);
    const pct = Math.min(100, Math.round((sessionCompleted / total) * 100));

    flashcardPanel.innerHTML = `
      <div class="flashcard-stage">
        <div>
          <div style="display:flex;justify-content:space-between;margin-bottom:6px;font-family:var(--font-sans);font-size:12px;color:var(--text-muted);">
            <span>${practiceAllMode ? '自由提前复习模式' : '今日到期复习队列'} · 剩余 ${sessionQueue.length} 条</span>
            <span>已完成 ${sessionCompleted} / ${total}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${pct}%"></div>
          </div>
        </div>

        <div class="flashcard-scene${isFlipped ? ' is-flipped' : ''}" id="active-flashcard-scene">
          <div class="flashcard-inner" id="active-flashcard" tabindex="0" role="button" aria-label="翻转复习卡片">
            <!-- 卡片正面 -->
            <div class="flashcard-face flashcard-face-front">
              <div>
                <div class="flashcard-top-meta">
                  <div class="tag-list">
                    <span class="tag-chip category-chip">${escapeHtml(currentItem.category)}</span>
                    ${(currentItem.tags || [])
                      .map((t) => `<span class="tag-chip">${escapeHtml(t)}</span>`)
                      .join('')}
                  </div>
                  <span class="tiny-label" style="font-size:12px;color:var(--text-muted);">${escapeHtml(
                    getStageLabel(currentItem.srs)
                  )}</span>
                </div>

                <div class="flashcard-front-body">
                  <h2 class="flashcard-term">${escapeHtml(currentItem.term)}</h2>
                  ${
                    currentItem.phonetic
                      ? `<div class="phonetic" style="margin-bottom:14px;">${escapeHtml(currentItem.phonetic)}</div>`
                      : ''
                  }
                  ${
                    currentItem.contextSentence
                      ? `<blockquote class="context-quote" style="margin-top:12px;">${highlightTermInSentence(
                          currentItem.contextSentence,
                          currentItem.term
                        )}</blockquote>`
                      : ''
                  }
                </div>
              </div>
              <div class="flashcard-hint">点击卡片任意位置，或按 <span class="kbd-hint">[Space]</span> 翻转查看释义与拆解</div>
            </div>

            <!-- 卡片背面 -->
            <div class="flashcard-face flashcard-face-back">
              <div>
                <div class="flashcard-back-head">
                  <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;">
                    <h3 class="flashcard-back-term">${escapeHtml(currentItem.term)}</h3>
                    ${
                      currentItem.phonetic
                        ? `<span class="phonetic">${escapeHtml(currentItem.phonetic)}</span>`
                        : ''
                    }
                  </div>
                  <span class="tag-chip category-chip">${escapeHtml(currentItem.category)}</span>
                </div>

                <div class="meaning-block">
                  <span class="section-label">语境中文释义</span>
                  <p class="meaning-zh">${escapeHtml(currentItem.zh_meaning)}</p>
                </div>
                ${
                  currentItem.en_meaning
                    ? `<div class="meaning-block"><span class="section-label">英文释义</span><p class="meaning-en">${escapeHtml(
                        currentItem.en_meaning
                      )}</p></div>`
                    : ''
                }
                ${
                  currentItem.usage_note
                    ? `<div class="meaning-block"><span class="section-label">用法与语法拆解</span><p class="usage-note">${escapeHtml(
                        currentItem.usage_note
                      )}</p></div>`
                    : ''
                }
              </div>

              <div>
                ${
                  currentItem.sourceFile
                    ? `<div class="source-footnote">来源：${escapeHtml(currentItem.sourceFile)} · 第 ${
                        currentItem.sourcePage || 1
                      } 页</div>`
                    : ''
                }
                <div class="flashcard-hint" style="margin-top:12px;">再次点击卡片或按 <span class="kbd-hint">[Space]</span> 可翻回正面</div>
              </div>
            </div>
          </div>
        </div>

        <div class="flashcard-actions-wrap">
          <div id="flashcard-reveal-cta" class="${isFlipped ? 'hidden' : ''}" style="text-align:center;">
            <button type="button" class="btn btn-primary" id="flip-card-btn">翻转查看答案与解析</button>
          </div>
          <div id="flashcard-rating-bar" class="review-rating-bar${isFlipped ? '' : ' hidden'}">
            <button type="button" class="rating-btn again" data-rate="again">
              <span class="rating-btn-title">忘记</span>
              <span class="rating-btn-sub">重置间隔 · ${intervals.againDays} 天后 [1]</span>
            </button>
            <button type="button" class="rating-btn hard" data-rate="hard">
              <span class="rating-btn-title">模糊</span>
              <span class="rating-btn-sub">短距巩固 · ${intervals.hardDays} 天后 [2]</span>
            </button>
            <button type="button" class="rating-btn good" data-rate="good">
              <span class="rating-btn-title">熟练</span>
              <span class="rating-btn-sub">延长间隔 · ${intervals.goodDays} 天后 [3]</span>
            </button>
          </div>
        </div>
      </div>
    `;

    function setFlippedState(nextFlipped) {
      isFlipped = nextFlipped;
      const scene = flashcardPanel.querySelector('#active-flashcard-scene');
      const revealCta = flashcardPanel.querySelector('#flashcard-reveal-cta');
      const ratingBar = flashcardPanel.querySelector('#flashcard-rating-bar');
      scene?.classList.toggle('is-flipped', isFlipped);
      revealCta?.classList.toggle('hidden', isFlipped);
      ratingBar?.classList.toggle('hidden', !isFlipped);
    }

    flashcardPanel.querySelector('#active-flashcard')?.addEventListener('click', () => {
      setFlippedState(!isFlipped);
    });

    flashcardPanel.querySelector('#flip-card-btn')?.addEventListener('click', () => {
      setFlippedState(true);
    });

    flashcardPanel.querySelectorAll('[data-rate]').forEach((btn) => {
      btn.addEventListener('click', () => handleRate(btn.getAttribute('data-rate')));
    });
  }

  async function handleGenerateQuiz() {
    const items = getItems();
    const chosen = items.filter((i) => selectedQuizIds.has(i.id));
    if (chosen.length === 0) {
      onToast?.('请至少选择 1 条语料（推荐 3~5 条）', 'error');
      return;
    }

    quizLoading = true;
    quizError = '';
    renderStoryPanel();

    try {
      const apiConfig = getApiConfig();
      quizResult = await generateContextQuiz({
        apiConfig,
        items: chosen,
        mode: quizMode,
      });
      quizLoading = false;
      renderStoryPanel();
      onToast?.('AI 语境串词材料生成完成', 'success');
    } catch (err) {
      quizLoading = false;
      quizError = err.message || '生成失败，请检查 API 配置';
      renderStoryPanel();
    }
  }

  function renderStoryPanel() {
    const items = getItems();
    ensureQuizSelection();

    if (items.length === 0) {
      storyPanel.innerHTML = `
        <div class="empty-card">
          <h3>暂无语料可供串词</h3>
          <p>请先在【PDF 阅读】中收集 3~5 条语料，AI 将为你自动编织语境短文或完形填空题。</p>
          <button type="button" class="btn btn-primary" id="story-go-reader-btn">前往 PDF 阅读</button>
        </div>
      `;
      storyPanel
        .querySelector('#story-go-reader-btn')
        ?.addEventListener('click', () => onJumpToReader?.());
      return;
    }

    const now = Date.now();
    const dueItems = items.filter((i) => isDueForReview(i, now));
    const displayPool = [
      ...dueItems,
      ...items.filter((i) => !isDueForReview(i, now)),
    ].slice(0, 18);

    const chipsHtml = displayPool
      .map((item) => {
        const selected = selectedQuizIds.has(item.id);
        const isDue = isDueForReview(item, now);
        return `
          <button type="button" class="word-pick-chip${selected ? ' selected' : ''}" data-pick-id="${escapeHtml(
            item.id
          )}">
            <span>${escapeHtml(item.term)}</span>
            ${isDue ? '<span class="tiny-label" style="font-size:10px;color:var(--accent-color);">到期</span>' : ''}
          </button>
        `;
      })
      .join('');

    storyPanel.innerHTML = `
      <div class="story-panel">
        <div class="editorial-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div>
              <h3 style="margin:0 0 4px;font-size:16px;">AI 语境串词测试</h3>
              <p class="form-help">默认已为你勾选今日待复习的 3~5 条语料（可点击词条自由增删，建议 3~5 条）。</p>
            </div>
            <button type="button" class="btn btn-sm" id="auto-pick-btn">随机换一组 (3~5条)</button>
          </div>

          <div class="story-word-picker">${chipsHtml}</div>

          <div class="story-controls">
            <div class="radio-pill-group">
              <button type="button" class="radio-pill${quizMode === 'reading' ? ' active' : ''}" data-quiz-mode="reading">英文微阅读短文</button>
              <button type="button" class="radio-pill${quizMode === 'cloze' ? ' active' : ''}" data-quiz-mode="cloze">语境完形填空题</button>
            </div>
            <button type="button" class="btn btn-primary" id="generate-quiz-btn" ${
              quizLoading || selectedQuizIds.size === 0 ? 'disabled' : ''
            }>
              ${quizLoading ? 'AI 正在编织语境…' : `生成串词材料（已选 ${selectedQuizIds.size} 条）`}
            </button>
          </div>
        </div>

        ${
          quizError
            ? `
          <div class="inline-notice error">
            <span>${escapeHtml(quizError)}</span>
            <button type="button" class="btn btn-sm" id="quiz-open-api-btn">检查 API 设置</button>
          </div>
        `
            : ''
        }

        ${
          quizLoading
            ? `
          <div class="skeleton-card" aria-busy="true">
            <div class="skeleton-status-row">
              <span class="skeleton-dot"></span>
              <span>大模型正在将所选语料自然融入一篇连贯英文短文中，请稍候…</span>
            </div>
            <div class="skeleton-line lg" style="width:46%;"></div>
            <div class="skeleton-group">
              <div class="skeleton-line" style="width:100%;"></div>
              <div class="skeleton-line" style="width:96%;"></div>
              <div class="skeleton-line" style="width:92%;"></div>
              <div class="skeleton-line" style="width:88%;"></div>
              <div class="skeleton-line" style="width:74%;"></div>
            </div>
            <div class="skeleton-pills-row">
              <div class="skeleton-pill" style="width:92px;"></div>
              <div class="skeleton-pill" style="width:84px;"></div>
            </div>
          </div>
        `
            : ''
        }

        ${
          quizResult && !quizLoading
            ? `
          <article class="editorial-card">
            <span class="section-label">${quizMode === 'cloze' ? '语境完形填空' : '语境微阅读材料'}</span>
            <h3 class="story-article-title">${escapeHtml(quizResult.title)}</h3>
            ${
              quizMode === 'cloze' && quizResult.word_bank.length > 0
                ? `<div class="word-bank-box"><strong>候选词库：</strong>${quizResult.word_bank
                    .map((w) => `<span class="tag-chip" style="margin:2px 4px;">${escapeHtml(w)}</span>`)
                    .join('')}</div>`
                : ''
            }
            <div class="story-passage">${formatPassageHtml(quizResult.passage, quizMode)}</div>

            <details class="answer-details">
              <summary>展开参考答案、逐项解析与中文译文</summary>
              <div class="answer-body">
                ${
                  quizResult.answers.length > 0
                    ? `
                  <span class="section-label">目标语料解析</span>
                  <div style="margin-bottom:14px;">
                    ${quizResult.answers
                      .map(
                        (a) =>
                          `<div class="answer-item"><strong>(${escapeHtml(a.index)}) ${escapeHtml(
                            a.term
                          )}</strong>：${escapeHtml(a.explanation)}</div>`
                      )
                      .join('')}
                  </div>
                `
                    : ''
                }
                ${
                  quizResult.translation
                    ? `<span class="section-label">参考中文译文</span><p style="margin:4px 0 0;color:var(--text-secondary);">${escapeHtml(
                        quizResult.translation
                      )}</p>`
                    : ''
                }
              </div>
            </details>
          </article>
        `
            : ''
        }
      </div>
    `;

    storyPanel.querySelectorAll('[data-pick-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-pick-id');
        if (selectedQuizIds.has(id)) {
          selectedQuizIds.delete(id);
        } else if (selectedQuizIds.size >= 8) {
          onToast?.('单次串词建议不超过 8 条，以保证文章自然流畅', 'info');
          return;
        } else {
          selectedQuizIds.add(id);
        }
        renderStoryPanel();
      });
    });

    storyPanel.querySelectorAll('[data-quiz-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        quizMode = btn.getAttribute('data-quiz-mode');
        renderStoryPanel();
      });
    });

    storyPanel.querySelector('#auto-pick-btn')?.addEventListener('click', () => {
      const shuffled = [...displayPool].sort(() => Math.random() - 0.5);
      const count = Math.min(5, Math.max(3, Math.min(shuffled.length, 5)));
      selectedQuizIds = new Set(shuffled.slice(0, count).map((i) => i.id));
      renderStoryPanel();
    });

    storyPanel.querySelector('#generate-quiz-btn')?.addEventListener('click', handleGenerateQuiz);
    storyPanel
      .querySelector('#quiz-open-api-btn')
      ?.addEventListener('click', () => onOpenApiSettings?.());
  }

  function switchMode(mode) {
    activeMode = mode;
    subTabs.forEach((tab) => {
      tab.classList.toggle('active', tab.getAttribute('data-review-mode') === mode);
    });
    flashcardPanel.classList.toggle('hidden', mode !== 'flashcard');
    storyPanel.classList.toggle('hidden', mode !== 'story');
    renderHeaderStats();
    if (mode === 'flashcard') {
      renderFlashcard();
    } else {
      renderStoryPanel();
    }
  }

  subTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      switchMode(tab.getAttribute('data-review-mode'));
    });
  });

  // 翻卡键盘快捷键（仅在复习视图翻卡模式生效）
  document.addEventListener('keydown', (e) => {
    const reviewView = document.getElementById('view-review');
    if (!reviewView.classList.contains('active') || activeMode !== 'flashcard') return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (sessionQueue.length === 0) return;

    if (e.code === 'Space') {
      e.preventDefault();
      isFlipped = !isFlipped;
      const scene = flashcardPanel.querySelector('#active-flashcard-scene');
      const revealCta = flashcardPanel.querySelector('#flashcard-reveal-cta');
      const ratingBar = flashcardPanel.querySelector('#flashcard-rating-bar');
      if (scene) {
        scene.classList.toggle('is-flipped', isFlipped);
        revealCta?.classList.toggle('hidden', isFlipped);
        ratingBar?.classList.toggle('hidden', !isFlipped);
      } else {
        renderFlashcard();
      }
    } else if (isFlipped && e.key === '1') {
      handleRate('again');
    } else if (isFlipped && e.key === '2') {
      handleRate('hard');
    } else if (isFlipped && e.key === '3') {
      handleRate('good');
    }
  });

  function onEnterView() {
    rebuildFlashcardQueue({ forceAll: false });
    ensureQuizSelection();
    renderHeaderStats();
    switchMode(activeMode);
  }

  function refresh({ rebuildQueue = false } = {}) {
    if (rebuildQueue) {
      rebuildFlashcardQueue({ forceAll: false });
      ensureQuizSelection();
    }
    renderHeaderStats();
    if (activeMode === 'flashcard') {
      renderFlashcard();
    } else {
      renderStoryPanel();
    }
  }

  return { onEnterView, refresh };
}
