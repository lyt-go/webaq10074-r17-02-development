import { readRecords } from './release-evidence.js';
import { readableNotices } from './notices.js';
import { ATTACHMENTS } from './reader-attachment.js';
import { PLAN_ATTACHMENTS, resourcePlanFor } from './reader-resource-plan-store.js';
import { attachmentFor } from './reader-attachment.js';

export const GUIDE_ORDERS = 'release-verify-desk:guide-measure-orders';
export const GUIDE_RECEIPTS = 'release-verify-desk:guide-measure-receipts';
// 主要说明整段不可读时，从点击查看到备用正文可读的办理上限。
export const FALLBACK_BUDGET_MS = 900;
const ORDER_TYPE = 'guide-measure-order';
const RECEIPT_TYPE = 'guide-measure-receipt';
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][\da-z.-]+)?$/i;
const TOPIC_KEYS = new Set([...Object.keys(ATTACHMENTS), ...Object.keys(PLAN_ATTACHMENTS)]);

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0 && value === value.trim() && value.length <= 80;
}

function sameEdition(first, second) {
  return Boolean(first && second) && first.version === second.version
    && first.buildId === second.buildId && first.publishedAt === second.publishedAt;
}

export function currentNoticeFor(edition) {
  return readableNotices().find(notice => sameEdition(notice, edition));
}

function validateFile(file) {
  if (!file || !TOPIC_KEYS.has(file.name) || !Number.isSafeInteger(file.bytes) || file.bytes <= 0
      || !HASH.test(file.sha256 ?? '')) {
    throw new Error('现场说明缺少文件大小或校验值。');
  }
  return { name: file.name, bytes: file.bytes, sha256: file.sha256 };
}

function store(key, item) {
  localStorage.setItem(key, JSON.stringify({ ...readRecords(key), [item.id]: item }));
}

// 编辑台按本次正式简报、站点与当前主备说明实物发出实测检查单。
export function createGuideOrder(notice, site, files, budgetMs = FALLBACK_BUDGET_MS) {
  if (!hasText(site)) throw new Error('请输入接收实测的站点。');
  if (!Array.isArray(files) || files.length !== 2 || files[0].name === files[1].name) {
    throw new Error('请选择互不相同的主要与备用说明。');
  }
  const order = {
    type: ORDER_TYPE, formatVersion: 1, id: crypto.randomUUID(),
    site: site.trim(), version: notice.version, buildId: notice.buildId,
    publishedAt: notice.publishedAt, files: files.map(validateFile), budgetMs,
    issuedAt: new Date().toISOString(),
  };
  store(GUIDE_ORDERS, order);
  return order;
}

export function findGuideOrder(id) {
  return readRecords(GUIDE_ORDERS)[id];
}

export function readGuideOrder(text) {
  const order = JSON.parse(text);
  if (order?.type !== ORDER_TYPE || order.formatVersion !== 1 || !ID.test(order.id ?? '')
      || !hasText(order.site) || !VERSION.test(order.version ?? '') || !HASH.test(order.buildId ?? '')
      || !Number.isFinite(Date.parse(order.publishedAt)) || !Number.isFinite(Date.parse(order.issuedAt))
      || !Number.isSafeInteger(order.budgetMs) || order.budgetMs <= 0
      || !Array.isArray(order.files) || order.files.length !== 2) {
    throw new Error('请选择编辑台发出的现场说明实测检查单。');
  }
  return { ...order, files: order.files.map(validateFile) };
}

function validateResult(result) {
  if (!result || !TOPIC_KEYS.has(result.name)) throw new Error('实测回执缺少说明项目。');
  if (result.ok) {
    if (!Number.isSafeInteger(result.elapsedMs) || result.elapsedMs < 0
        || !HASH.test(result.sha256 ?? '')) {
      throw new Error('实测回执的可读结果不完整。');
    }
    return { name: result.name, ok: true, elapsedMs: result.elapsedMs, sha256: result.sha256 };
  }
  if (typeof result.error !== 'string' || !result.error.trim()) throw new Error('实测回执的失败原因不完整。');
  return { name: result.name, ok: false, error: result.error };
}

