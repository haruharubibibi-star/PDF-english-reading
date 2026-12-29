import {
  DEFAULT_APPEARANCE,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  THEMES,
} from './constants.js';
import { saveAppearance } from './storage.js';

function clampFontSize(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return DEFAULT_APPEARANCE.fontSize;
  return Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, Math.round(num)));
}

export function applyAppearanceToDom(appearance) {
  const cfg = { ...DEFAULT_APPEARANCE, ...(appearance || {}) };
  const fontSize = clampFontSize(cfg.fontSize);

  document.documentElement.setAttribute('data-theme', cfg.theme);
  document.documentElement.style.setProperty('--reading-font-size', `${fontSize}px`);
  document.documentElement.style.setProperty('--font-size-body', `${fontSize}px`);
  document.documentElement.style.setProperty('--line-height-body', String(cfg.lineHeight));

  let styleEl = document.getElementById('custom-user-css');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'custom-user-css';
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = cfg.customCss || '';
}

export function createAppearanceController({ initialAppearance, onToast }) {
  let state = {
    ...DEFAULT_APPEARANCE,
    ...(initialAppearance || {}),
    fontSize: clampFontSize(initialAppearance?.fontSize ?? DEFAULT_APPEARANCE.fontSize),
  };

  const modal = document.getElementById('appearance-modal');
  const themeGrid = document.getElementById('theme-option-grid');
  const fontSizeSlider = document.getElementById('font-size-slider');
  const fontSizeValue = document.getElementById('font-size-value');
  const fontStepBtns = modal.querySelectorAll('[data-font-step]');
  const lineHeightSlider = document.getElementById('line-height-slider');
  const lineHeightValue = document.getElementById('line-height-value');
  const customCssInput = document.getElementById('custom-css-input');
  const saveCssBtn = document.getElementById('save-custom-css-btn');
  const resetCssBtn = document.getElementById('reset-custom-css-btn');
  const closeBtns = modal.querySelectorAll('[data-close-modal="appearance"]');

  function renderThemeOptions() {
    themeGrid.innerHTML = '';
    for (const theme of THEMES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `theme-option${state.theme === theme.id ? ' active' : ''}`;
      btn.dataset.themeId = theme.id;

      const swatchesHtml = theme.swatches
        .map((hex) => `<span class="swatch" style="background-color:${hex}"></span>`)
        .join('');

      btn.innerHTML = `
        <div class="theme-swatches">${swatchesHtml}</div>
        <div>
          <div class="theme-option-name">${theme.name}</div>
          <div class="theme-option-sub">${theme.subtitle}</div>
        </div>
      `;

      btn.addEventListener('click', async () => {
        state = { ...state, theme: theme.id };
        applyAppearanceToDom(state);
        renderThemeOptions();
        await saveAppearance(state);
        onToast?.(`已切换主题：${theme.name}`, 'success');
      });

      themeGrid.appendChild(btn);
    }
  }

  function syncFontControls() {
    const size = clampFontSize(state.fontSize);
    fontSizeSlider.value = String(size);
    fontSizeValue.textContent = `${size}px`;
    fontStepBtns.forEach((btn) => {
      const delta = Number(btn.getAttribute('data-font-step'));
      btn.disabled =
        (delta < 0 && size <= FONT_SIZE_MIN) || (delta > 0 && size >= FONT_SIZE_MAX);
    });
  }

  function syncControls() {
    syncFontControls();
    lineHeightSlider.value = String(state.lineHeight);
    lineHeightValue.textContent = Number(state.lineHeight).toFixed(2);
    customCssInput.value = state.customCss || '';
    renderThemeOptions();
  }

  async function updateFontSize(nextVal) {
    const clamped = clampFontSize(nextVal);
    if (clamped === state.fontSize) {
      syncFontControls();
      return;
    }
    state = { ...state, fontSize: clamped };
    syncFontControls();
    applyAppearanceToDom(state);
    await saveAppearance(state);
  }

  fontSizeSlider.addEventListener('input', () => {
    updateFontSize(Number(fontSizeSlider.value));
  });

  fontStepBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const delta = Number(btn.getAttribute('data-font-step')) || 0;
      updateFontSize(state.fontSize + delta);
    });
  });

  lineHeightSlider.addEventListener('input', async () => {
    const val = Number(lineHeightSlider.value);
    state = { ...state, lineHeight: val };
    lineHeightValue.textContent = val.toFixed(2);
    applyAppearanceToDom(state);
    await saveAppearance(state);
  });

  saveCssBtn.addEventListener('click', async () => {
    state = { ...state, customCss: customCssInput.value };
    applyAppearanceToDom(state);
    await saveAppearance(state);
    onToast?.('自定义 CSS 已注入并保存', 'success');
  });

  resetCssBtn.addEventListener('click', async () => {
    state = { ...state, customCss: '' };
    customCssInput.value = '';
    applyAppearanceToDom(state);
    await saveAppearance(state);
    onToast?.('已重置自定义 CSS', 'success');
  });

  function open() {
    syncControls();
    modal.classList.remove('hidden');
  }

  function close() {
    modal.classList.add('hidden');
  }

  function setShowHighlights(visible) {
    state = { ...state, showHighlights: visible !== false };
    return saveAppearance(state);
  }

  closeBtns.forEach((btn) => btn.addEventListener('click', close));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });

  applyAppearanceToDom(state);
  syncControls();

  return { open, close, setShowHighlights, updateFontSize, getState: () => state };
}
