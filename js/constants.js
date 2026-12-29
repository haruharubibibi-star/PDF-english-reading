export const CATEGORIES = [
  '核心词汇',
  '地道短语',
  '学术表达',
  '长难句',
  '专业术语',
];

export const CATEGORY_HIGHLIGHT_MAP = {
  核心词汇: { key: 'core-vocab', cssVar: '--hl-core-vocab', label: '核心词汇' },
  地道短语: { key: 'idiom', cssVar: '--hl-idiom', label: '地道短语' },
  学术表达: { key: 'academic', cssVar: '--hl-academic', label: '学术表达' },
  长难句: { key: 'long-sentence', cssVar: '--hl-long-sentence', label: '长难句' },
  专业术语: { key: 'terminology', cssVar: '--hl-terminology', label: '专业术语' },
};

export function getCategoryHighlightMeta(category) {
  return CATEGORY_HIGHLIGHT_MAP[category] || CATEGORY_HIGHLIGHT_MAP['核心词汇'];
}

export const THEMES = [
  {
    id: 'butter-yellow',
    name: '奶油暖黄',
    subtitle: '默认 · 温润纸感',
    swatches: ['#FCF7E6', '#FFFDF5', '#F2DF80', '#4D9A6E'],
  },
  {
    id: 'ivory-paper',
    name: '素笺象牙白',
    subtitle: '清爽书页 · 朱砂点缀',
    swatches: ['#FAF8F5', '#FFFFFF', '#F5E2DE', '#B8564F'],
  },
  {
    id: 'celadon-mist',
    name: '青瓷薄荷绿',
    subtitle: '护眼淡青 · 沉静阅读',
    swatches: ['#F2F7F4', '#FBFDFB', '#D6EBDF', '#4B8366'],
  },
  {
    id: 'oat-fog',
    name: '晨雾燕麦灰',
    subtitle: '低饱和灰 · 冷静克制',
    swatches: ['#F4F5F7', '#FFFFFF', '#DFE7F2', '#526E91'],
  },
];

export const FONT_SIZE_MIN = 14;
export const FONT_SIZE_MAX = 30;
export const FONT_SIZE_STEP = 1;

export const DEFAULT_APPEARANCE = {
  theme: 'butter-yellow',
  fontSize: 18,
  lineHeight: 1.75,
  customCss: '',
  showHighlights: true,
};

export const DEFAULT_API_CONFIG = {
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  useJsonFormat: true,
};

export const API_PRESETS = [
  {
    label: '智谱 AI (免费)',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
  },
  {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    label: 'Gemini (OpenAI 兼容)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
  },
  {
    label: '本地 Ollama',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:7b',
  },
];

export const STORAGE_KEYS = {
  API_CONFIG: 'ai_corpus_api_config',
  APPEARANCE: 'ai_corpus_appearance',
  CORPUS: 'ai_corpus_items',
};
