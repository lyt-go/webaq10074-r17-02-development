import { createDelegation } from './station-handover-delegation.js';
import { renderBulletin } from './bulletin.js';
import {
  closeDispatch, closingSheet, createDispatch, DISPATCH_KEY, dispatchRecords, dispatchSheet, downloadJSON,
  createSuccessor, hasAllConfirmations, importConfirmation, importRetirement, readDispatch, stationConfirmation, stationDelivery,
} from './dispatch-store.js';
import { confirmDelivery, createDelivery, findDelivery } from './handover-store.js';
import { readableNotices } from './notices.js';
import { isPrerelease, requireCanaryStations, saveStationReleaseScope, stationReleaseScope } from './canary-station-release.js';
import {
  PREPARATIONS, acceptedPreparation, decidePreparation, matchesPreparation, preparationRecord,
  preparedConfirmation, readPreparation, readPreparationDecision, savePreparation, savePreparedIntake,
  verifyPreparedConfirmation,
} from './canary-dispatch-preparation.js';
import { SITE_NOTICES, setSiteNotice, siteNotice } from './site-notice-store.js';
import { assertGuideReleaseAllowed } from './guide-measure-store.js';

const release = document.querySelector('#dispatch-release');
const sites = document.querySelector('#dispatch-sites');
const createStatus = document.querySelector('#dispatch-create-status');
const sheetInput = document.querySelector('#dispatch-file');
const station = document.querySelector('#dispatch-station');
const preview = document.querySelector('#dispatch-preview');
const extract = document.querySelector('#dispatch-extract');
const report = document.querySelector('#dispatch-report');
const stationStatus = document.querySelector('#dispatch-station-status');
const summary = document.querySelector('#dispatch-summary');
const progress = document.querySelector('#dispatch-progress');
const confirmation = document.querySelector('#dispatch-report-file');
const close = document.querySelector('#dispatch-close');
const download = document.querySelector('#dispatch-download');
const summaryStatus = document.querySelector('#dispatch-summary-status');
const retirementInput = document.querySelector('#retirement-report-file');
const successorSite = document.querySelector('#successor-station');
const successor = document.querySelector('#dispatch-create-successor');
const canaryForm = document.querySelector('#canary-station-form');
const canaryRelease = document.querySelector('#canary-release');
const canarySites = document.querySelector('#canary-stations');
const canarySave = document.querySelector('#canary-station-save');
const canaryResult = document.querySelector('#canary-station-result');
const prepare = document.querySelector('#dispatch-prepare-canary');
const canaryOffice = document.querySelector('#dispatch-canary-office');
const canaryOfficeStatus = document.querySelector('#dispatch-canary-office-status');
const allow = document.querySelector('#dispatch-canary-allow');
const withdraw = document.querySelector('#dispatch-canary-withdraw');
const canaryIntake = document.querySelector('#dispatch-canary-intake');
const decisionInput = document.querySelector('#dispatch-canary-decision');
const acceptPrepared = document.querySelector('#dispatch-canary-accept');
const activatePrepared = document.querySelector('#dispatch-canary-activate');

let sheet;
let preparation;
let stationDecision;

function showReleases() {
  const selected = release.value;
  const notices = readableNotices();
  release.replaceChildren(...notices.map(notice => new Option(notice.version, notice.version)));
  if (notices.some(notice => notice.version === selected)) release.value = selected;
  const selection = canaryRelease.value;
  const previews = notices.filter(notice => isPrerelease(notice.version));
  canaryRelease.replaceChildren(...previews.map(notice => new Option(notice.version, notice.version)));
  if (previews.some(notice => notice.version === selection)) canaryRelease.value = selection;
  canarySave.disabled = !previews.length;
  prepare.disabled = !isPrerelease(release.value);
}

release.addEventListener('change', () => { prepare.disabled = !isPrerelease(release.value); });

function readCanarySites() {
  const edition = readableNotices().find(notice => notice.version === canaryRelease.value);
  canarySites.value = stationReleaseScope(edition)?.sites.join('\n') ?? '';
  canaryResult.textContent = '';
}

canaryRelease.addEventListener('change', readCanarySites);
canaryForm.addEventListener('submit', event => {
  event.preventDefault();
  try {
    const edition = readableNotices().find(notice => notice.version === canaryRelease.value);
    const scope = saveStationReleaseScope(edition, canarySites.value.split(/\r?\n/));
    canaryResult.textContent = `已允许 ${scope.sites.join('、')} 接收 ${edition.version} 试点交件。`;
  } catch (error) {
    canaryResult.textContent = error.message;
  }
});

