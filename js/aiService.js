import { CATEGORIES } from './constants.js';

const ANALYSIS_SYSTEM_PROMPT = `你是一位资深外语阅读与语言学导师，擅长结合上下文精准解析外语词汇、地道短语、学术表达、长难句与专业术语。

请严格只返回一个合法的纯 JSON 对象，不要输出任何 Markdown 代码块包裹、前缀说明或后缀解释。JSON 必须包含以下全部字段：
{
  "term": "选中的词、短语或句子",
  "phonetic": "音标（仅单词需要，例如 /ˌser.ənˈdɪp.ə.ti/；短语或句子请返回空字符串 \"\"）",
  "zh_meaning": "结合当前上下文语境的精准、地道中文释义",
  "en_meaning": "简洁、自然的英文释义",
  "usage_note": "结合原句的用法说明、搭配辨析；若选中的是长难句，则给出清晰的主干与从句语法拆解",
  "category": "必须严格从以下 5 项中选一个最匹配的分类：核心词汇、地道短语、学术表达、长难句、专业术语",
  "tags": ["1-2个简洁的中文主题细分标签，例如：经济学、批判性思维、高频动词"]
}`;

const QUIZ_SYSTEM_PROMPT = `你是一位外语教学命题专家。请根据用户提供的若干目标外语语料，编写一段自然流畅、逻辑连贯的英文短文（约 120-200 词），将所有目标语料自然融入语境中。

请严格只返回一个合法的纯 JSON 对象，不要输出任何 Markdown 代码块包裹或多余解释：
{
  "title": "短文英文标题",
  "passage": "英文正文。若题型为 reading，请用 **目标语料** 加粗标出融入的目标表达；若题型为 cloze（完形填空），请将每个目标语料替换为带序号的空格如 ___(1)___、___(2)___。",
  "word_bank": ["若为 cloze 题型，提供打乱顺序的候选词/短语列表；若为 reading 题型可为空数组"],
  "translation": "全文自然流畅的中文参考译文",
  "answers": [
    {
      "index": 1,
      "term": "对应的目标语料（及文中变形，如有）",
      "explanation": "结合本题语境的简明中文解析"
    }
  ]
}`;

/**
 * 归一化 OpenAI 兼容 Chat Completions 接口地址。
 */
export function buildChatCompletionsUrl(baseUrl) {
  const cleaned = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) {
    throw new Error('请先在【API 设置】中填写 API Base URL。');
  }
  if (/\/chat\/completions$/i.test(cleaned)) {
    return cleaned;
  }
  return `${cleaned}/chat/completions`;
}

/**
 * 容错解析大模型返回的 JSON 文本：
 * - 自动剥离 <think>...</think> 推理标签
 * - 自动剥离 ```json ... ``` 或 ``` ... ``` 代码块包裹
 * - 若前后仍有解释文字，尝试提取首尾大括号间的合法 JSON
 */
export function parseAiJsonResponse(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('模型返回内容为空。');
  }

  let cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();

  // 剥离 markdown 代码块包裹
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    // 尝试提取最外层 JSON 对象
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const candidate = cleaned.slice(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(candidate);
      } catch (err) {
        throw new Error(`无法解析模型返回的 JSON：${err.message}`);
      }
    }
    throw new Error('模型返回的内容不是有效的 JSON 格式。');
  }
}

/**
 * 校验并规范化划词解析 JSON 字段。
 */
export function normalizeAnalysisResult(parsed, fallbackTerm = '') {
  const obj = parsed && typeof parsed === 'object' ? parsed : {};
  const term = String(obj.term || fallbackTerm || '').trim();
  const phonetic = typeof obj.phonetic === 'string' ? obj.phonetic.trim() : '';
  const zh_meaning = String(obj.zh_meaning || '').trim() || '（暂无中文释义）';
  const en_meaning = String(obj.en_meaning || '').trim() || '';
  const usage_note = String(obj.usage_note || '').trim() || '';

  let category = String(obj.category || '').trim();
  if (!CATEGORIES.includes(category)) {
    const matched = CATEGORIES.find((c) => category.includes(c));
    if (matched) {
      category = matched;
    } else if (term.split(/\s+/).length >= 8) {
      category = '长难句';
    } else if (term.split(/\s+/).length >= 2) {
      category = '地道短语';
    } else {
      category = '核心词汇';
    }
  }

  let tags = [];
  if (Array.isArray(obj.tags)) {
    tags = obj.tags
      .map((t) => String(t).trim())
      .filter(Boolean)
      .slice(0, 3);
  } else if (typeof obj.tags === 'string' && obj.tags.trim()) {
    tags = obj.tags
      .split(/[,，、;；]/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 3);
  }
  if (tags.length === 0) {
    tags = ['阅读积累'];
  }

  return {
    term,
    phonetic,
    zh_meaning,
    en_meaning,
    usage_note,
    category,
    tags,
  };
}

