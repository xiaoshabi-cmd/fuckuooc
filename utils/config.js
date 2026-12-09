const fs = require('fs');
const path = require('path');

// ============================================================
// 配置文件定位
// 优先级：FUCKUOOC_CONFIG_PATH > 项目根 config.txt
// GUI 打包后由主进程把路径指到 userData，避免写入只读的安装目录。
// ============================================================
const PROJECT_ROOT = path.join(__dirname, '..');
const EXAMPLE_CONFIG_PATH = path.join(PROJECT_ROOT, 'config.txt.example');

// 打包后 example 文件不随包分发，用内置模板兜底，保证首次保存仍带注释结构
const DEFAULT_CONFIG_TEMPLATE = [
    '# UOOC 账号',
    'USERNAME=',
    'PASSWORD=',
    '',
    '# LLM 配置（默认：DeepSeek 官方 API）',
    'API_KEY=',
    'MODEL=deepseek-chat',
    'RETRY_MODEL=deepseek-reasoner',
    'BASE_URL=https://api.deepseek.com/chat/completions',
    '',
    '# 运行设置',
    'HEADLESS=false',
    'SLOW_MO=100',
    'COURSE_CONCURRENCY=4',
    'MAX_COURSES=0',
    'BROWSER_CHANNEL=',
    '',
    '# 功能开关',
    'ENABLE_LEARNING=true',
    'ENABLE_DISCUSSION=false',
    'ENABLE_HOMEWORK=false',
    '',
    '# 评论设置',
    'DISCUSSION_INTERVAL_MS=65000',
    'DISCUSSION_MAX_POSTS=3',
    'DISCUSSION_SCAN_PAGES=1',
    'DISCUSSION_MAX_ROUNDS=5',
    '',
    '# 作业设置',
    'HOMEWORK_MAX_TASKS=0',
    '',
    '# GUI 设置',
    'CLOSE_BROWSER_ON_FINISH=false',
    'CLOSE_APP_ON_FINISH=false',
    'AUTO_SAVE_LOG=false',
    'START_MINIMIZED=false',
    ''
].join('\n');

function resolveConfigPath() {
    const fromEnv = String(process.env.FUCKUOOC_CONFIG_PATH || '').trim();
    if (fromEnv) return fromEnv;
    return path.join(PROJECT_ROOT, 'config.txt');
}

let activeConfigPath = resolveConfigPath();

function setConfigPath(nextPath) {
    if (nextPath) activeConfigPath = nextPath;
    return activeConfigPath;
}

function getConfigPath() {
    return activeConfigPath;
}

// ============================================================
// INI 读写（纯函数，便于单测）
// ============================================================

// 解析 INI 文本为普通对象；忽略注释与空行
function parseIni(text) {
    const out = {};
    if (!text) return out;
    for (const rawLine of String(text).split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const idx = line.indexOf('=');
        if (idx <= 0) continue;
        const key = line.slice(0, idx).trim();
        const value = line.slice(idx + 1).trim();
        if (key) out[key] = value;
    }
    return out;
}

// 把键值回写到原文本：保留注释、顺序和未知键，缺失的键追加到末尾
function mergeIni(text, values) {
    const source = String(text || '');
    const lines = source.split(/\r?\n/);
    const seen = new Set();
    const merged = lines.map(line => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return line;
        const idx = trimmed.indexOf('=');
        if (idx <= 0) return line;
        const key = trimmed.slice(0, idx).trim();
        if (!Object.prototype.hasOwnProperty.call(values, key)) return line;
        seen.add(key);
        return `${key}=${values[key]}`;
    });

    const missing = Object.keys(values).filter(key => !seen.has(key));
    if (missing.length > 0) {
        while (merged.length > 0 && merged[merged.length - 1] === '') merged.pop();
        merged.push('');
        for (const key of missing) merged.push(`${key}=${values[key]}`);
    }

    return merged.join('\n');
}

function readConfigText(filePath = activeConfigPath) {
    try {
        if (fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf-8');
    } catch {
        // 读取失败按“无配置”处理，由 validateConfig 报错
    }
    return null;
}

// 每次都重新读盘，供 GUI 保存后立即生效
function readConfig(filePath = activeConfigPath) {
    const text = readConfigText(filePath);
    if (text == null) return {};
    return parseIni(text);
}

// 回写配置：保留用户注释；文件不存在时以模板为底
function writeConfig(values, filePath = activeConfigPath) {
    const existing = readConfigText(filePath);
    const base = existing != null
        ? existing
        : (readConfigText(EXAMPLE_CONFIG_PATH) || DEFAULT_CONFIG_TEMPLATE);
    const merged = mergeIni(base, values);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, merged.endsWith('\n') ? merged : `${merged}\n`, 'utf-8');
    return filePath;
}

// ============================================================
// 端点与供应商
// ============================================================

// 补全到完整的 chat/completions 端点，避免“配了域名就 404”
function normalizeBaseUrl(raw) {
    const value = String(raw || '').trim();
    if (!value) return '';
    const stripped = value.replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(stripped)) return stripped;
    return `${stripped}/chat/completions`;
}