export function readGuideReceipt(text) {
  const receipt = JSON.parse(text);
  if (receipt?.type !== RECEIPT_TYPE || receipt.formatVersion !== 1 || !ID.test(receipt.id ?? '')
      || !hasText(receipt.site) || !VERSION.test(receipt.version ?? '') || !HASH.test(receipt.buildId ?? '')
      || !Number.isFinite(Date.parse(receipt.publishedAt)) || !Number.isFinite(Date.parse(receipt.checkedAt))
      || !Array.isArray(receipt.results) || receipt.results.length !== 2
      || new Set(receipt.results.map(result => result?.name)).size !== 2
      || (receipt.fallbackMs != null && (!Number.isSafeInteger(receipt.fallbackMs) || receipt.fallbackMs < 0))) {
    throw new Error('请选择检查席下载的现场说明实测回执。');
  }
  return {
    type: RECEIPT_TYPE, formatVersion: 1, id: receipt.id, site: receipt.site,
    version: receipt.version, buildId: receipt.buildId, publishedAt: receipt.publishedAt,
    checkedAt: receipt.checkedAt, results: receipt.results.map(validateResult),
    fallbackMs: receipt.fallbackMs ?? null,
  };
}

// 回交结果：同编号重复回交保留第一次的实测事实，不覆盖原办件。
export function importGuideReceipt(receipt, order) {
  const records = readRecords(GUIDE_RECEIPTS);
  const existing = records[receipt.id];
  if (existing) return { record: existing, duplicated: true };
  if (!order || order.id !== receipt.id || order.site !== receipt.site
      || !sameEdition(order, receipt) || order.files.length !== receipt.results.length
      || order.files.some((file, index) => file.name !== receipt.results[index].name)) {
    throw new Error('实测回执与本机发出的检查单或站点不符。');
  }
  const record = { ...receipt, importedAt: new Date().toISOString() };
  store(GUIDE_RECEIPTS, record);
  return { record, duplicated: false };
}

export function guideReceipts() {
  return Object.values(readRecords(GUIDE_RECEIPTS));
}

export function resultFor(receipt, role) {
  const order = findGuideOrder(receipt.id);
  const name = order?.files[role === 'primary' ? 0 : 1]?.name;
  return receipt.results.find(result => result.name === name);
}

// 站点当前应读到的主备说明实物：有资源计划按计划，否则按编辑台登记的现场说明。
export function expectedGuideFiles(edition, site) {
  const plan = resourcePlanFor(edition, site);
  if (plan) {
    return { source: 'plan', planId: plan.id, files: plan.files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })) };
  }
  const registered = attachmentFor(edition);
  if (!registered) return { source: 'none', files: [] };
  return { source: 'attachment', files: [
    { name: registered.primary, bytes: 0, sha256: '' },
    { name: registered.fallback, bytes: 0, sha256: '' },
  ] };
}

function resultMatchesFile(result, file) {
  if (!result?.ok || result.name !== file.name) return false;
  // 无清单实物时（编辑台直接登记）按说明名称核对；有清单时同时核对哈希。
  return !file.sha256 || result.sha256 === file.sha256;
}

function findPassingReceipt(site, edition, role) {
  const expected = expectedGuideFiles(edition, site);
  if (!expected.files.length) return undefined;
  const file = expected.files[role === 'primary' ? 0 : 1];
  return guideReceipts()
    .filter(receipt => receipt.site === site && sameEdition(receipt, edition))
    .sort((a, b) => Date.parse(a.checkedAt) - Date.parse(b.checkedAt))
    // 一张回执里同一角色只可能有一条结果；逐条核对，失败结果不会冒充通过。
    .find(receipt => receipt.results.some(result => resultMatchesFile(result, file)));
}

