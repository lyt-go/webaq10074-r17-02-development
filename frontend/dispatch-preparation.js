import { isPrerelease } from './canary-station-release.js';
import { renderBulletin } from './bulletin.js';
import { createDispatch, dispatchSheet, readDispatch } from './dispatch-store.js';
import { createDelivery } from './handover-store.js';
import { downloadJSON } from './json-download.js';
import { readableNotices } from './notices.js';
import { readRecords, readReceipts } from './release-evidence.js';
import { assertGuideReleaseAllowed } from './guide-measure-store.js';

const OFFICE = 'release-verify-desk:dispatch-planning';
const STATION = 'release-verify-desk:dispatch-planning-acknowledgements';
const TYPE = 'release-dispatch-preparation';
const ACK = 'release-dispatch-preparation-acknowledgement';
const compose = document.querySelector('#prepare-dispatch');
const release = document.querySelector('#prepare-release');
const sites = document.querySelector('#prepare-sites');
const selected = document.querySelector('#prepared-dispatch');
const progress = document.querySelector('#prepared-progress');
const input = document.querySelector('#prepared-acknowledgement');
const download = document.querySelector('#prepared-download');
const finalize = document.querySelector('#prepared-release');
const officeResult = document.querySelector('#prepared-office-result');
const selection = document.querySelector('#station-preparation');
const station = document.querySelector('#prepared-station');
const article = document.querySelector('#prepared-notice');
const confirm = document.querySelector('#acknowledge-preparation');
const stationResult = document.querySelector('#prepared-station-result');
let incoming;

function validSites(value) {
  const cleaned = [...new Set(value.split(/\r?\n/).map(site => site.trim()).filter(Boolean))];
  if (!cleaned.length || cleaned.length > 80 || cleaned.some(site => site.length > 80)) {
    throw new Error('请输入 1 至 80 个有效站点，单个站点最多 80 字。');
  }
  return cleaned;
}

function identity({ version, buildId, publishedAt }) {
  return { version, buildId, publishedAt };
}

function stillPublished(delivery) {
  return readableNotices().some(notice => notice.version === delivery.version && notice.buildId === delivery.buildId
    && notice.publishedAt === delivery.publishedAt && notice.markup === delivery.markup);
}

function preparedRecords() {
  return Object.values(readRecords(OFFICE));
}

function savePreparation(record) {
  const records = readRecords(OFFICE);
  records[record.sheet.id] = record;
  localStorage.setItem(OFFICE, JSON.stringify(records));
}

function currentRecord() {
  return preparedRecords().find(record => record.sheet.id === selected.value);
}

function updateOffice(active = selected.value) {
  const currentVersion = release.value;
  release.replaceChildren(...readableNotices().filter(notice => !isPrerelease(notice.version))
    .map(notice => new Option(notice.version, notice.version)));
  if (Array.from(release.options).some(option => option.value === currentVersion)) release.value = currentVersion;
  const records = preparedRecords();
  selected.replaceChildren(...records.map(({ sheet }) =>
    new Option(`${sheet.delivery.version} · ${sheet.sites.join('、')} · ${sheet.id.slice(0, 8)}`, sheet.id)));
  if (records.some(({ sheet }) => sheet.id === active)) selected.value = active;
  const record = currentRecord();
  download.disabled = !record;
  finalize.disabled = !record || (!record.dispatch && (!stillPublished(record.sheet.delivery)
    || record.sheet.sites.some(site => !Object.hasOwn(record.acknowledged, site))));
  progress.replaceChildren(...(record?.sheet.sites ?? []).map(site => {
    const row = document.createElement('li');
    const state = record.dispatch ? '已放行' : Object.hasOwn(record.acknowledged, site) ? '已确认收件' : '等待收件';
    row.textContent = `${site}：${state}`;
    return row;
  }));
}

function sendPreparation(sheet) {
  downloadJSON(sheet, `dispatch-preparation-${sheet.id}.json`);
}

compose.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const notice = readableNotices().find(item => item.version === release.value);
    if (!notice || isPrerelease(notice.version)) throw new Error('请选择已正式发布的简报。试点请用现有放行入口。');
    const sheet = { type: TYPE, formatVersion: 1, id: crypto.randomUUID(), sentAt: new Date().toISOString(),
      delivery: createDelivery(notice, notice.markup), sites: validSites(sites.value) };
    await withPreparationLock(() => savePreparation({ sheet, acknowledged: {} }));
    sendPreparation(sheet);
    updateOffice(sheet.id);
    officeResult.textContent = '已发出准备单。准备单尚未放行。';
  } catch (error) {
    officeResult.textContent = error.message;
  }
});

selected.addEventListener('change', () => updateOffice());
download.addEventListener('click', () => {
  const record = currentRecord();
  if (record) sendPreparation(record.sheet);
});

function withPreparationLock(action) {
  return navigator.locks ? navigator.locks.request(OFFICE, action) : action();
}