function currentDispatch() {
  return dispatchRecords().find(record => record.id === summary.value);
}

function showProgress(selected = summary.value) {
  const records = dispatchRecords();
  summary.replaceChildren(...records.map(record =>
    new Option(`${record.delivery.version} · ${record.sentAt} · ${record.id.slice(0, 8)}`, record.id)));
  summary.disabled = !records.length;
  if (records.some(record => record.id === selected)) summary.value = selected;
  const current = currentDispatch();
  const pending = current && preparationRecord(current.id);
  canaryOffice.hidden = !pending;
  canaryOfficeStatus.textContent = pending ? `${current.sites[0]} · ${{
    allowed: '已放行', withdrawn: '已撤回',
  }[pending.decision?.kind] ?? '待正式办理'}` : '';
  allow.disabled = pending?.decision?.kind === 'withdrawn';
  withdraw.disabled = pending?.decision?.kind === 'allowed';
  const selectedSite = successorSite.value;
  const nextSites = Object.keys(current?.retirements ?? {});
  successorSite.replaceChildren(...nextSites.map(site => new Option(site, site)));
  if (nextSites.includes(selectedSite)) successorSite.value = selectedSite;
  successorSite.disabled = !nextSites.length;
  successor.disabled = !nextSites.length;
  progress.replaceChildren(...(current?.sites ?? []).map(site => {
    const item = document.createElement('li');
    const receipt = Object.hasOwn(current.confirmations, site) ? current.confirmations[site] : undefined;
    const retired = nextSites.includes(site);
    item.textContent = retired ? `${site}：已退班，可发下一班`
      : receipt ? `${site}：已回传启用确认`
      : pending?.decision?.kind === 'withdrawn' ? `${site}：准备单已撤回`
      : pending && !pending.decision ? `${site}：等待正式放行` : `${site}：等待回传`;
    return item;
  }));
  close.disabled = !current || Boolean(current.closedAt) || !hasAllConfirmations(current);
  download.disabled = !current?.closedAt;
}

function showStation() {
  const available = Boolean(sheet?.sites.includes(station.value));
  station.disabled = !sheet;
  extract.disabled = !available || Boolean(preparation);
  report.disabled = true;
  canaryIntake.hidden = !preparation;
  acceptPrepared.disabled = true;
  activatePrepared.disabled = true;
  if (!available) return;
  if (preparation) {
    const local = acceptedPreparation(preparation, station.value);
    const received = local && findDelivery(station.value)?.receivedAt === local.receivedAt;
    if (local && siteNotice(station.value)?.receivedAt === local.receivedAt) {
      try {
        preparedConfirmation(preparation, station.value);
        report.disabled = false;
        stationStatus.textContent = '本站已启用本次试点指引，可回传确认。';
      } catch (error) {
        stationStatus.textContent = error.message;
      }
      return;
    }
    if (received) {
      activatePrepared.disabled = !matchesPreparation(stationDecision, preparation, station.value)
        || stationDecision.kind !== 'allowed' || stationDecision.id !== local.decisionId;
      stationStatus.textContent = '本站已领取试点交件，待启用。';
    } else if (local) {
      stationStatus.textContent = '这份试点交件已领取，本站另有更新的领取记录。';
    } else if (!matchesPreparation(stationDecision, preparation, station.value)) {
      stationStatus.textContent = '请选入这份准备单对应的本站办理结果。';
    } else if (stationDecision.kind === 'withdrawn') {
      stationStatus.textContent = '协调席已撤回本次试点，不能领取。';
    } else {
      acceptPrepared.disabled = false;
      stationStatus.textContent = '本站已获正式放行，请核对公开实物后领取。';
    }
    return;
  }
  try {
    stationConfirmation(sheet, station.value);
    report.disabled = false;
    stationStatus.textContent = '本站已启用本次指引，可回传确认。';
  } catch (error) {
    stationStatus.textContent = error.message;
  }
}

document.querySelector('#dispatch-create').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const notice = readableNotices().find(entry => entry.version === release.value);
    if (!notice) throw new Error('请先选择一份已经发布的读者简报。');
    const targetSites = sites.value.split(/\r?\n/);
    requireCanaryStations(notice, targetSites);
    const delivery = createDelivery(notice, notice.markup);
    // 正式放行前逐站核对：主要说明没有可供放行的实测结果时，不能给站点发正式主要说明。
    for (const site of targetSites.map(value => value.trim()).filter(Boolean)) {
      assertGuideReleaseAllowed(delivery, site);
    }
    const record = createDispatch(delivery, targetSites);
    downloadJSON(dispatchSheet(record), `dispatch-${record.id}.json`);
    createStatus.textContent = `已发出交接单，包含 ${record.sites.length} 个站点。`;
    showProgress(record.id);
  } catch (error) {
    createStatus.textContent = error.message;
  }
});

