const test = require('node:test');
const assert = require('node:assert/strict');

const {
    extractJsonObject,
    normalizeAnswers,
    isVisionUnsupportedError,
    isReasoningModel,
    buildRequestBody
} = require('../utils/module');

test('extractJsonObject：解析纯 JSON', () => {
    assert.deepEqual(extractJsonObject('{"answers":["A","C"]}'), { answers: ['A', 'C'] });
});

test('extractJsonObject：剥离 markdown 代码块', () => {
    const text = '```json\n{"answers":["B"]}\n```';
    assert.deepEqual(extractJsonObject(text), { answers: ['B'] });
});

test('extractJsonObject：容忍前后噪音', () => {
    const text = '好的，答案是：{"answers":["对"]} 以上。';
    assert.deepEqual(extractJsonObject(text), { answers: ['对'] });
});

test('extractJsonObject：非法输入返回 null', () => {
    assert.equal(extractJsonObject(''), null);
    assert.equal(extractJsonObject(null), null);
    assert.equal(extractJsonObject('完全没有 JSON'), null);
    assert.equal(extractJsonObject('{不是合法 json}'), null);
});

test('normalizeAnswers：去空、去两端空白、按数量截断', () => {
    assert.deepEqual(normalizeAnswers([' A ', '', 'B', null]), ['A', 'B']);
    assert.deepEqual(normalizeAnswers(['A', 'B', 'C'], 2), ['A', 'B']);
    assert.deepEqual(normalizeAnswers('不是数组'), []);
    assert.deepEqual(normalizeAnswers(undefined), []);
});

test('isVisionUnsupportedError：只在端点明确拒绝图像时命中', () => {
    assert.equal(isVisionUnsupportedError(400, '{"error":"image_url is not supported"}'), true);
    assert.equal(isVisionUnsupportedError(422, 'model does not support multimodal input'), true);
    assert.equal(isVisionUnsupportedError(400, 'invalid api key'), false);
    assert.equal(isVisionUnsupportedError(401, 'image_url unsupported'), false);
    assert.equal(isVisionUnsupportedError(500, 'image_url unsupported'), false);
});

test('isReasoningModel：识别推理模型', () => {
    assert.equal(isReasoningModel('deepseek-reasoner'), true);
    assert.equal(isReasoningModel('deepseek-chat'), false);
    assert.equal(isReasoningModel('doubao-seed-2-0-mini-260215'), false);
});

test('buildRequestBody：推理模型不发送采样参数', () => {
    const reasoner = buildRequestBody({
        model: 'deepseek-reasoner',
        messages: [{ role: 'user', content: 'hi' }],
        temperature: 0
    });
    assert.equal(reasoner.temperature, undefined);
    assert.equal(reasoner.top_p, undefined);
    assert.equal(reasoner.stream, false);
    assert.equal(reasoner.model, 'deepseek-reasoner');

    const chat = buildRequestBody({
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: 'hi' }],
        temperature: 0.2
    });
    assert.equal(chat.temperature, 0.2);
    assert.equal(chat.top_p, 1);
});
