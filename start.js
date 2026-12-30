const { run } = require('./utils/login');
const { buildRuntimeOptions } = require('./utils/cli');

(async () => {
    const args = process.argv.slice(2);
    if (args.length > 1 || args.some(a => !['--login-only','--video-debug','--discussion-preview'].includes(a))) throw new Error('未知或冲突的启动参数');
    let runtimeOptions;
    if (process.argv.includes('--login-only')) {
        runtimeOptions = { loginOnly: true };
    } else if (args.includes('--discussion-preview')) {
        runtimeOptions = { discussionPreview: true, enableLearning: false, enableDiscussion: true, enableHomework: false };
    } else if (process.argv.includes('--video-debug')) {
        runtimeOptions = { videoDebug: true, enableLearning: true, enableHomework: false, enableDiscussion: false };
    } else {
        runtimeOptions = await buildRuntimeOptions();
    }
    await run(runtimeOptions);
})().catch(err => {
    console.error('❌ 程序异常:', err);
    process.exit(1);
});
