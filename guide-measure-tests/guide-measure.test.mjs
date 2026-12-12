import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import {
  FRONTEND, VirtualClock, makeFetch, makeDom, installGlobals, seedStorage,
  attachmentBytes, setStorage, currentStorage, driveUntil,
} from './harness.mjs';

let passed = 0;
async function test(name, fn) {
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('单个测试超过 15 秒未完成')), 15000)),
    ]);
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    console.error(error);
    process.exitCode = 1;
  }
}

const mod = path => new URL(`./${path}`, pathToFileURL(FRONTEND).href).href;

async function freshEnvironment(routes = {}) {
  const clock = new VirtualClock();
  const { window } = await makeDom();
  const { fetchImpl, calls } = makeFetch(clock, routes);
  await installGlobals(window, clock, fetchImpl);
  return { clock, window, calls, fetchImpl };
}

const PUBLISHED_AT = '2026-12-12T08:00:00.000Z';
const notice = (overrides = {}) => ({
  version: '3.2.0', buildId: 'a'.repeat(64), publishedAt: PUBLISHED_AT,
  markup: '<p>北岭步道开放</p>', ...overrides,
});

async function seedNotice(env, edition = notice()) {
  seedStorage(env.window, {
    'release-verify-desk:public-receipts': { [edition.version]: { version: edition.version, buildId: edition.buildId } },
    'release-verify-desk:reader-notices': { [edition.version]: edition },
  });
}

async function fileSpecs() {
  const directions = await attachmentBytes('directions.txt');
  const accessible = await attachmentBytes('accessible.txt');
  const transit = await attachmentBytes('transit.txt');
  return {
    directions: { name: 'directions', ...directions },
    accessible: { name: 'accessible', ...accessible },
    transit: { name: 'transit', ...transit },
  };
}

// ---------------------------------------------------------------------------
// 一、读者页并行竞速：主要说明迟到 1600ms 失败时，备用 ≤900ms 可读
// ---------------------------------------------------------------------------
console.log('一、读者页现场说明并行打开');

await test('主要与备用同时发起，主要迟到 1600ms 失败时备用先可读', async () => {
  const files = await fileSpecs();
  const env = await freshEnvironment({
    'directions.txt': { delay: 1600, ok: false },
    'accessible.txt': { delay: 800, text: files.accessible.text },
  });
  await seedNotice(env);
  setStorage(env.window, 'release-verify-desk:reader-attachments', {
    [JSON.stringify(['3.2.0', 'a'.repeat(64), PUBLISHED_AT])]: { primary: 'directions', fallback: 'accessible' },
  });
  const { releaseNoticeRace } = await import('./race-helper.mjs');
  const outcome = await releaseNoticeRace(env.clock, {
    primary: 'directions', fallback: 'accessible',
  });
  assert.equal(outcome.fromFallback, true);
  assert.ok(outcome.elapsedMs <= 900, `备用应在 900ms 内可读，实际 ${outcome.elapsedMs}`);
  assert.equal(env.calls.length, 2, '主要与备用应在点击时同时发起');
  assert.deepEqual(env.calls.map(call => call.at), [0, 0]);
});

await test('旧串行逻辑同等条件下必须等到主要失败（超过 1600ms）', async () => {
  const files = await fileSpecs();
  const env = await freshEnvironment({
    'directions.txt': { delay: 1600, ok: false },
    'accessible.txt': { delay: 800, text: files.accessible.text },
  });
  await seedNotice(env);
  const { serialOpen } = await import('./race-helper.mjs');
  const outcome = await serialOpen(env.clock, { primary: 'directions', fallback: 'accessible' });
  assert.equal(outcome.fromFallback, true);
  assert.ok(outcome.elapsedMs >= 1600, `串行回退须等主要失败，实际 ${outcome.elapsedMs}`);
});

