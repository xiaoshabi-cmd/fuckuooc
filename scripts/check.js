#!/usr/bin/env node
/**
 * 静态检查：语法、敏感信息、明显坏味道。
 * 不依赖 eslint / typescript，也不需要网络 —— CI 与本地都能直接跑。
 * 用法：npm run check
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'data', '.git', '.codex', '.codebuddy', '.github']);
const CODE_EXTS = new Set(['.js']);
const TEXT_EXTS = new Set(['.js', '.md', '.json', '.example', '.yml', '.yaml']);
// 本地私有配置不进扫描范围（它本来就该有真凭据）
const SKIP_FILES = new Set(['config.txt', 'package-lock.json']);

function walk(dir, acc = []) {
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return acc;
    }
    for (const entry of entries) {
        if (entry.isDirectory()) {
            if (SKIP_DIRS.has(entry.name)) continue;
            walk(path.join(dir, entry.name), acc);
        } else {
            acc.push(path.join(dir, entry.name));
        }
    }
    return acc;
}

function rel(file) {
    return path.relative(ROOT, file).replace(/\\/g, '/');
}

// CommonJS 顶层允许 return，因此包一层函数再编译；shebang 需先剥离
function checkSyntax(source, file) {
    const cleaned = String(source).replace(/^#!.*\r?\n/, '');
    try {
        new vm.Script(
            `(function (exports, require, module, __filename, __dirname) {\n${cleaned}\n})`,
            { filename: file }
        );
        return null;
    } catch (err) {
        return err;
    }
}

const SECRET_RULES = [
    { label: '疑似 API Key', pattern: /sk-[A-Za-z0-9]{20,}/g },
    { label: '疑似明文密码', pattern: /^PASSWORD=(?!\s*$|<)[^\s<]{6,}/gm },
    { label: '疑似 Bearer Token', pattern: /Bearer\s+[A-Za-z0-9\-_\.]{20,}/g }
];

function scanSecrets(file, source) {
    const findings = [];
    for (const rule of SECRET_RULES) {
        const matches = source.match(rule.pattern);
        if (matches) {
            for (const hit of matches) {
                findings.push({ file: rel(file), rule: rule.label, sample: hit.slice(0, 12) + '…' });
            }
        }
    }
    return findings;
}

// 解析相对 require，检查目标是否存在
function checkRequires(file, source) {
    const problems = [];
    const dir = path.dirname(file);
    const re = /require\(\s*['"](\.[^'"]+)['"]\s*\)/g;
    let match;
    while ((match = re.exec(source)) !== null) {
        const target = match[1];
        const base = path.resolve(dir, target);
        const candidates = [base, `${base}.js`, path.join(base, 'index.js')];
        if (!candidates.some(candidate => fs.existsSync(candidate))) {
            problems.push({ file: rel(file), target });
        }
    }
    return problems;
}

function resolveLocalRequire(fromFile, spec) {
    const base = path.resolve(path.dirname(fromFile), spec);
    const candidates = [base, `${base}.js`, path.join(base, 'index.js')];
    return candidates.find(candidate => fs.existsSync(candidate)) || null;
}

// 只用相对 require 建图，检测循环依赖
function buildGraph(files, sources) {
    const graph = new Map();
    for (const file of files) {
        const edges = new Set();
        const re = /require\(\s*['"](\.[^'"]+)['"]\s*\)/g;
        let match;
        while ((match = re.exec(sources.get(file))) !== null) {
            const target = resolveLocalRequire(file, match[1]);
            if (target) edges.add(target);
        }
        graph.set(file, edges);
    }
    return graph;
}

function findCycles(graph) {
    const cycles = [];
    const state = new Map(); // 0=未访问 1=访问中 2=已完成
    const stack = [];

    function dfs(node) {
        if (state.get(node) === 1) {
            const start = stack.indexOf(node);
            cycles.push(stack.slice(start).concat(node).map(rel));
            return;
        }
        if (state.get(node) === 2) return;
        state.set(node, 1);
        stack.push(node);
        for (const next of graph.get(node) || []) dfs(next);
        stack.pop();
        state.set(node, 2);
    }

    for (const node of graph.keys()) dfs(node);
    return cycles;
}

function countEmptyCatch(source) {
    const matches = source.match(/\}\s*catch\s*(\([^)]*\))?\s*\{\s*\}/g);
    return matches ? matches.length : 0;
}

function main() {
    const files = walk(ROOT).filter(file => !SKIP_FILES.has(rel(file)));
    const codeFiles = files.filter(file => CODE_EXTS.has(path.extname(file)));
    const textFiles = files.filter(file => TEXT_EXTS.has(path.extname(file)) || file.endsWith('.example'));

    const syntaxErrors = [];
    const secretFindings = [];
    const requireProblems = [];
    const sources = new Map();
    let emptyCatch = 0;

    for (const file of codeFiles) {
        const source = fs.readFileSync(file, 'utf-8');
        sources.set(file, source);

        const syntaxError = checkSyntax(source, file);
        if (syntaxError) {
            syntaxErrors.push({ file: rel(file), message: syntaxError.message });
        }
        requireProblems.push(...checkRequires(file, source));
        emptyCatch += countEmptyCatch(source);
    }

    for (const file of textFiles) {
        // 测试文件里放的是明显的假 token，跳过密钥扫描（语法仍会检查）
        if (rel(file).startsWith('test/')) continue;
        let source;
        try {
            source = fs.readFileSync(file, 'utf-8');
        } catch {
            continue;
        }
        secretFindings.push(...scanSecrets(file, source));
    }

    const cycles = findCycles(buildGraph(codeFiles, sources));

    const lines = [];
    lines.push(`语法检查：${codeFiles.length} 个文件`);
    if (syntaxErrors.length === 0) {
        lines.push('  ✓ 全部通过');
    } else {
        for (const item of syntaxErrors) lines.push(`  ✗ ${item.file}: ${item.message}`);
    }

    lines.push('敏感信息扫描：');
    if (secretFindings.length === 0) {
        lines.push('  ✓ 未发现疑似密钥或明文密码');
    } else {
        for (const item of secretFindings) lines.push(`  ✗ ${item.file}: ${item.rule}（${item.sample}）`);
    }

    lines.push('模块引用：');
    if (requireProblems.length === 0) {
        lines.push('  ✓ 所有相对 require 都能解析');
    } else {
        for (const item of requireProblems) lines.push(`  ✗ ${item.file} -> ${item.target} 不存在`);
    }

    lines.push('循环依赖：');
    if (cycles.length === 0) {
        lines.push('  ✓ 无循环依赖');
    } else {
        for (const cycle of cycles) lines.push(`  ✗ ${cycle.join(' -> ')}`);
    }

    // 只做统计，避免把“合理忽略”误报成错误
    lines.push(`空 catch 统计：${emptyCatch} 处（基线参考，不判失败；新代码建议用 ignoreReason）`);

    console.log(lines.join('\n'));

    const failed = syntaxErrors.length > 0 || secretFindings.length > 0
        || requireProblems.length > 0 || cycles.length > 0;
    process.exit(failed ? 1 : 0);
}

main();
