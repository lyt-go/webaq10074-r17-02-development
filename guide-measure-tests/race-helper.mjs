import { driveUntil } from './harness.mjs';

const mod = path => new URL(`../frontend/${path}`, import.meta.url).href;
const attachment = await import(mod('reader-attachment.js'));
const resourcePlan = await import(mod('reader-resource-plan-store.js'));
const { fetchAttachment, openMeasuredAttachment } = attachment;
const { PLAN_ATTACHMENTS } = resourcePlan;

// 与 release-notice.js 完全相同的并行竞速结构（主要/备用同时发起，先到先得）。
export async function releaseNoticeRace(clock, { primary, fallback }) {
  const startedAt = clock.now();
  const promise = (async () => {
    const primaryAttempt = fetchAttachment(primary)
      .then(item => ({ fromFallback: false, item }))
      .catch(error => ({ error }));
    const fallbackAttempt = fetchAttachment(fallback)
      .then(item => ({ fromFallback: true, item }))
      .catch(error => ({ error }));
    const tagged = [primaryAttempt.then(outcome => ['primary', outcome]),
      fallbackAttempt.then(outcome => ['fallback', outcome])];
    const [which, first] = await Promise.race(tagged);
    let outcome = first;
    if (!outcome.item) {
      outcome = which === 'primary' ? await fallbackAttempt : await primaryAttempt;
    }
    if (!outcome.item) throw first.error || outcome.error || new Error('本次说明暂时不可用。');
    return { ...outcome, elapsedMs: clock.now() - startedAt };
  })();
  return (await driveUntil(clock, promise)).value;
}

// 旧版串行回退：先等主要失败，才开始取备用。
export async function serialOpen(clock, { primary, fallback }) {
  const startedAt = clock.now();
  const promise = (async () => {
    try {
      const item = await fetchAttachment(primary);
      return { fromFallback: false, item, elapsedMs: clock.now() - startedAt };
    } catch {
      const item = await fetchAttachment(fallback);
      return { fromFallback: true, item, elapsedMs: clock.now() - startedAt };
    }
  })();
  return (await driveUntil(clock, promise)).value;
}

// 与 guide-measure-check.js 相同的实测结构：并行下载、核对清单哈希并计时。
export async function measureOnce(clock, files) {
  const startedAt = clock.now();
  const promise = Promise.all(files.map(entry => openMeasuredAttachment(entry, undefined, PLAN_ATTACHMENTS)
    .then(resource => ({ name: entry.name, ok: true, elapsedMs: clock.now() - startedAt, sha256: resource.sha256 }))
    .catch(error => ({ name: entry.name, ok: false, elapsedMs: clock.now() - startedAt, error: error.message }))))
    .then(results => {
      const [primaryResult, fallbackResult] = results;
      return {
        type: 'guide-measure-receipt', formatVersion: 1, id: crypto.randomUUID(),
        site: '测试站', version: '3.2.0', buildId: 'a'.repeat(64),
        publishedAt: '2026-12-12T08:00:00.000Z', checkedAt: new Date().toISOString(),
        results, fallbackMs: !primaryResult.ok && fallbackResult.ok ? fallbackResult.elapsedMs : null,
      };
    });
  return (await driveUntil(clock, promise)).value;
}
