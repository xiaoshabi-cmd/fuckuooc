const fs = require('fs');
const path = require('path');
const {
    API_KEY,
    MODEL_NAME,
    VISION_MODEL,
    API_BASE_URL,
    CAPABILITIES,
    PROVIDER
} = require('./config');

// ============================================================
// 统一的大模型调用层
// 三个业务场景（客观题识图 / 主观题生成 / 填空题识图）共用同一条
// 请求-重试-解析链路，只是提示词和输入形态不同。
// ============================================================

const REQUEST_TIMEOUT_MS = 600000;
const DEFAULT_MAX_RETRIES = 1;
const BASE_BACKOFF_MS = 1000;
const ERROR_BODY_LIMIT = 300;

const QUIZ_PROMPT = '请仔细阅读图片中的题干和所有选项，分析并找出正确答案。如果选项前面是方框，就是多选题，圆框就是单选题。做题之前，你需要先判断这个题是单选题还是多选题。只要求返回一个 JSON 对象。如果这道题只需要一个答案或者只有一个正确答案，请放在数组 answers 里面。只返回一个 JSON，不要输出任何解释或者 markdown 代码块包裹。\n例如：{"answers":["A","C"]}。如果你无论如何都无法确定并且真的找不到，才返回 {"answers":[]}';

const SUBJECTIVE_PROMPT_HEADER = [
    '你是课程作业答题助手。',
    '请根据题目直接生成可提交的中文答案。',
    '只返回一个 JSON 对象，不要输出解释或 markdown。',
    '格式固定为 {"answers":["答案1","答案2"]}。'
];

const TEXT_FROM_IMAGE_PROMPT = [
    '请仔细阅读图片中的题目，并给出可直接填写到页面中的答案。',
    '如果有多个空，按照从前到后的顺序返回。',
    '只返回一个 JSON 对象，不要输出解释或 markdown。',
    '格式固定为 {"answers":["答案1","答案2"]}。'
];

// 运行时能力状态：首次请求后自适应，避免对不支持的端点反复试错
const runtime = {
    // 'unknown' | 'supported' | 'unsupported'
    vision: 'unknown',
    // 是否携带 thinking / reasoning_effort（仅方舟等支持该扩展的参数）
    thinking: CAPABILITIES.thinking === true
};

function getRuntimeCapabilities() {
    return { ...runtime, provider: PROVIDER.id, providerLabel: PROVIDER.label };
}

