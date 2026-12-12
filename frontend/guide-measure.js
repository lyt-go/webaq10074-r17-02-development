import { downloadJSON } from './json-download.js';
import { readableNotices } from './notices.js';
import { readReleaseDirectory } from './release-package.js';
import { PLAN_ATTACHMENTS, resourcePlanFor, resourcePlanPath } from './reader-resource-plan-store.js';
import { attachmentFor, ATTACHMENTS } from './reader-attachment.js';
import {
  createGuideOrder, FALLBACK_BUDGET_MS, findGuideOrder, guideReceiptView,
  importGuideReceipt, readGuideReceipt, resultFor, siteGuideRelease,
} from './guide-measure-store.js';

const element = id => document.querySelector('#gm-' + id);
const noticeSelect = element('notice');
const siteInput = element('site');
const directoryInput = element('directory');
const orderStatus = element('order-status');
const receiptInput = element('receipt-file');
const receiptStatus = element('receipt-status');
const viewNotice = element('view-notice');
const rows = element('rows');
let manifest;

function titleOf(name) {
  return PLAN_ATTACHMENTS[name]?.title ?? ATTACHMENTS[name]?.title ?? name;
}

function fillNotices(select) {
  const current = select.value;
  select.replaceChildren(...readableNotices().map(notice => new Option(notice.version, notice.version)));
  if (Array.from(select.options).some(option => option.value === current)) select.value = current;
}

function selectedNotice(select) {
  return readableNotices().find(notice => notice.version === select.value);
}

function orderFiles(notice, site) {
  const plan = resourcePlanFor(notice, site);
  if (plan) return plan.files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }));
  const registered = attachmentFor(notice);
  if (!registered) throw new Error('请先在编辑台登记本次正式简报的主要与备用现场说明。');
  if (!manifest) throw new Error('请选入本次正式公开目录以核对说明实物。');
  return [registered.primary, registered.fallback].map(name => {
    const file = manifest.files.find(entry => entry.path === resourcePlanPath(name));
    if (!file) throw new Error('所选公开目录没有这份现场说明。');
    return { name, bytes: file.bytes, sha256: file.sha256 };
  });
}

directoryInput.addEventListener('change', async () => {
  manifest = undefined;
  orderStatus.textContent = '';
  if (!directoryInput.files.length) return;
  try {
    const selected = await readReleaseDirectory(directoryInput.files, 'public');
    manifest = selected.manifest;
    orderStatus.textContent = `已核对 ${manifest.version} 公开目录的 ${manifest.files.length} 个文件。`;
    renderView();
  } catch (error) {
    orderStatus.textContent = error.message;
  }
});

element('order-form').addEventListener('submit', event => {
  event.preventDefault();
  const notice = selectedNotice(noticeSelect);
  const site = siteInput.value.trim();
  if (!notice) {
    orderStatus.textContent = '请先选择本次正式简报。';
    return;
  }
  try {
    const files = orderFiles(notice, site);
    const order = createGuideOrder(notice, site, files, FALLBACK_BUDGET_MS);
    downloadJSON(order, `guide-measure-order-${order.id}.json`);
    orderStatus.textContent = `已向 ${site} 发出 ${notice.version} 的现场说明实测检查单。`;
    renderView();
  } catch (error) {
    orderStatus.textContent = error.message;
  }
});

receiptInput.addEventListener('change', async () => {
  const file = receiptInput.files[0];
  if (!file) return;
  try {
    const receipt = readGuideReceipt(await file.text());
    if (receiptInput.files[0] !== file) return;
    const order = findGuideOrder(receipt.id);
    const { duplicated } = importGuideReceipt(receipt, order);
    receiptStatus.textContent = duplicated
      ? '这份实测回执已回交过，保留原办件事实，未重复登记。'
      : `已登记 ${receipt.site} 的现场说明实测回执。`;
    renderView();
  } catch (error) {
    if (receiptInput.files[0] === file) receiptStatus.textContent = error.message;
  } finally {
    if (receiptInput.files[0] === file) receiptInput.value = '';
  }
});

function resultLine(receipt, role) {
  const result = resultFor(receipt, role);
  if (!result) return '无对应实测';
  const label = role === 'primary' ? '主要' : '备用';
  if (!result.ok) return `${label}不可读：${result.error}`;
  return `${label}可读 · ${titleOf(result.name)} · ${result.elapsedMs} 毫秒`;
}

function renderView() {
  const notice = selectedNotice(viewNotice);
  rows.replaceChildren();
  if (!notice) return;
  const view = guideReceiptView(notice);
  if (!view.length) {
    const empty = document.createElement('p');
    empty.textContent = '本次正式简报还没有回交的现场说明实测回执。';
    rows.append(empty);
    return;
  }
  for (const row of view) {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    const source = row.expected.source === 'plan' ? '读者资源计划' : '编辑台现场说明登记';
    heading.textContent = `${row.site} · 现行安排来源：${source}`;
    const names = row.expected.files.map(file => titleOf(file.name)).join(' / ');
    const expectedLine = document.createElement('p');
    expectedLine.textContent = `现行主要/备用：${names || '尚未登记'}`;
    const primary = document.createElement('p');
    primary.textContent = row.primaryReady
      ? `主要说明可放行：${row.primaryReceipt.checkedAt} 实测通过。`
      : `主要说明暂不能放行：${row.primaryReason}`;
    const fallback = document.createElement('p');
    fallback.textContent = row.fallbackReady
      ? `现行备用说明已实测通过：${row.fallbackReceipt.checkedAt}。`
      : `兜底暂不能放行：${row.fallbackReason}`;
    const release = siteGuideRelease(notice, row.site);
    const releaseLine = document.createElement('p');
    releaseLine.textContent = release.ready
      ? '主要与现行备用均有一致实测结果，可办理本站正式放行。'
      : '本站正式放行条件未齐；只需主要说明的站点看主要结果，需兜底的站点还须补现行备用实测。';
    const list = document.createElement('ul');
    for (const receipt of row.receipts) {
      const item = document.createElement('li');
      const order = findGuideOrder(receipt.id);
      const budget = order?.budgetMs;
      const timing = receipt.fallbackMs !== null && receipt.fallbackMs !== undefined
        ? ` · 主要整段不可读，备用 ${receipt.fallbackMs} 毫秒可读（上限 ${budget ?? FALLBACK_BUDGET_MS} 毫秒，`
          + `${receipt.fallbackMs <= (budget ?? FALLBACK_BUDGET_MS) ? '满足' : '超出'}）`
        : '';
      item.textContent = `${receipt.checkedAt} 回交 · ${resultLine(receipt, 'primary')} · ${resultLine(receipt, 'fallback')}${timing}`;
      list.append(item);
    }
    section.append(heading, expectedLine, primary, fallback, releaseLine, list);
    rows.append(section);
  }
}

viewNotice.addEventListener('change', renderView);
window.addEventListener('storage', renderView);
fillNotices(noticeSelect);
fillNotices(viewNotice);
renderView();
