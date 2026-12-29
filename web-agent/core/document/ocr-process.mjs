// 内置 OCR 常驻子进程入口：通过 tsx 加载 TS 引擎，父进程断开时立即退出，杜绝孤儿进程残留。
import { register } from 'tsx/esm/api';

register();

let enginePromise = null;
let engineDir = '';
let tail = Promise.resolve();

process.on('disconnect', () => process.exit(0));

async function getEngine(modelDir) {
  if (!enginePromise || engineDir !== modelDir) {
    engineDir = modelDir;
    enginePromise = import('./ocr-engine.ts').then(({ BuiltinOcrEngine }) => new BuiltinOcrEngine(modelDir));
  }
  return enginePromise;
}

process.on('message', (msg) => {
  const run = async () => {
    try {
      const engine = await getEngine(msg.modelDir);
      const result =
        msg.action === 'pdf' ? await engine.recognizePdf(msg.bytes, msg.maxPages, msg.scale) : await engine.recognizeImage(msg.bytes);
      if (process.connected) process.send?.({ id: msg.id, result, rss: process.memoryUsage().rss });
    } catch (error) {
      const rss = process.memoryUsage().rss;
      if (process.connected) process.send?.({ id: msg.id, error: error instanceof Error ? error.message : String(error), rss });
    }
  };
  tail = tail.then(run, run);
});