await test('主要说明先到时优先呈现主要说明', async () => {
  const files = await fileSpecs();
  const env = await freshEnvironment({
    'directions.txt': { delay: 200, text: files.directions.text },
    'accessible.txt': { delay: 600, text: files.accessible.text },
  });
  await seedNotice(env);
  const { releaseNoticeRace } = await import('./race-helper.mjs');
  const outcome = await releaseNoticeRace(env.clock, { primary: 'directions', fallback: 'accessible' });
  assert.equal(outcome.fromFallback, false);
  assert.equal(outcome.elapsedMs, 200);
});

await test('主要说明迟到但最终可读、备用更快时先呈现备用，不再等主要', async () => {
  const files = await fileSpecs();
  const env = await freshEnvironment({
    'directions.txt': { delay: 1600, text: files.directions.text },
    'accessible.txt': { delay: 50, text: files.accessible.text },
  });
  await seedNotice(env);
  const { releaseNoticeRace } = await import('./race-helper.mjs');
  const outcome = await releaseNoticeRace(env.clock, { primary: 'directions', fallback: 'accessible' });
  assert.equal(outcome.fromFallback, true);
  assert.equal(outcome.elapsedMs, 50);
});

await test('两份说明都失败时报错且不展示正文', async () => {
  const env = await freshEnvironment({
    'directions.txt': { delay: 100, ok: false },
    'accessible.txt': { delay: 200, ok: false },
  });
  await seedNotice(env);
  const { releaseNoticeRace } = await import('./race-helper.mjs');
  await assert.rejects(() => releaseNoticeRace(env.clock, { primary: 'directions', fallback: 'accessible' }));
});

await test('禁用缓存：请求带 cache: no-store', async () => {
  const files = await fileSpecs();
  const env = await freshEnvironment({
    'directions.txt': { delay: 10, text: files.directions.text },
    'accessible.txt': { delay: 10, text: files.accessible.text },
  });
  await seedNotice(env);
  const { fetchAttachment } = await import(mod('reader-attachment.js'));
  await driveUntil(env.clock, fetchAttachment('directions'));
  assert.ok(env.calls.length > 0);
  assert.ok(env.calls.every(call => call.cache === 'no-store'));
});

await test('本期未登记现场说明时，放行闸口不约束既有交接', async () => {
  const env = await freshEnvironment();
  await seedNotice(env);
  const store = (await import(mod('guide-measure-store.js')));
  const notices = await import(mod('notices.js'));
  const edition = notices.readableNotices()[0];
  // 不写任何 reader-attachments / 资源计划。
  const decision = store.assertGuideReleaseAllowed(edition, '无说明站');
  assert.equal(decision.ready, true);
  assert.equal(decision.skipped, true);
});

// ---------------------------------------------------------------------------
// 二、第一次现场交接：主要结果未回交时不能放行；迟到一致结果可放行
// ---------------------------------------------------------------------------
console.log('二、第一次现场交接（旧检查席/另一设备回交次序）');

async function prepareDesk(env) {
  await seedNotice(env);
  const files = await fileSpecs();
  // 编辑台已为本次正式简报登记主要步行与无障碍备用说明。
  setStorage(env.window, 'release-verify-desk:reader-attachments', {
    [JSON.stringify([notice().version, notice().buildId, PUBLISHED_AT])]:
      { primary: 'directions', fallback: 'accessible' },
  });
  const store = await import(mod('guide-measure-store.js'));
  const notices = await import(mod('notices.js'));
  const edition = notices.readableNotices()[0];
  return { store, edition, files };
}

function orderReceipt(order, results, fallbackMs = null) {
  return {
    type: 'guide-measure-receipt', formatVersion: 1, id: order.id, site: order.site,
    version: order.version, buildId: order.buildId, publishedAt: order.publishedAt,
    checkedAt: new Date().toISOString(), results, fallbackMs,
  };
}

function okResult(file, elapsedMs) {
  return { name: file.name, ok: true, elapsedMs, sha256: file.sha256 };
}
function failResult(file, elapsedMs, error = '本次说明暂时不可用。') {
  return { name: file.name, ok: false, elapsedMs, error };
}