prepare.addEventListener('click', () => {
  try {
    const notice = readableNotices().find(entry => entry.version === release.value);
    if (!isPrerelease(notice?.version)) throw new Error('请选择已签发并发布的预发布简报。');
    const targetSites = [...new Set(sites.value.split(/\r?\n/).map(site => site.trim()).filter(Boolean))];
    if (targetSites.length !== 1) throw new Error('试点准备单只可发给一个站点。');
    requireCanaryStations(notice, targetSites);
    const record = createDispatch(createDelivery(notice, notice.markup), targetSites);
    const ticket = savePreparation(record);
    downloadJSON(ticket, `canary-preparation-${ticket.id}.json`);
    createStatus.textContent = `已向 ${targetSites[0]} 发出试点准备单，尚未放行领取。`;
    showProgress(record.id);
  } catch (error) {
    createStatus.textContent = error.message;
  }
});

async function downloadDecision(kind) {
  try {
    const record = currentDispatch();
    if (!record) throw new Error('请先选择确切的试点准备单。');
    const decide = () => {
      const status = preparationRecord(record.id);
      if (!status) throw new Error('请先选择确切的试点准备单。');
      if (kind === 'allowed' && !status.decision) {
        const live = readableNotices().find(notice => notice.version === record.delivery.version
          && notice.buildId === record.delivery.buildId && notice.publishedAt === record.delivery.publishedAt);
        if (!live) throw new Error('原正式简报已变更，不能放行这份准备单。');
        requireCanaryStations(live, record.sites);
      }
      return decidePreparation(record.id, kind);
    };
    const decision = navigator.locks ? await navigator.locks.request(PREPARATIONS + record.id, decide) : decide();
    downloadJSON(decision, `canary-${kind}-${decision.dispatchId}.json`);
    summaryStatus.textContent = kind === 'allowed' ? '已办理并下载正式放行单。' : '已办理并下载正式撤回单。';
    showProgress();
  } catch (error) {
    summaryStatus.textContent = error.message;
  }
}

allow.addEventListener('click', () => downloadDecision('allowed'));
withdraw.addEventListener('click', () => downloadDecision('withdrawn'));

sheetInput.addEventListener('change', async () => {
  const file = sheetInput.files[0];
  sheet = undefined;
  preparation = undefined;
  stationDecision = undefined;
  decisionInput.value = '';
  station.replaceChildren();
  preview.replaceChildren();
  stationStatus.textContent = '';
  showStation();
  if (!file) return;
  try {
    const contents = await file.text();
    if (sheetInput.files[0] !== file) return;
    preparation = readPreparation(contents);
    sheet = preparation ?? readDispatch(contents);
    station.replaceChildren(...sheet.sites.map(site => new Option(site, site)));
    renderBulletin(preview, sheet.delivery.markup);
    sheet.delivery.markup = preview.innerHTML;
    showStation();
  } catch (error) {
    if (sheetInput.files[0] === file) stationStatus.textContent = error.message;
  }
});

station.addEventListener('change', showStation);
extract.addEventListener('click', () => {
  if (!preparation) stationDelivery(sheet, station.value);
});

decisionInput.addEventListener('change', async () => {
  const file = decisionInput.files[0];
  const target = preparation;
  stationDecision = undefined;
  showStation();
  if (!file || !target) return;
  try {
    const decision = readPreparationDecision(await file.text());
    if (decisionInput.files[0] !== file || preparation !== target) return;
    if (!matchesPreparation(decision, target, station.value)) {
      throw new Error('办理结果不对应这份原试点单及本站。');
    }
    stationDecision = decision;
    showStation();
  } catch (error) {
    if (decisionInput.files[0] === file && preparation === target) stationStatus.textContent = error.message;
  }
});

acceptPrepared.addEventListener('click', () => {
  if (!preparation || stationDecision?.kind !== 'allowed'
      || !matchesPreparation(stationDecision, preparation, station.value)) return;
  try {
    if (!acceptedPreparation(preparation, station.value)) {
      const delivery = confirmDelivery(station.value, preparation.delivery, preview.innerHTML);
      savePreparedIntake(preparation, stationDecision, station.value, delivery);
    }
    showStation();
  } catch (error) {
    stationStatus.textContent = error.message;
  }
});