async function requestChatCompletion({ apiConfig, messages, temperature = 0.3, expectJson = true }) {
  if (!apiConfig?.apiKey && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(apiConfig?.baseUrl || '')) {
    throw new Error('尚未配置 API Key，请点击右上角【API 设置】完成配置。');
  }

  const url = buildChatCompletionsUrl(apiConfig.baseUrl);
  const headers = {
    'Content-Type': 'application/json',
  };
  if (apiConfig.apiKey) {
    headers.Authorization = `Bearer ${apiConfig.apiKey}`;
  }

  const makePayload = (includeResponseFormat) => {
    const body = {
      model: apiConfig.model || 'gpt-4o-mini',
      messages,
      temperature,
    };
    if (includeResponseFormat && expectJson && apiConfig.useJsonFormat !== false) {
      body.response_format = { type: 'json_object' };
    }
    return body;
  };

  const doFetch = async (includeResponseFormat) => {
    const resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(makePayload(includeResponseFormat)),
    });
    const text = await resp.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-json error body
    }
    return { ok: resp.ok, status: resp.status, text, json };
  };

  let res = await doFetch(true);

  // 部分 OpenAI 兼容端点或老模型不支持 response_format，遇到 400 自动降级重试一次
  if (!res.ok && res.status === 400 && expectJson && apiConfig.useJsonFormat !== false) {
    const errMsg = JSON.stringify(res.json || res.text || '');
    if (/response_format|json_object/i.test(errMsg)) {
      res = await doFetch(false);
    }
  }

  if (!res.ok) {
    const detail =
      res.json?.error?.message ||
      res.json?.message ||
      (res.text ? res.text.slice(0, 220) : `HTTP ${res.status}`);
    throw new Error(`API 请求失败 (${res.status})：${detail}`);
  }

  const content = res.json?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') {
    throw new Error('API 返回结构异常，未找到 choices[0].message.content。');
  }
  return content;
}

export async function analyzeSelection({ apiConfig, selectedText, contextSentence }) {
  const userPrompt = [
    `选中的目标内容：\n${selectedText}`,
    contextSentence ? `所在上下文原句：\n${contextSentence}` : '',
    '请严格按要求返回纯 JSON。',
  ]
    .filter(Boolean)
    .join('\n\n');

  const rawContent = await requestChatCompletion({
    apiConfig,
    messages: [
      { role: 'system', content: ANALYSIS_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.25,
    expectJson: true,
  });

  const parsed = parseAiJsonResponse(rawContent);
  return normalizeAnalysisResult(parsed, selectedText);
}

export async function generateContextQuiz({ apiConfig, items, mode = 'reading' }) {
  const modeDesc =
    mode === 'cloze'
      ? 'cloze（完形填空题：将文中目标语料替换为 ___(1)___、___(2)___ 等序号空缺，并提供打乱顺序的 word_bank）'
      : 'reading（英文微阅读材料：在正文中用 **目标语料** 加粗标出这些表达）';

  const listText = items
    .map(
      (item, idx) =>
        `${idx + 1}. 语料: ${item.term} | 中文释义: ${item.zh_meaning} | 分类: ${item.category}`
    )
    .join('\n');

  const userPrompt = `题型要求：${modeDesc}\n\n请将以下 ${items.length} 条目标语料全部自然融入一篇简短、有深度的英文短文中：\n${listText}\n\n请严格按要求返回纯 JSON。`;

  const rawContent = await requestChatCompletion({
    apiConfig,
    messages: [
      { role: 'system', content: QUIZ_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.65,
    expectJson: true,
  });

  const parsed = parseAiJsonResponse(rawContent);
  return {
    title: String(parsed.title || 'Context Practice').trim(),
    passage: String(parsed.passage || '').trim(),
    word_bank: Array.isArray(parsed.word_bank)
      ? parsed.word_bank.map((w) => String(w).trim()).filter(Boolean)
      : [],
    translation: String(parsed.translation || '').trim(),
    answers: Array.isArray(parsed.answers)
      ? parsed.answers.map((a, idx) => ({
          index: a.index ?? idx + 1,
          term: String(a.term || '').trim(),
          explanation: String(a.explanation || '').trim(),
        }))
      : [],
  };
}

export async function testApiConnection(apiConfig) {
  const content = await requestChatCompletion({
    apiConfig,
    messages: [
      { role: 'system', content: 'Reply with JSON: {"ok": true}' },
      { role: 'user', content: 'ping' },
    ],
    temperature: 0,
    expectJson: false,
  });
  return Boolean(content && content.trim());
}