const PROVIDERS = [
    {
        id: 'deepseek',
        label: 'DeepSeek 官方',
        hostPattern: /(^|\.)api\.deepseek\.com$/i,
        defaults: { vision: false, thinking: false },
        hint: '官方接口默认按纯文本处理；若你的账号已开通多模态，可设 VISION_SUPPORTED=true 强制启用。'
    },
    {
        id: 'ark',
        label: '火山方舟',
        hostPattern: /(^|\.)ark\.cn-beijing\.volces\.com$/i,
        defaults: { vision: true, thinking: true },
        hint: '原项目主要在方舟 + doubao 下标定。'
    },
    {
        id: 'openai',
        label: 'OpenAI',
        hostPattern: /(^|\.)api\.openai\.com$/i,
        defaults: { vision: true, thinking: false },
        hint: '标准 OpenAI 兼容接口。'
    }
];

const CUSTOM_PROVIDER = {
    id: 'custom',
    label: '自定义端点',
    defaults: { vision: true, thinking: false },
    hint: '按 OpenAI 兼容接口处理，默认尝试多模态。'
};

// 解析 baseUrl 得到供应商能力默认值
function detectProvider(baseUrl) {
    let host = '';
    try {
        host = new URL(String(baseUrl || '')).hostname;
    } catch {
        return { ...CUSTOM_PROVIDER };
    }
    const hit = PROVIDERS.find(provider => provider.hostPattern.test(host));
    if (!hit) return { ...CUSTOM_PROVIDER };
    return { id: hit.id, label: hit.label, defaults: { ...hit.defaults }, hint: hit.hint };
}

// 真值解析：兼容 1/true/yes/on
function parseBoolean(value, defaultValue = false) {
    if (value == null || value === '') return defaultValue;
    return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function parseInteger(value, defaultValue = 0) {
    if (value == null || value === '') return defaultValue;
    const parsed = Number.parseInt(String(value).trim(), 10);
    return Number.isFinite(parsed) ? parsed : defaultValue;
}

// 显式覆盖优先于供应商推断
function resolveCapabilities(provider, cfg) {
    const visionRaw = String(cfg.VISION_SUPPORTED || '').trim();
    const thinkingRaw = String(cfg.THINKING_SUPPORTED || '').trim();
    return {
        vision: visionRaw === '' ? provider.defaults.vision : parseBoolean(visionRaw, provider.defaults.vision),
        thinking: thinkingRaw === '' ? provider.defaults.thinking : parseBoolean(thinkingRaw, provider.defaults.thinking)
    };
}

// ============================================================
// 配置快照（模块加载时读取一次）
// ============================================================
const cfg = readConfig();

function pickConfig(name) {
    return cfg[name] || process.env[name];
}

const USERNAME = cfg.USERNAME || process.env.UOOC_USERNAME || '';
const PASSWORD = cfg.PASSWORD || process.env.UOOC_PASSWORD || '';
const API_KEY = cfg.API_KEY || process.env.LLM_API_KEY || '';
const MODEL_NAME = cfg.MODEL || process.env.LLM_MODEL || 'deepseek-chat';
const RETRY_MODEL = cfg.RETRY_MODEL || process.env.LLM_RETRY_MODEL || MODEL_NAME;
const RAW_BASE_URL = cfg.BASE_URL || process.env.LLM_BASE_URL || 'https://api.deepseek.com/chat/completions';
const API_BASE_URL = normalizeBaseUrl(RAW_BASE_URL);

const PROVIDER = detectProvider(API_BASE_URL);
const CAPABILITIES = resolveCapabilities(PROVIDER, cfg);

const HEADLESS = parseBoolean(pickConfig('HEADLESS'), false);
const SLOW_MO = Math.max(0, parseInteger(pickConfig('SLOW_MO'), 100));
const COURSE_CONCURRENCY = Math.max(1, parseInteger(pickConfig('COURSE_CONCURRENCY'), 3));
const MAX_COURSES = Math.max(0, parseInteger(pickConfig('MAX_COURSES'), 0));
const COURSE_CENTER_URL = pickConfig('COURSE_CENTER_URL') || 'http://www.uooc.net.cn/home#/center/course/learn';
const BROWSER_CHANNEL = String(pickConfig('BROWSER_CHANNEL') || '').trim();
const ENABLE_CONSOLE_MENU = parseBoolean(pickConfig('ENABLE_CONSOLE_MENU'), true);
const ENABLE_LEARNING = parseBoolean(pickConfig('ENABLE_LEARNING'), true);
const ENABLE_DISCUSSION = parseBoolean(pickConfig('ENABLE_DISCUSSION'), false);
const ENABLE_HOMEWORK = parseBoolean(pickConfig('ENABLE_HOMEWORK'), false);
const ENABLE_TASK_WORKER = ENABLE_DISCUSSION || ENABLE_HOMEWORK;
const DISCUSSION_INTERVAL_MS = Math.max(1000, parseInteger(pickConfig('DISCUSSION_INTERVAL_MS'), 65000));
const DISCUSSION_MAX_POSTS = Math.max(0, parseInteger(pickConfig('DISCUSSION_MAX_POSTS'), 3));
const DISCUSSION_SCAN_PAGES = Math.max(1, parseInteger(pickConfig('DISCUSSION_SCAN_PAGES'), 1));
const DISCUSSION_MAX_ROUNDS = Math.max(1, parseInteger(pickConfig('DISCUSSION_MAX_ROUNDS'), 5));
const HOMEWORK_MAX_TASKS = Math.max(0, parseInteger(pickConfig('HOMEWORK_MAX_TASKS'), 0));

// 数据目录：未填账号时落到 _anonymous，避免把整个 data 根目录当成用户目录
const DATA_DIR = path.join(PROJECT_ROOT, 'data', USERNAME || '_anonymous');

// 与原先一致：有账号时确保目录存在（各业务模块直接往里写文件）
if (USERNAME) {
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    } catch (err) {
        console.warn('创建数据目录失败:', err.message);
    }
}

