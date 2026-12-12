import { downloadJSON } from './json-download.js';
import { openMeasuredAttachment } from './reader-attachment.js';
import { PLAN_ATTACHMENTS } from './reader-resource-plan-store.js';
import { readGuideOrder } from './guide-measure-store.js';

const fileInput = document.querySelector('#measure-order-file');
const detail = document.querySelector('#measure-order-detail');
const run = document.querySelector('#measure-run');
const result = document.querySelector('#measure-result');
const download = document.querySelector('#measure-download');
let order;
let receipt;

function reset() {
  receipt = undefined;
  download.disabled = true;
  run.disabled = !order;
  result.textContent = '';
}

fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  order = undefined;
  detail.textContent = '';
  reset();
  if (!file) return;
  try {
    order = readGuideOrder(await file.text());
    if (fileInput.files[0] !== file) return;
    detail.textContent = `${order.site} · ${order.version} · 备用正文可读上限 ${order.budgetMs} 毫秒，`
      + `实测说明：${order.files.map(entry => PLAN_ATTACHMENTS[entry.name]?.title ?? entry.name).join('、')}。`;
    run.disabled = false;
  } catch (error) {
    if (fileInput.files[0] === file) detail.textContent = error.message;
  }
});

run.addEventListener('click', async () => {
  if (!order) return;
  reset();
  run.disabled = true;
  result.textContent = '正在实际打开本站主要与备用说明。';
  const startedAt = performance.now();
  const controller = new AbortController();
  const attempts = order.files.map(entry => openMeasuredAttachment(entry, controller.signal, PLAN_ATTACHMENTS)
    .then(resource => ({
      name: entry.name, ok: true, elapsedMs: Math.round(performance.now() - startedAt), sha256: resource.sha256,
    }))
    .catch(error => ({
      name: entry.name, ok: false, elapsedMs: Math.round(performance.now() - startedAt), error: error.message,
    })));
  const results = await Promise.all(attempts);
  const [primary, fallback] = results;
  const fallbackMs = !primary.ok && fallback.ok ? fallback.elapsedMs : null;
  receipt = {
    type: 'guide-measure-receipt', formatVersion: 1, id: order.id, site: order.site,
    version: order.version, buildId: order.buildId, publishedAt: order.publishedAt,
    checkedAt: new Date().toISOString(), results, fallbackMs,
  };
  download.disabled = false;
  run.disabled = false;
  const lines = results.map(item => {
    const title = PLAN_ATTACHMENTS[item.name]?.title ?? item.name;
    return item.ok ? `${title} 可读（${item.elapsedMs} 毫秒）` : `${title} 不可读：${item.error}（${item.elapsedMs} 毫秒）`;
  });
  if (fallbackMs !== null) {
    lines.push(`主要说明整段不可读，备用正文在 ${fallbackMs} 毫秒后可读，上限 ${order.budgetMs} 毫秒。`);
  }
  result.textContent = lines.join('；');
});

download.addEventListener('click', () => {
  if (receipt) downloadJSON(receipt, `guide-measure-receipt-${receipt.id}.json`);
});

reset();