await test('只有备用通过记录时，主要说明没有可供放行的结果', async () => {
  const env = await freshEnvironment();
  const { store, edition, files } = await prepareDesk(env);
  const site = '北岭站';
  const order = store.createGuideOrder(edition, site, [files.directions, files.accessible]);
  const receipt = orderReceipt(order, [failResult(files.directions, 1600), okResult(files.accessible, 800)], 800);
  store.importGuideReceipt(store.readGuideReceipt(JSON.stringify(receipt)), store.findGuideOrder(order.id));
  const decision = store.primaryReleaseReady(edition, site);
  assert.equal(decision.ready, false);
  assert.match(decision.reason, /主要说明尚无可供放行的实测结果/);
  // 无资源计划站点：正式放行闸口拒绝。
  assert.throws(() => store.assertGuideReleaseAllowed(edition, site), /尚无可供放行的实测结果/);
});

await test('主要说明迟到但与本次公开材料一致后，可以从原视图真正放行', async () => {
  const env = await freshEnvironment();
  const { store, edition, files } = await prepareDesk(env);
  const site = '北岭站';
  // 另一台设备先回交：主要尚不可读，只读到备用。
  const otherOrder = store.createGuideOrder(edition, site, [files.directions, files.accessible]);
  const other = orderReceipt(otherOrder,
    [failResult(files.directions, 1600), okResult(files.accessible, 800)], 800);
  store.importGuideReceipt(store.readGuideReceipt(JSON.stringify(other)), otherOrder);
  assert.equal(store.primaryReleaseReady(edition, site).ready, false);
  // 原检查席的主要结果迟到，但其检查单是独立的一张；读到的主件哈希与现行主件一致。
  const primaryOrder = store.createGuideOrder(edition, site, [files.directions, files.accessible]);
  const primary = orderReceipt(primaryOrder,
    [okResult(files.directions, 300), okResult(files.accessible, 800)]);
  store.importGuideReceipt(store.readGuideReceipt(JSON.stringify(primary)), primaryOrder);
  const decision = store.assertGuideReleaseAllowed(edition, site);
  assert.equal(decision.ready, true);
  const view = store.guideReceiptView(edition).find(row => row.site === site);
  assert.equal(view.primaryReady, true);
  assert.equal(view.receipts.length, 2);
});

await test('重复回交同一回执保留原办件事实，不产生第二份记录', async () => {
  const env = await freshEnvironment();
  const { store, edition, files } = await prepareDesk(env);
  const order = store.createGuideOrder(edition, '北岭站', [files.directions, files.accessible]);
  const receipt = orderReceipt(order, [okResult(files.directions, 300), okResult(files.accessible, 800)]);
  const first = store.importGuideReceipt(store.readGuideReceipt(JSON.stringify(receipt)), order);
  const again = store.importGuideReceipt(store.readGuideReceipt(JSON.stringify(receipt)), order);
  assert.equal(first.duplicated, false);
  assert.equal(again.duplicated, true);
  assert.equal(store.guideReceipts().length, 1);
});

await test('已领用备用站的原签收与说明不因列表追上主件而改变', async () => {
  const env = await freshEnvironment();
  const { store, edition, files } = await prepareDesk(env);
  const handover = await import(mod('handover-store.js'));
  const site = '备用值守站';
  // 站点先真实领取并启用一份正式交件。
  const record = handover.confirmDelivery(site, { ...edition }, edition.markup);
  const siteNoticeStore = await import(mod('site-notice-store.js'));
  siteNoticeStore.setSiteNotice(record);
  // 之后主要结果才回交。
  const order = store.createGuideOrder(edition, site, [files.directions, files.accessible]);
  const receipt = orderReceipt(order, [okResult(files.directions, 300), okResult(files.accessible, 800)]);
  store.importGuideReceipt(store.readGuideReceipt(JSON.stringify(receipt)), order);
  const active = siteNoticeStore.siteNotice(site);
  assert.equal(active.receivedAt, record.receivedAt);
  assert.equal(active.version, edition.version);
  assert.equal(handover.findDelivery(site).receivedAt, record.receivedAt);
});

