import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const DIST = '/workspace/frontend/dist';
const PORT = 8931;

// 模拟现场：主要步行说明迟到 1600ms 后失败，备用无障碍说明即时可读。
const server = createServer(async (req, res) => {
  const match = req.url.match(/reader-attachments\/([\w.-]+)$/);
  if (!match) { res.writeHead(404).end(); return; }
  const file = match[1];
  if (file === 'directions.txt') {
    setTimeout(() => res.writeHead(404, { 'Cache-Control': 'no-store' }).end(), 1600);
    return;
  }
  try {
    const body = await readFile(join(DIST, 'reader-attachments', file));
    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});

await new Promise(resolve => server.listen(PORT, '127.0.0.1', resolve));

// 用真实 fetch + 真实计时器，复刻 release-notice.js 的并行竞速。
const base = `http://127.0.0.1:${PORT}/r/`;
async function fetchAttachment(file) {
  const response = await fetch(`${base}reader-attachments/${file}`, { cache: 'no-store' });
  if (!response.ok) throw new Error('本次说明暂时不可用。');
  const text = await response.text();
  if (!text.trim()) throw new Error('本次说明暂时不可用。');
  return { file, text };
}

async function parallel() {
  const started = performance.now();
  const primary = fetchAttachment('directions.txt').then(item => ({ fb: false, item })).catch(error => ({ error }));
  const fallback = fetchAttachment('accessible.txt').then(item => ({ fb: true, item })).catch(error => ({ error }));
  const tagged = [primary.then(o => ['p', o]), fallback.then(o => ['f', o])];
  const [which, first] = await Promise.race(tagged);
  let outcome = first;
  if (!outcome.item) outcome = which === 'p' ? await fallback : await primary;
  if (!outcome.item) throw first.error;
  return { elapsedMs: Math.round(performance.now() - started), fromFallback: outcome.fb };
}

async function serial() {
  const started = performance.now();
  try { await fetchAttachment('directions.txt'); return { elapsedMs: performance.now() - started, fromFallback: false }; }
  catch { const item = await fetchAttachment('accessible.txt'); return { elapsedMs: Math.round(performance.now() - started), fromFallback: true }; }
}

const parallelResult = await parallel();
const serialResult = await serial();
server.close();

console.log('并行竞速：', JSON.stringify(parallelResult));
console.log('旧串行回退：', JSON.stringify(serialResult));

let ok = true;
if (!parallelResult.fromFallback) { console.error('失败：应读到备用说明'); ok = false; }
if (parallelResult.elapsedMs > 900) { console.error(`失败：备用 ${parallelResult.elapsedMs}ms 超过 900ms 上限`); ok = false; }
if (serialResult.elapsedMs < 1600) { console.error('失败：旧串行应等到主要失败（≥1600ms）'); ok = false; }
if (parallelResult.elapsedMs >= serialResult.elapsedMs) { console.error('失败：并行不应比串行更慢'); ok = false; }
console.log(ok ? '\n真实网络端到端验证通过：备用在主要失败前可读，且 ≤900ms。' : '\n验证未通过。');
process.exit(ok ? 0 : 1);
