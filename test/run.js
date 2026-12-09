// 单进程运行全部测试文件。
// 不用 `node --test`：它为每个文件 spawn 子进程，在受限环境（无管道权限）会 EPERM。
require('./config.test.js');
require('./module.test.js');