// 主要说明是否已有可供放行的实测结果：必须实测通过，且读到的主件与本次公开材料一致。
// 备用的通过记录、以及实物已变更后的旧备件记录，都不能充当主要说明的放行依据。
export function primaryReleaseReady(edition, site) {
  if (!currentNoticeFor(edition)) return { ready: false, reason: '本次正式简报已不在当前公开材料中。' };
  const expected = expectedGuideFiles(edition, site);
  if (!expected.files.length) return { ready: false, reason: '本站本次尚未登记主要与备用现场说明。' };
  const receipt = findPassingReceipt(site, edition, 'primary');
  if (!receipt) return { ready: false, reason: '主要说明尚无可供放行的实测结果。' };
  return { ready: true, receipt, expected };
}

// 备用说明是否已有与现行兜底安排一致的实测结果。
export function fallbackReleaseReady(edition, site) {
  if (!currentNoticeFor(edition)) return { ready: false, reason: '本次正式简报已不在当前公开材料中。' };
  const expected = expectedGuideFiles(edition, site);
  if (!expected.files.length) return { ready: false, reason: '本站本次尚未登记主要与备用现场说明。' };
  const receipt = findPassingReceipt(site, edition, 'fallback');
  if (!receipt) return { ready: false, reason: '现行备用说明尚无实测通过结果，可继续补办。' };
  return { ready: true, receipt, expected };
}

// 面向需兜底站点的放行：主要与现行备用都要各自有与本次实物一致的实测通过。
export function siteGuideRelease(edition, site) {
  const primary = primaryReleaseReady(edition, site);
  const fallback = fallbackReleaseReady(edition, site);
  return {
    ready: primary.ready && fallback.ready,
    primary,
    fallback,
    expected: primary.expected ?? fallback.expected,
  };
}

// 正式放行闸口：本期没有任何现场说明安排时不约束既有交接；
// 登记了现场说明后，只需主要说明的站点看主要实测；资源计划仍要求兜底的站点还要现行备用实测。
// 旧备件读数不能证明新备件能用，已领用站点的原办件事实不受影响。
export function assertGuideReleaseAllowed(delivery, site) {
  const edition = { version: delivery.version, buildId: delivery.buildId, publishedAt: delivery.publishedAt };
  const expected = expectedGuideFiles(edition, site);
  // 本期未登记现场说明，也无本站资源计划：保持原有交接流程，不施加实测约束。
  if (!expected.files.length) return { ready: true, skipped: true, expected };
  const needsFallback = expected.source === 'plan';
  if (needsFallback) {
    const decision = siteGuideRelease(edition, site);
    if (!decision.ready) {
      throw new Error(`${site} 尚未取得现行主要与备用说明一致的实测结果，不能正式发主要说明。`);
    }
    return decision;
  }
  const primary = primaryReleaseReady(edition, site);
  if (!primary.ready) throw new Error(`${site} 的${primary.reason}`);
  return { ready: true, primary, fallback: undefined, expected: primary.expected };
}

// 同一正式简报下各站点的实测回执视图数据。
export function guideReceiptView(edition) {
  const sites = [...new Set(guideReceipts()
    .filter(receipt => sameEdition(receipt, edition))
    .map(receipt => receipt.site))];
  return sites.map(site => {
    const expected = expectedGuideFiles(edition, site);
    const receipts = guideReceipts()
      .filter(receipt => receipt.site === site && sameEdition(receipt, edition))
      .sort((a, b) => Date.parse(b.checkedAt) - Date.parse(a.checkedAt));
    const primary = primaryReleaseReady(edition, site);
    const fallback = fallbackReleaseReady(edition, site);
    return {
      site, expected, receipts,
      primaryReady: primary.ready,
      fallbackReady: fallback.ready,
      primaryReceipt: primary.receipt,
      fallbackReceipt: fallback.receipt,
      primaryReason: primary.reason,
      fallbackReason: fallback.reason,
    };
  });
}