// ---------------------------------------------------------------------------
// 三、第二轮：备用从无障碍改成换乘后的资源计划
// ---------------------------------------------------------------------------
console.log('三、资源计划修改备用安排后的放行');

function planRecord(edition, site, planFiles, planId) {
  return {
    type: 'reader-resource-plan', formatVersion: 1, id: planId, site,
    delivery: { version: edition.version, buildId: edition.buildId, publishedAt: edition.publishedAt, markup: edition.markup },
    files: planFiles.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
    budget: 1024 * 1024, preload: '', confirmedAt: '2026-12-12T09:00:00.000Z',
  };
}

await test('主要实物未变且实测一致时，只需主要说明的站点可发真实正式件', async () => {
  const env = await freshEnvironment();
  const { store, edition, files } = await prepareDesk(env);
  // 值班席核准把备用从无障碍改成换乘。
  const planId = crypto.randomUUID();
  seedStorage(env.window, {
    ...currentStorage(env.window),
    'release-verify-desk:reader-resource-plans': {
      [JSON.stringify(['需兜底站', edition.version, edition.buildId, edition.publishedAt])]:
        planRecord(edition, '需兜底站', [files.directions, files.transit], planId),
    },
  });
  // 早先按旧安排（directions + accessible）发出的主要复测结果迟到。
  const oldOrder = store.createGuideOrder(edition, '只主站', [files.directions, files.accessible]);
  const latePrimary = orderReceipt(oldOrder, [okResult(files.directions, 400), okResult(files.accessible, 700)]);
  store.importGuideReceipt(store.readGuideReceipt(JSON.stringify(latePrimary)), oldOrder);
  // 只主站没有资源计划，主要结果与现行主件一致，可放行。
  const decision = store.assertGuideReleaseAllowed(edition, '只主站');
  assert.equal(decision.ready, true);
});

await test('旧备用读数不能证明新备件能用，需兜底站取不到新结果时不能放行', async () => {
  const env = await freshEnvironment();
  const { store, edition, files } = await prepareDesk(env);
  const site = '需兜底站';
  const planId = crypto.randomUUID();
  seedStorage(env.window, {
    ...currentStorage(env.window),
    'release-verify-desk:reader-resource-plans': {
      [JSON.stringify([site, edition.version, edition.buildId, edition.publishedAt])]:
        planRecord(edition, site, [files.directions, files.transit], planId),
    },
  });
  // 一条旧备用（accessible）结果迟到。
  const oldOrder = store.createGuideOrder(edition, site, [files.directions, files.accessible]);
  const stale = orderReceipt(oldOrder, [okResult(files.directions, 400), okResult(files.accessible, 700)]);
  store.importGuideReceipt(store.readGuideReceipt(JSON.stringify(stale)), oldOrder);
  const fallback = store.fallbackReleaseReady(edition, site);
  assert.equal(fallback.ready, false);
  assert.match(fallback.reason, /可继续补办/);
  assert.throws(() => store.assertGuideReleaseAllowed(edition, site), /不能正式发主要说明/);
  // 视图仍可看到补办入口状态。
  const view = store.guideReceiptView(edition).find(row => row.site === site);
  assert.equal(view.fallbackReady, false);
  assert.equal(view.primaryReady, true, '主要实物未变，主要结果仍有效');
});

await test('取得新安排（换乘）认可的备用结果后才为兜底站放行', async () => {
  const env = await freshEnvironment();
  const { store, edition, files } = await prepareDesk(env);
  const site = '需兜底站';
  const planId = crypto.randomUUID();
  seedStorage(env.window, {
    ...currentStorage(env.window),
    'release-verify-desk:reader-resource-plans': {
      [JSON.stringify([site, edition.version, edition.buildId, edition.publishedAt])]:
        planRecord(edition, site, [files.directions, files.transit], planId),
    },
  });
  const order = store.createGuideOrder(edition, site, [files.directions, files.transit]);
  const receipt = orderReceipt(order, [okResult(files.directions, 400), okResult(files.transit, 650)]);
  store.importGuideReceipt(store.readGuideReceipt(JSON.stringify(receipt)), order);
  const decision = store.assertGuideReleaseAllowed(edition, site);
  assert.equal(decision.ready, true);
  assert.equal(decision.expected.source, 'plan');
});

