const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const config = require('../utils/config');

test('讨论流程：预览、跨区去重、满分即停、限流、停止和损坏记录', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uooc-discussion-'));
    const original = config.DATA_DIR;
    config.DATA_DIR = dir;
    t.after(() => {
        config.DATA_DIR = original;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const { runCourseDiscussionAutomation: scan } = require('../utils/discussion');
    const { runCourseTaskWorker } = require('../utils/task_worker');
    const replies = [];
    let status = 1;
    let score = () => replies.length;
    let reads = 0;
    const page = Object.assign(new EventEmitter(), {
        isClosed: () => false, bringToFront: async()=>{}, close: async()=>{},
        waitForURL: async()=>{}, waitForLoadState: async()=>{}, waitForTimeout: async()=>{},
        async evaluate(fn, arg) {
            if (typeof arg === 'string') return;
            const url = new URL(arg.targetUrl);
            assert.equal(url.protocol, 'https:');
            if (url.pathname.endsWith('/progress')) {
                reads++;
                return {code:1,data:{discuz:7,discuss_score:score()}};
            }
            if (url.pathname.endsWith('/list')) return { code:1, data:{data:[
                {tid:'1',disabled:'1'}, {tid:2,is_delete:1}, {tid:3,is_close_thread:true},
                {tid:4},{tid:5},{tid:6},{tid:'6'},{tid:7},{tid:8},{tid:9},{tid:10},{tid:11},{tid:12},{tid:13}
            ]}};
            if (url.pathname.endsWith('/details')) {
                const tid = url.searchParams.get('tid');
                return {code:1,data:{threads:{my_uid:1,create_uid:tid==='4'?'1':2,content:'测试'+tid},
                    posts:{data:tid==='5'?[{create_uid:'1'}]:[]}}};
            }
            assert.equal(url.pathname, '/Home/Threads/reply');
            replies.push(arg.payload.tid);
            return {code:status};
        }
    });
    const log = ()=>{};
    const opts = { enableDiscussion:true, discussionIntervalMs:1,
        discussionScanPages:2, createLogger:()=>log };
    assert.equal(await scan(page,11,log,{...opts,discussionPreview:true}),8);
    assert.deepEqual(replies,[]);
    assert.deepEqual(fs.readdirSync(dir),[]);
    await runCourseTaskWorker({newPage:async()=>page},[11],opts);
    assert.deepEqual(replies,['6','7','8','9','10','11','12']);
    assert.equal(reads,8); // 初始读取 + 7 次成功后刷新
    await runCourseTaskWorker({newPage:async()=>page},[15],opts);
    score = () => undefined;
    await runCourseTaskWorker({newPage:async()=>page},[16],opts);
    assert.equal(replies.length,7);
    score = () => 0;
    assert.equal(await scan(page,11,log,{...opts,discussionPreview:true}),1);
    status=500;
    await runCourseTaskWorker({newPage:async()=>page},[17],opts);
    assert.equal(replies.length,12); // 连续失败 5 次
    status=600;
    await runCourseTaskWorker({newPage:async()=>page},[12],opts);
    assert.equal(replies.length,13); // 限流后不再回复
    const abort = new AbortController();
    setTimeout(()=>abort.abort(),15);
    assert.equal(await scan(page,13,log,{...opts,signal:abort.signal}),0);
    assert.equal(replies.length,13);
    fs.writeFileSync(path.join(dir,'discussion_14.json'),'{');
    await assert.rejects(scan(page,14,log,opts),/讨论记录/);
});