function resetRuntimeCapabilities() {
    runtime.vision = 'unknown';
    runtime.thinking = CAPABILITIES.thinking === true;
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// 指数退避 + 抖动，避免与平台风控节奏撞死
function backoffDelay(attempt) {
    const base = BASE_BACKOFF_MS * Math.pow(2, Math.max(0, attempt - 1));
    return Math.min(15000, base + Math.round(Math.random() * 300));
}

function truncate(text, limit = ERROR_BODY_LIMIT) {
    const value = String(text || '').replace(/\s+/g, ' ').trim();
    return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

// 端点明确表示“不接受图像输入”时才算能力不支持
function isVisionUnsupportedError(status, bodyText) {
    if (status !== 400 && status !== 415 && status !== 422) return false;
    return /image_url|multimodal|vision|image.*not.*support|unsupported.*(image|content)/i.test(String(bodyText || ''));
}

// 从模型输出里尽力取出 JSON 对象，兼容 markdown 包裹和前置噪音
function extractJsonObject(text) {
    if (text == null) return null;
    const raw = String(text).trim();
    if (!raw) return null;

    const direct = safeParse(raw);
    if (direct) return direct;

    const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    return safeParse(match[0]);
}

function safeParse(text) {
    try {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

// 归一化答案数组：去空、转字符串、按需截断
function normalizeAnswers(value, maxCount) {
    if (!Array.isArray(value)) return [];
    const answers = value
        .map(item => String(item == null ? '' : item).trim())
        .filter(Boolean);
    if (!maxCount) return answers;
    return answers.slice(0, Math.max(1, maxCount));
}

// 推理模型（deepseek-reasoner 等）不接受采样参数，需主动剔除
function isReasoningModel(model) {
    return /reasoner|thinking|r1/i.test(String(model || ''));
}

function buildRequestMessages({ promptText, imageBase64 }) {
    if (!imageBase64) {
        return [{ role: 'user', content: promptText }];
    }
    return [{
        role: 'user',
        content: [
            { type: 'text', text: promptText },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${imageBase64}` } }
        ]
    }];
}

function buildRequestBody({ model, messages, temperature }) {
    const body = {
        model,
        stream: false,
        messages
    };

    if (!isReasoningModel(model)) {
        body.temperature = temperature;
        body.top_p = 1;
    }

    if (runtime.thinking) {
        body.thinking = { type: 'enabled' };
        body.reasoning_effort = 'high';
    }

    if (PROVIDER.id === 'deepseek' && model === 'deepseek-flash') {
        body.response_format = { type: 'json_object' };
        body.thinking = { type: runtime.thinking ? 'enabled' : 'disabled' };
    }
    return body;
}

// 单一请求入口：超时、HTTP 错误、网络错误、退避重试都在这里处理
async function requestChat({ model, promptText, imageBase64, temperature = 0, log, maxRetries = DEFAULT_MAX_RETRIES }) {
    const _log = log || console.log;

    if (!API_KEY) {
        _log('❌ 未配置 API_KEY，已跳过模型调用');
        return { ok: false, reason: 'missing_api_key' };
    }

    const messages = buildRequestMessages({ promptText, imageBase64 });
    const body = buildRequestBody({ model, messages, temperature });
    let lastError = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

        try {
            const resp = await fetch(API_BASE_URL, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${API_KEY}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(body),
                signal: controller.signal
            });

            const text = await resp.text();

            if (!resp.ok) {
                // 图像能力判定只在带图请求上做
                if (imageBase64 && isVisionUnsupportedError(resp.status, text)) {
                    runtime.vision = 'unsupported';
                    _log(`⚠️ 当前端点不支持图像输入（${PROVIDER.label}），本次识图跳过`);
                    return { ok: false, reason: 'vision_unsupported', status: resp.status };
                }

                lastError = { status: resp.status, body: truncate(text) };
                _log(`❌ HTTP ${resp.status}: ${truncate(text)}（第 ${attempt}/${maxRetries} 次）`);
                if (attempt < maxRetries) await sleep(backoffDelay(attempt));
                continue;
            }

            const data = safeParse(text);
            if (!data) {
                lastError = { status: resp.status, body: '响应不是合法 JSON' };
                _log(`❌ 响应不是合法 JSON（第 ${attempt}/${maxRetries} 次）`);
                if (attempt < maxRetries) await sleep(backoffDelay(attempt));
                continue;
            }

            if (imageBase64) runtime.vision = 'supported';
            return { ok: true, data };
        } catch (err) {
            const aborted = err && err.name === 'AbortError';
            lastError = { status: 0, body: aborted ? '请求超时' : String(err && err.message) };
            _log(`❌ ${aborted ? '请求超时' : `请求出错: ${err && err.message}`}（第 ${attempt}/${maxRetries} 次）`);
            if (attempt < maxRetries) await sleep(backoffDelay(attempt));
        } finally {
            clearTimeout(timer);
        }
    }

    return { ok: false, reason: 'exhausted', lastError };
}

// 把响应正文里的文本内容取出来（兼容字符串与分段数组两种形态）
function readMessageContent(data) {
    const content = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : undefined;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        const textPart = content.find(part => part && part.type === 'text') || content[0];
        return (textPart && textPart.text) || '';
    }
    return '';
}

function assertVisionAvailable(log) {
    if (runtime.vision !== 'unsupported') return true;
    const _log = log || console.log;
    _log(`⚠️ 已确认端点不支持图像：跳过识图，保留待复核状态（${PROVIDER.label}）`);
    return false;
}

function readImageAsBase64(imagePath) {
    if (Buffer.isBuffer(imagePath)) return imagePath.toString("base64");
    const absPath = path.resolve(imagePath);
    return fs.readFileSync(absPath).toString('base64');
}

// ============================================================
// 对外接口（签名保持不变，调用方无需改动）
// ============================================================

// 客观题：截图 -> 选项字母数组
async function getAnswersFromImage(imagePath, questionType = '选择题', log, options = {}) {
    const _log = log || console.log;
    const modelName = options.visionModel || VISION_MODEL;

    if (!assertVisionAvailable(_log)) return [];

    let imageBase64;
    try {
        imageBase64 = readImageAsBase64(imagePath);
    } catch (err) {
        _log('❌ 读取图片失败:', err.message);
        return [];
    }

    const promptText = QUIZ_PROMPT + (questionType ? `\n\n题型提示：${questionType}` : '');
    _log(`🤖 请求大模型识图（${modelName} / ${PROVIDER.label}）...`);

    const result = await requestChat({
        model: modelName,
        promptText,
        imageBase64,
        temperature: 0,
        log: _log
    });
    if (!result.ok) return [];

    const parsed = extractJsonObject(readMessageContent(result.data));
    if (!parsed) {
        _log('⚠️ 模型未返回可解析的 JSON');
        return [];
    }

    const answers = normalizeAnswers(parsed.answers);
    _log('✅ 答案:', answers);
    return answers;
}

// 主观题：纯文本 -> 答案数组
async function getSubjectiveAnswers(questionText, answerCount = 1, log, options = {}) {
    const _log = log || console.log;
    const modelName = options.model || MODEL_NAME;
    const limit = Math.max(1, answerCount);

    const promptText = [
        ...SUBJECTIVE_PROMPT_HEADER,
        `作答框数量: ${limit}`,
        '',
        '题目内容：',
        String(questionText || '')
    ].join('\n');

    _log(`🤖 请求主观题答案（${modelName}）...`);

    const result = await requestChat({
        model: modelName,
        promptText,
        temperature: 0.2,
        log: _log
    });
    if (!result.ok) return [];

    const parsed = extractJsonObject(readMessageContent(result.data));
    if (!parsed) return [];
    return normalizeAnswers(parsed.answers, limit);
}

// 填空 / 名词解释 / 问答 / 论述：截图 -> 文本答案数组
async function getTextAnswersFromImage(imagePath, questionType = '填空题', answerCount = 1, log, options = {}) {
    const _log = log || console.log;
    const modelName = options.visionModel || VISION_MODEL;
    const limit = Math.max(1, answerCount);

    if (!assertVisionAvailable(_log)) return [];

    let imageBase64;
    try {
        imageBase64 = readImageAsBase64(imagePath);
    } catch (err) {
        _log('❌ 读取图片失败:', err.message);
        return [];
    }

    const promptText = [
        ...TEXT_FROM_IMAGE_PROMPT,
        `题型提示：${questionType}`,
        `答案数量：${limit}`
    ].join('\n');

    _log(`🤖 请求文本答案识别（${modelName}）...`);

    const result = await requestChat({
        model: modelName,
        promptText,
        imageBase64,
        temperature: 0,
        log: _log
    });
    if (!result.ok) return [];

    const parsed = extractJsonObject(readMessageContent(result.data));
    if (!parsed) return [];
    return normalizeAnswers(parsed.answers, limit);
}

async function getChoiceAnswersFromText(text, type, log, options = {}) {
    const result = await requestChat({
        model: options.model || MODEL_NAME,
        promptText: [
            '判断题和单选题仅选一个字母，多选题每个选项单列。只输出 JSON 对象，格式为 {"answers":["A"]}。信息不足时返回 {"answers":[]}。',
            type, text.replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
        ].join('\n'),
        log
    });
    if (!result.ok) throw new Error('模型请求失败：' + (result.lastError?.status || result.reason));
    const parsed = extractJsonObject(readMessageContent(result.data));
    if (!Array.isArray(parsed?.answers)) throw new Error('模型未返回 answers 数组');
    const answers = normalizeAnswers(parsed.answers);
    if (!answers.length) throw new Error('模型未能判断该题');
    return answers;
}

module.exports = {
    getChoiceAnswersFromText,
    getAnswersFromImage,
    getSubjectiveAnswers,
    getTextAnswersFromImage,
    // 供测试与诊断使用
    extractJsonObject,
    normalizeAnswers,
    isVisionUnsupportedError,
    normalizeBaseUrl: require('./config').normalizeBaseUrl,
    buildRequestBody,
    isReasoningModel,
    getRuntimeCapabilities,
    resetRuntimeCapabilities
};