// ============================================================
// 校验与脱敏（不再在模块加载时退出进程）
// ============================================================

// 返回 { errors, warnings }，由调用方决定如何处理
function validateConfig(values = readConfig()) {
    const errors = [];
    const warnings = [];

    if (!String(values.USERNAME || '').trim()) errors.push('缺少 USERNAME（UOOC 登录手机号）');
    if (!String(values.PASSWORD || '').trim()) errors.push('缺少 PASSWORD（UOOC 登录密码）');
    if (!String(values.API_KEY || '').trim()) errors.push('缺少 API_KEY（大模型密钥）');

    const baseUrl = String(values.BASE_URL || '').trim();
    if (baseUrl && normalizeBaseUrl(baseUrl) !== baseUrl.replace(/\/+$/, '')) {
        warnings.push(`BASE_URL 不是完整的 chat/completions 端点，运行时将按 ${normalizeBaseUrl(baseUrl)} 调用`);
    }

    const provider = detectProvider(normalizeBaseUrl(baseUrl));
    const model = String(values.MODEL || '').trim();
    // DeepSeek 官方只认这几个模型名，其它名字（如第三方中转的自定义名）会 400
    const knownDeepseekModels = ['deepseek-chat', 'deepseek-reasoner', 'deepseek-coder'];
    if (provider.id === 'deepseek' && model && !knownDeepseekModels.includes(model.toLowerCase())) {
        warnings.push(
            `MODEL=${model} 不在已知 DeepSeek 官方模型（${knownDeepseekModels.join(' / ')}）中；`
            + '若接口返回 400，请改用上述模型名，或把 BASE_URL 改成你实际使用的兼容端点。'
        );
    }
    if (provider.id === 'deepseek') {
        warnings.push('DeepSeek 官方接口默认按纯文本处理：图片题若报“不支持图像”，会自动跳过识图并落到选项穷举兜底。');
    }

    return { errors, warnings };
}

// 给 GUI / 日志用的脱敏视图
function maskSecret(value) {
    const text = String(value || '');
    if (!text) return '';
    if (text.length <= 8) return '*'.repeat(text.length);
    return `${text.slice(0, 4)}${'*'.repeat(Math.min(12, text.length - 8))}${text.slice(-4)}`;
}

function publicConfig(values = readConfig()) {
    return {
        ...values,
        API_KEY: maskSecret(values.API_KEY),
        PASSWORD: maskSecret(values.PASSWORD)
    };
}

module.exports = {
    // 常量快照（向后兼容原有调用方）
    USERNAME,
    PASSWORD,
    API_KEY,
    MODEL_NAME,
    RETRY_MODEL,
    API_BASE_URL,
    DATA_DIR,
    HEADLESS,
    SLOW_MO,
    COURSE_CONCURRENCY,
    MAX_COURSES,
    COURSE_CENTER_URL,
    BROWSER_CHANNEL,
    ENABLE_CONSOLE_MENU,
    ENABLE_LEARNING,
    ENABLE_DISCUSSION,
    ENABLE_HOMEWORK,
    ENABLE_TASK_WORKER,
    DISCUSSION_INTERVAL_MS,
    DISCUSSION_MAX_POSTS,
    DISCUSSION_SCAN_PAGES,
    DISCUSSION_MAX_ROUNDS,
    HOMEWORK_MAX_TASKS,
    PROVIDER,
    CAPABILITIES,
    // 工具函数
    PROJECT_ROOT,
    EXAMPLE_CONFIG_PATH,
    resolveConfigPath,
    setConfigPath,
    getConfigPath,
    readConfig,
    writeConfig,
    parseIni,
    mergeIni,
    normalizeBaseUrl,
    detectProvider,
    parseBoolean,
    parseInteger,
    resolveCapabilities,
    validateConfig,
    publicConfig,
    maskSecret
};
