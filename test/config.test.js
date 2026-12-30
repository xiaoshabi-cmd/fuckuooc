const test = require('node:test');
const assert = require('node:assert/strict');

const {
    parseIni,
    mergeIni,
    normalizeBaseUrl,
    detectProvider,
    parseBoolean,
    parseInteger,
    maskSecret,
    validateConfig,
    resolveCapabilities
} = require('../utils/config');

test('parseIni：忽略注释与空行，保留含等号的值', () => {
    const text = [
        '# 注释',
        '',
        'USERNAME=13800000000',
        'BASE_URL=https://api.deepseek.com/chat/completions',
        'TOKEN=a=b=c',
        '没有等号的行'
    ].join('\n');

    assert.deepEqual(parseIni(text), {
        USERNAME: '13800000000',
        BASE_URL: 'https://api.deepseek.com/chat/completions',
        TOKEN: 'a=b=c'
    });
});

test('parseIni：空输入返回空对象', () => {
    assert.deepEqual(parseIni(''), {});
    assert.deepEqual(parseIni(null), {});
    assert.deepEqual(parseIni(undefined), {});
});

test('mergeIni：只改传入的键，保留注释和顺序', () => {
    const original = ['# 说明', 'USERNAME=old', '', '# 模型', 'MODEL=old', 'KEEP=1'].join('\n');
    const merged = mergeIni(original, { USERNAME: 'new', MODEL: 'new-model' });

    assert.match(merged, /^# 说明/);
    assert.ok(merged.includes('USERNAME=new'));
    assert.ok(merged.includes('MODEL=new-model'));
    assert.ok(merged.includes('# 模型'));
    assert.ok(merged.includes('KEEP=1'));
    assert.ok(!merged.includes('old'));
});

test('mergeIni：追加模板里不存在的键', () => {
    const merged = mergeIni('USERNAME=a', { EXTRA: 'b' });
    assert.ok(merged.includes('EXTRA=b'));
});

test('normalizeBaseUrl：补全到 chat/completions 端点', () => {
    assert.equal(
        normalizeBaseUrl('https://api.deepseek.com'),
        'https://api.deepseek.com/chat/completions'
    );
    assert.equal(
        normalizeBaseUrl('https://api.deepseek.com/v1'),
        'https://api.deepseek.com/v1/chat/completions'
    );
    assert.equal(
        normalizeBaseUrl('https://api.deepseek.com/v1/chat/completions/'),
        'https://api.deepseek.com/v1/chat/completions'
    );
    assert.equal(
        normalizeBaseUrl('https://ark.cn-beijing.volces.com/api/v3/chat/completions'),
        'https://ark.cn-beijing.volces.com/api/v3/chat/completions'
    );
    assert.equal(normalizeBaseUrl(''), '');
});

test('detectProvider：按域名识别供应商', () => {
    assert.equal(detectProvider('https://api.deepseek.com/chat/completions').id, 'deepseek');
    assert.equal(detectProvider('https://ark.cn-beijing.volces.com/api/v3/chat/completions').id, 'ark');
    assert.equal(detectProvider('https://api.openai.com/v1/chat/completions').id, 'openai');
    assert.equal(detectProvider('https://example.com/v1/chat/completions').id, 'custom');
    assert.equal(detectProvider('not-a-url').id, 'custom');
});

test('resolveCapabilities：显式配置覆盖供应商推断', () => {
    const deepseek = detectProvider('https://api.deepseek.com/chat/completions');

    assert.equal(resolveCapabilities(deepseek, {}).vision, true);
    assert.equal(resolveCapabilities(deepseek, { VISION_SUPPORTED: 'true' }).vision, true);
    assert.equal(resolveCapabilities(deepseek, { VISION_SUPPORTED: 'false' }).vision, false);

    const ark = detectProvider('https://ark.cn-beijing.volces.com/api/v3/chat/completions');
    assert.equal(resolveCapabilities(ark, {}).thinking, true);
    assert.equal(resolveCapabilities(ark, { THINKING_SUPPORTED: 'false' }).thinking, false);
});

test('maskSecret：保留首尾便于辨认', () => {
    assert.equal(maskSecret(''), '');
    assert.equal(maskSecret('abc'), '***');

    const sample = 'sk-1234567890abcdefghijklmnopqrstuv';
    const masked = maskSecret(sample);
    assert.ok(masked.startsWith('sk-1'), masked);
    assert.ok(masked.endsWith('stuv'), masked);
    assert.ok(masked.includes('************'), masked);
    assert.ok(!masked.includes('2345678901'), masked);
});

test('validateConfig：缺必填项报错', () => {
    const result = validateConfig({});
    assert.equal(result.errors.length, 2);
    assert.ok(result.errors.some(item => item.includes('USERNAME')));
    assert.ok(!result.errors.some(item => item.includes('PASSWORD')));
    assert.ok(result.errors.some(item => item.includes('API_KEY')));
});

test('validateConfig：DeepSeek 官方 + 非官方模型名给出警告', () => {
    const result = validateConfig({
        USERNAME: '13800000000',
        PASSWORD: 'p',
        API_KEY: 'k',
        BASE_URL: 'https://api.deepseek.com/chat/completions',
        MODEL: 'unknown-test-model'
    });

    assert.equal(result.errors.length, 0);
    assert.ok(result.warnings.some(item => item.includes('deepseek-chat')));
});

test('validateConfig：端点不完整时提示会被归一化', () => {
    const result = validateConfig({
        USERNAME: '13800000000',
        PASSWORD: 'p',
        API_KEY: 'k',
        BASE_URL: 'https://api.deepseek.com'
    });

    assert.ok(result.warnings.some(item => item.includes('chat/completions')));
});

test('parseBoolean / parseInteger：容错解析', () => {
    assert.equal(parseBoolean('true'), true);
    assert.equal(parseBoolean('1'), true);
    assert.equal(parseBoolean('yes'), true);
    assert.equal(parseBoolean('off'), false);
    assert.equal(parseBoolean('', true), true);
    assert.equal(parseInteger('42'), 42);
    assert.equal(parseInteger('abc', 7), 7);
    assert.equal(parseInteger('', 3), 3);
});

test('模型配置：空重试模型优先于环境变量，模板默认不开启重做', () => {
    const { resolveRetryModel, EXAMPLE_CONFIG_PATH } = require('../utils/config');
    const template = parseIni(require('node:fs').readFileSync(EXAMPLE_CONFIG_PATH, 'utf8'));
    assert.equal(template.MODEL, 'deepseek-flash');
    assert.equal(template.VISION_MODEL, 'deepseek-flash');
    assert.equal(template.RETRY_MODEL, '');
    assert.equal(resolveRetryModel(template, { LLM_RETRY_MODEL: 'old' }), '');
    assert.equal(resolveRetryModel({}, {}), '');
    assert.equal(resolveRetryModel({ RETRY_MODEL: ' custom ' }, {}), 'custom');
});