input.addEventListener('change', async () => {
  const file = input.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (input.files[0] !== file) return;
    await withPreparationLock(() => {
      if (input.files[0] !== file) return;
      if (!data || typeof data !== 'object') throw new Error('请选择有效的准备单收件确认。');
      const record = preparedRecords().find(item => item.sheet.id === data.preparationId);
      const edition = record && identity(record.sheet.delivery);
      if (data.type !== ACK || data.formatVersion !== 1 || typeof data.site !== 'string' || !record
          || !record.sheet.sites.includes(data.site) || typeof data.acknowledgedAt !== 'string'
          || !Number.isFinite(Date.parse(data.acknowledgedAt))
          || Date.parse(data.acknowledgedAt) < Date.parse(record.sheet.sentAt)
          || !Object.keys(edition).every(key => edition[key] === data[key])) {
        throw new Error('收件确认与本次准备单的站点或正式简报不符。');
      }
      if (!Object.hasOwn(record.acknowledged, data.site)) {
        savePreparation({ ...record, acknowledged: { ...record.acknowledged, [data.site]: data.acknowledgedAt } });
      }
      updateOffice(record.sheet.id);
      officeResult.textContent = `${data.site} 的收件确认已登记。`;
    });
  } catch (error) {
    if (input.files[0] === file) officeResult.textContent = error.message;
  } finally {
    if (input.files[0] === file) input.value = '';
  }
});

finalize.addEventListener('click', async () => {
  const id = selected.value;
  try {
    const sheet = await withPreparationLock(() => {
      const record = preparedRecords().find(item => item.sheet.id === id);
      if (!record) throw new Error('请选择本机发出的准备单。');
      if (record.dispatch) return record.dispatch;
      if (!stillPublished(record.sheet.delivery)) throw new Error('准备单关联的正式简报已经变更。');
      if (record.sheet.sites.some(site => !Object.hasOwn(record.acknowledged, site))) {
        throw new Error('还有站点没有确认收到准备单。');
      }
      // 回交结果与正式放行同时办理时，逐站核对主要/备用实测，每站只放行符合本次用途的一份正式件。
      for (const site of record.sheet.sites) assertGuideReleaseAllowed(record.sheet.delivery, site);
      const dispatch = dispatchSheet(createDispatch(record.sheet.delivery, record.sheet.sites));
      savePreparation({ ...record, dispatch });
      return dispatch;
    });
    downloadJSON(sheet, `dispatch-${sheet.id}.json`);
    updateOffice(id);
    officeResult.textContent = '已放行并下载正式交接单。';
  } catch (error) {
    officeResult.textContent = error.message;
  }
});

function updateStation() {
  confirm.disabled = !incoming?.sites.includes(station.value);
}

selection.addEventListener('change', async () => {
  const file = selection.files[0];
  incoming = undefined;
  station.replaceChildren();
  article.replaceChildren();
  stationResult.textContent = '';
  updateStation();
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (selection.files[0] !== file) return;
    if (data?.type !== TYPE) throw new Error('请选择协调席发出的批次准备单。');
    incoming = readDispatch(JSON.stringify({ ...data, type: 'release-dispatch' }));
    station.replaceChildren(...incoming.sites.map(site => new Option(site, site)));
    renderBulletin(article, incoming.delivery.markup);
    updateStation();
  } catch (error) {
    if (selection.files[0] === file) stationResult.textContent = error.message;
  }
});

station.addEventListener('change', updateStation);
confirm.addEventListener('click', async () => {
  const preparation = incoming;
  const site = station.value;
  if (!preparation?.sites.includes(site)) return;
  const acknowledge = () => {
    if (readReceipts()[preparation.delivery.version]?.buildId !== preparation.delivery.buildId) {
      throw new Error('请先在本站验收同一构建的实际公开目录。');
    }
    const records = readRecords(STATION);
    const key = JSON.stringify([preparation.id, site]);
    if (Object.hasOwn(records, key)) return records[key];
    const acknowledgement = { type: ACK, formatVersion: 1, preparationId: preparation.id, site,
      ...identity(preparation.delivery), acknowledgedAt: new Date().toISOString() };
    localStorage.setItem(STATION, JSON.stringify({ ...records, [key]: acknowledgement }));
    return acknowledgement;
  };
  try {
    const acknowledgement = navigator.locks ? await navigator.locks.request(STATION, acknowledge) : acknowledge();
    downloadJSON(acknowledgement, `preparation-ack-${preparation.id}.json`);
    if (incoming === preparation && station.value === site) {
      stationResult.textContent = `${site} 已确认收到准备单，等待正式交接单。`;
    }
  } catch (error) {
    if (incoming === preparation && station.value === site) stationResult.textContent = error.message;
  }
});

window.addEventListener('storage', () => updateOffice());
updateOffice();
updateStation();