await test('每站只放行一份符合本次用途的正式移交件', async () => {
  const env = await freshEnvironment();
  const { store, edition, files } = await prepareDesk(env);
  const dispatchStore = await import(mod('dispatch-store.js'));
  const sites = ['只主站', '需兜底站'];
  const planId = crypto.randomUUID();
  seedStorage(env.window, {
    ...currentStorage(env.window),
    'release-verify-desk:reader-resource-plans': {
      [JSON.stringify(['需兜底站', edition.version, edition.buildId, edition.publishedAt])]:
        planRecord(edition, '需兜底站', [files.directions, files.transit], planId),
    },
  });
  const mainOrder = store.createGuideOrder(edition, '只主站', [files.directions, files.accessible]);
  store.importGuideReceipt(store.readGuideReceipt(JSON.stringify(
    orderReceipt(mainOrder, [okResult(files.directions, 400), okResult(files.accessible, 700)]))), mainOrder);
  const planOrder = store.createGuideOrder(edition, '需兜底站', [files.directions, files.transit]);
  store.importGuideReceipt(store.readGuideReceipt(JSON.stringify(
    orderReceipt(planOrder, [okResult(files.directions, 400), okResult(files.transit, 650)]))), planOrder);
  // 回交结果与正式放行同时提交：闸口逐站通过，每站一份交接单。
  for (const site of sites) store.assertGuideReleaseAllowed(edition, site);
  const record = dispatchStore.createDispatch({ ...edition }, sites);
  assert.deepEqual(record.sites, sites);
  assert.equal(record.confirmations[record.sites[0]], undefined);
});

// ---------------------------------------------------------------------------
// 四、实测检查席：实际下载并核对哈希，主要整段不可读时计时
// ---------------------------------------------------------------------------
console.log('四、实测检查席回执');

await test('实测回执记录并行下载结果与备用可读用时', async () => {
  const files = await fileSpecs();
  const env = await freshEnvironment({
    'directions.txt': { delay: 1600, ok: false },
    'accessible.txt': { delay: 700, text: files.accessible.text },
  });
  await seedNotice(env);
  const { measureOnce } = await import('./race-helper.mjs');
  const orderFiles = [
    { name: 'directions', bytes: files.directions.bytes, sha256: files.directions.sha256 },
    { name: 'accessible', bytes: files.accessible.bytes, sha256: files.accessible.sha256 },
  ];
  const receipt = await measureOnce(env.clock, orderFiles);
  assert.equal(receipt.results[0].ok, false);
  assert.equal(receipt.results[1].ok, true);
  // 驱动每轮含宏任务让出，量化后略大于名义 700ms；关键是备用在 900ms 办理上限内可读。
  assert.ok(receipt.fallbackMs >= 700, `备用用时不应早于名义延迟：${receipt.fallbackMs}`);
  assert.ok(receipt.fallbackMs <= 900, `备用用时 ${receipt.fallbackMs} 超过 900ms 上限`);
});

await test('说明内容与清单哈希不符时实测判失败', async () => {
  const files = await fileSpecs();
  const env = await freshEnvironment({
    'directions.txt': { delay: 10, text: files.directions.text },
    'accessible.txt': { delay: 10, text: '被替换的正文\n' },
  });
  await seedNotice(env);
  const { measureOnce } = await import('./race-helper.mjs');
  const receipt = await measureOnce(env.clock, [
    { name: 'directions', bytes: files.directions.bytes, sha256: files.directions.sha256 },
    { name: 'accessible', bytes: files.accessible.bytes, sha256: files.accessible.sha256 },
  ]);
  assert.equal(receipt.results[0].ok, true);
  assert.equal(receipt.results[1].ok, false);
  assert.match(receipt.results[1].error, /公开文件不符/);
});

console.log(`\n${passed} 项测试通过`);
