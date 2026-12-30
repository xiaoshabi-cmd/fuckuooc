#!/usr/bin/env node
/**
 * 配置自检：把“跑起来才发现配错”的问题提前暴露出来。
 * 用法：
 *   node scripts/doctor.js          只做本地检查，不联网
 *   node scripts/doctor.js --ping   额外发一次最小请求验证 Key 与端点
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const config = require('../utils/config');

const OK = '✓';
const WARN = '!';
const BAD = '✗';

function line(symbol, text) {
    console.log(`  ${symbol} ${text}`);
}

function checkEnv() {
    console.log('\n运行环境');
    line(OK, `Node ${process.version}`);

    const playwrightOk = fs.existsSync(path.join(ROOT, 'node_modules', 'playwright'));
    line(playwrightOk ? OK : BAD, `playwright 依赖：${playwrightOk ? '已安装' : '缺失，请先 npm install'}`);

    const electronOk = fs.existsSync(path.join(ROOT, 'node_modules', 'electron'));
    line(electronOk ? OK : WARN, `electron 依赖：${electronOk ? '已安装' : '缺失（仅 GUI 模式需要）'}`);

    const msPlaywright = path.join(process.env.USERPROFILE || '', 'AppData', 'Local', 'ms-playwright');
    const chromiumCached = fs.existsSync(msPlaywright);
    line(chromiumCached ? OK : WARN,
        `内置 Chromium 缓存：${chromiumCached ? '存在' : '未检测到（可用本机 Chrome/Edge 代替）'}`);
}

function checkConfigFile() {
    console.log('\n配置文件');
    const configPath = config.getConfigPath();
    const exists = fs.existsSync(configPath);
    line(exists ? OK : BAD, `${configPath}${exists ? '' : ' 不存在，请复制 config/config.txt.example 为 config.txt'}`);

    const gitignorePath = path.join(ROOT, '.gitignore');
    if (fs.existsSync(gitignorePath)) {
        const ignored = /^\s*config\.txt\s*$/m.test(fs.readFileSync(gitignorePath, 'utf-8'));
        line(ignored ? OK : BAD, `config.txt 已被 .gitignore 忽略：${ignored ? '是' : '否，存在凭据误提交风险'}`);
    }

    try {
        fs.accessSync(path.dirname(configPath), fs.constants.W_OK);
        line(OK, '配置目录可写');
    } catch {
        line(WARN, '配置目录不可写（打包后应写到 userData，而非安装目录）');
    }
}

function checkModelConfig(validation) {
    console.log('\n模型与端点');
    const rawBaseUrl = config.readConfig().BASE_URL || '(未设置，使用默认值)';
    const normalized = config.API_BASE_URL;
    line(OK, `BASE_URL：${rawBaseUrl}`);
    if (rawBaseUrl !== normalized) {
        line(WARN, `将按 ${normalized} 调用（已自动补全端点路径）`);
    }
    line(OK, `供应商：${config.PROVIDER.label}（${config.PROVIDER.id}）`);
    line(OK, `主模型：${config.MODEL_NAME} / 重试模型：${config.RETRY_MODEL || '关闭'}`);
    line(config.CAPABILITIES.vision ? OK : WARN,
        `图像输入：${config.CAPABILITIES.vision ? config.VISION_MODEL : '已关闭，图片题保留待复核'}`);
    line(config.CAPABILITIES.thinking ? OK : OK,
        `thinking / reasoning_effort 参数：${config.CAPABILITIES.thinking ? '会携带' : '不携带'}`);
    if (config.PROVIDER.hint) line(WARN, config.PROVIDER.hint);

    console.log('\n配置校验');
    if (validation.errors.length === 0) {
        line(OK, '必填项齐全');
    } else {
        for (const message of validation.errors) line(BAD, message);
    }
    for (const message of validation.warnings) line(WARN, message);
}

function checkDataDir() {
    console.log('\n数据目录');
    const dir = config.DATA_DIR;
    try {
        fs.mkdirSync(dir, { recursive: true });
        const probe = path.join(dir, '.write-probe');
        fs.writeFileSync(probe, 'ok');
        fs.unlinkSync(probe);
        line(OK, `${dir} 可写`);
    } catch (err) {
        // 受管/沙箱环境常见；ACL 正常时属环境限制，不一定是项目问题
        line(WARN, `${dir} 写入受限：${err.message.split('\n')[0]}`);
        line(WARN, '若在受管环境（沙箱、只读盘、受控目录）运行属正常，请在本机手动确认可写');
    }
}

function checkBrowser() {
    console.log('\n浏览器通道');
    const { resolveChannelCandidates, describeChannel } = require('../utils/browser');
    const candidates = resolveChannelCandidates();
    const list = candidates.map(describeChannel).join(' -> ');
    line(OK, `尝试顺序：${list}`);
    if (!config.BROWSER_CHANNEL) {
        line(WARN, '未指定 BROWSER_CHANNEL，将在 Chrome / Edge / 内置 Chromium 间自动回退');
    }
}

async function ping() {
    console.log('\n连通性测试（--ping）');
    const body = {
        model: config.MODEL_NAME,
        stream: false,
        messages: [{ role: 'user', content: '只回复 OK 两个字母。' }]
    };
    try {
        const resp = await fetch(config.API_BASE_URL, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${config.API_KEY}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
        });
        const text = await resp.text();
        if (resp.ok) {
            line(OK, `HTTP ${resp.status}，模型可访问`);
        } else {
            line(BAD, `HTTP ${resp.status}：${text.slice(0, 200)}`);
        }
    } catch (err) {
        line(BAD, `请求失败：${err.message}`);
    }
}

async function main() {
    console.log('FuckUOOC 配置自检');
    const values = config.readConfig();
    const validation = config.validateConfig(values);

    checkEnv();
    checkConfigFile();
    checkModelConfig(validation);
    checkDataDir();
    checkBrowser();

    if (process.argv.includes('--ping')) {
        await ping();
    } else {
        console.log('\n（加 --ping 可发一次最小请求验证 Key 与端点连通性）');
    }

    const hasBlocking = validation.errors.length > 0;
    console.log(`\n结论：${hasBlocking ? '存在必须修复的问题' : '可以运行'}`);
    process.exit(hasBlocking ? 1 : 0);
}

main().catch(err => {
    console.error('自检失败:', err);
    process.exit(1);
});