activatePrepared.addEventListener('click', () => {
  if (!preparation || stationDecision?.kind !== 'allowed'
      || !matchesPreparation(stationDecision, preparation, station.value)) return;
  const local = acceptedPreparation(preparation, station.value);
  const delivery = findDelivery(station.value);
  if (!local || local.decisionId !== stationDecision.id || delivery?.receivedAt !== local.receivedAt) return;
  try {
    if (siteNotice(station.value)?.receivedAt !== local.receivedAt) setSiteNotice(delivery);
    showStation();
  } catch (error) {
    stationStatus.textContent = error.message;
  }
});

report.addEventListener('click', () => {
  try {
    const record = preparation ? preparedConfirmation(preparation, station.value) : stationConfirmation(sheet, station.value);
    downloadJSON(record, `activation-${record.dispatchId}.json`);
    stationStatus.textContent = '已下载本站启用确认。';
  } catch (error) {
    showStation();
    stationStatus.textContent = error.message;
  }
});

summary.addEventListener('change', () => {
  summaryStatus.textContent = '';
  showProgress();
});

confirmation.addEventListener('change', async () => {
  const file = confirmation.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    if (confirmation.files[0] !== file) return;
    verifyPreparedConfirmation(JSON.parse(text));
    const record = importConfirmation(text);
    showProgress(record.id);
    summaryStatus.textContent = '已登记站点启用确认。';
  } catch (error) {
    if (confirmation.files[0] === file) summaryStatus.textContent = error.message;
  } finally {
    if (confirmation.files[0] === file) confirmation.value = '';
  }
});

retirementInput.addEventListener('change', async () => {
  const file = retirementInput.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    if (retirementInput.files[0] !== file) return;
    const record = importRetirement(text);
    showProgress(record.id);
    summaryStatus.textContent = '已登记本站核销回执。';
  } catch (error) {
    if (retirementInput.files[0] === file) summaryStatus.textContent = error.message;
  } finally {
    if (retirementInput.files[0] === file) retirementInput.value = '';
  }
});

successor.addEventListener('click', () => {
  try {
    const notice = readableNotices().find(entry => entry.version === release.value);
    if (!notice) throw new Error('请先选择一份已经发布的读者简报。');
    requireCanaryStations(notice, [successorSite.value]);
    const successorDelivery = createDelivery(notice, notice.markup);
    assertGuideReleaseAllowed(successorDelivery, successorSite.value);
    const record = createSuccessor(summary.value, successorSite.value, successorDelivery);
    downloadJSON(dispatchSheet(record), `dispatch-${record.id}.json`);
    createStatus.textContent = `已向 ${record.sites[0]} 发出下一班交接单。`;
    showProgress(record.id);
  } catch (error) {
    createStatus.textContent = error.message;
  }
});

close.addEventListener('click', () => {
  try {
    const record = closeDispatch(summary.value);
    showProgress(record.id);
    summaryStatus.textContent = '交接单已结案。';
  } catch (error) {
    summaryStatus.textContent = error.message;
  }
});

download.addEventListener('click', () => {
  const record = currentDispatch();
  if (record?.closedAt) downloadJSON(closingSheet(record), `summary-${record.id}.json`);
});

document.querySelector('#dispatch-delegate').addEventListener('submit', event => {
  event.preventDefault();
  const status = document.querySelector('#dispatch-delegate-result');
  const target = document.querySelector('#dispatch-delegate-target').value.trim();
  const site = document.querySelector('#dispatch-delegate-site').value.trim();
  try {
    const from = currentDispatch();
    const to = dispatchRecords().find(record => record.id === target);
    if (from?.retirements?.[site] || to?.retirements?.[site]) {
      throw new Error('已核销的值守不能再次交接。');
    }
    const record = createDelegation(from, to, site);
    downloadJSON(record, `retirement-delegation-${record.id}.json`);
    status.textContent = '已下载本站核销交接单，需由接手站登记。';
  } catch (error) {
    status.textContent = error.message;
  }
});

window.addEventListener('storage', event => {
  if (event.key === DISPATCH_KEY || event.key?.startsWith(PREPARATIONS)) showProgress();
  showReleases();
  if (sheet && (event.key === SITE_NOTICES || !preparation)) showStation();
});
showReleases();
readCanarySites();
showProgress();
