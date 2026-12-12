import { renderBulletin } from './bulletin.js';
import { readableNotices } from './notices.js';
import { createDelivery, downloadDelivery } from './handover-store.js';
import { CORRECTION_PREFIX, correctionPublication, readCorrection, submitCorrection } from './notice-corrections.js';
import { ATTACHMENT_STORAGE, attachmentFor, fetchAttachment } from './reader-attachment.js';
import { createReaderArrival } from './reader-arrival.js';

const version = document.querySelector('#reader-version');
const requestedVersion = new URLSearchParams(location.search).get('version') ?? '';
const noticeArticle = document.querySelector('#reader-notice');
const status = document.querySelector('#reader-state');
const download = document.querySelector('#download-handover');
const openCorrection = document.querySelector('#open-correction');
const correctionForm = document.querySelector('#correction-form');
const correctionComment = document.querySelector('#correction-comment');
const correctionTarget = document.querySelector('#correction-target');
const correctionResult = document.querySelector('#correction-result');
const correctionLookup = document.querySelector('#correction-lookup');
const correctionLookupId = document.querySelector('#correction-lookup-id');
const correctionLookupResult = document.querySelector('#correction-lookup-result');
const correctionPublished = document.querySelector('#correction-published');
const correctionDownload = document.querySelector('#download-corrected-notice');
const attachmentSection = document.querySelector('#reader-attachment');
const attachmentOpen = document.querySelector('#reader-attachment-open');
const attachmentResult = document.querySelector('#reader-attachment-result');
const attachmentDocument = document.querySelector('#reader-attachment-document');
const attachmentTitle = document.querySelector('#reader-attachment-title');
const attachmentText = document.querySelector('#reader-attachment-text');
const arrival = createReaderArrival();

let displayedNotice;
let correctionSource;
let displayedAttachmentKey = '';
let selectedAttachment;
let attachmentRequest;
let lookedUpId;

function showCorrectionResult() {
  correctionPublished.hidden = true;
  correctionPublished.replaceChildren();
  correctionDownload.hidden = true;
  correctionLookupResult.textContent = '';
  if (!lookedUpId) return;
  const correction = readCorrection(lookedUpId);
  if (!correction) {
    correctionLookupResult.textContent = '本机没有这个勘误编号。';
    return;
  }
  if (!correction.resolved) {
    correctionLookupResult.textContent = `勘误 ${correction.id} 待处理。`;
    return;
  }
  const published = correctionPublication(correction);
  correctionLookupResult.textContent = `勘误 ${correction.id} 已办结于 ${correction.resolved.publishedAt}。`;
  if (!published) {
    correctionLookupResult.textContent += '本次办结稿已不在当前公开简报中。';
    return;
  }
  renderBulletin(correctionPublished, published.markup);
  correctionPublished.hidden = false;
  correctionDownload.hidden = false;
}

correctionLookup.addEventListener('submit', event => {
  event.preventDefault();
  lookedUpId = correctionLookupId.value.trim().toLowerCase();
  showCorrectionResult();
});

correctionLookupId.addEventListener('input', () => {
  lookedUpId = undefined;
  showCorrectionResult();
});

correctionDownload.addEventListener('click', () => {
  const published = lookedUpId && correctionPublication(readCorrection(lookedUpId));
  if (published) downloadDelivery(createDelivery(published, correctionPublished.innerHTML));
  else showCorrectionResult();
});

function refreshAttachment(notice) {
  const record = attachmentFor(notice);
  const key = record ? JSON.stringify([notice.version, notice.publishedAt, notice.buildId, record]) : '';
  if (key === displayedAttachmentKey) return;
  attachmentRequest?.abort();
  attachmentRequest = undefined;
  selectedAttachment = undefined;
  displayedAttachmentKey = key;
  attachmentSection.hidden = !record;
  attachmentOpen.disabled = false;
  attachmentDocument.hidden = true;
  attachmentResult.textContent = '';
  attachmentTitle.textContent = '';
  attachmentText.textContent = '';
}

function showNotice() {
  const notice = readableNotices().find(entry => entry.version === version.value);
  displayedNotice = notice;
  arrival.refresh(notice);
  refreshAttachment(notice);
  download.disabled = !notice;
  openCorrection.disabled = !notice;
  if (!notice) {
    status.textContent = '当前没有可读简报。';
    noticeArticle.replaceChildren();
    return;
  }
  status.textContent = `${notice.version} 已发布。`;
  renderBulletin(noticeArticle, notice.markup);
}

function refresh() {
  const selected = version.value || requestedVersion;
  const notices = readableNotices();
  version.replaceChildren(...notices.map(notice => new Option(notice.version, notice.version)));
  if (notices.some(notice => notice.version === selected)) version.value = selected;
  showNotice();
}

openCorrection.addEventListener('click', () => {
  if (!displayedNotice) return;
  correctionSource = displayedNotice;
  correctionTarget.textContent = `针对 ${correctionSource.version} 于 ${correctionSource.publishedAt} 发布的简报。`;
  correctionResult.textContent = '';
  correctionForm.hidden = false;
  correctionComment.focus();
});

document.querySelector('#cancel-correction').addEventListener('click', () => {
  correctionForm.hidden = true;
  correctionForm.reset();
  correctionSource = undefined;
  correctionResult.textContent = '';
});

correctionForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!correctionSource) return;
  try {
    const correction = submitCorrection(correctionSource, correctionComment.value);
    correctionResult.textContent = `已提交勘误，编号 ${correction.id}。`;
    correctionLookupId.value = correction.id;
    lookedUpId = correction.id;
    showCorrectionResult();
    correctionForm.hidden = true;
    correctionForm.reset();
    correctionSource = undefined;
  } catch (error) {
    correctionResult.textContent = error.message;
  }
});

attachmentOpen.addEventListener('click', async () => {
  const record = attachmentFor(displayedNotice);
  if (!record || attachmentRequest) return;
  const request = new AbortController();
  attachmentRequest = request;
  selectedAttachment = undefined;
  attachmentOpen.disabled = true;
  attachmentDocument.hidden = true;
  attachmentResult.textContent = '正在打开现场说明。';
  const startedAt = performance.now();
  // 主要说明与备用说明同时发起：主要说明迟到失败不再拖慢备用说明的读取。
  const primaryAttempt = fetchAttachment(record.primary, request.signal)
    .then(item => ({ fromFallback: false, item }))
    .catch(error => ({ error }));
  const fallbackAttempt = fetchAttachment(record.fallback, request.signal)
    .then(item => ({ fromFallback: true, item }))
    .catch(error => ({ error }));
  try {
    const tagged = [primaryAttempt.then(outcome => ['primary', outcome]),
      fallbackAttempt.then(outcome => ['fallback', outcome])];
    const [which, first] = await Promise.race(tagged);
    if (attachmentRequest !== request) return;
    let outcome = first;
    // 先结束的一方失败时，只等待另一方一次；两方都失败则报错，不重复竞速已落定结果。
    if (!outcome.item) {
      const second = which === 'primary' ? await fallbackAttempt : await primaryAttempt;
      if (attachmentRequest !== request) return;
      outcome = second;
    }
    if (!outcome.item) throw first.error || outcome.error || new Error('本次说明暂时不可用。');
    selectedAttachment = outcome.item;
    attachmentTitle.textContent = outcome.item.title;
    attachmentText.textContent = outcome.item.text;
    attachmentDocument.hidden = false;
    const elapsed = Math.round(performance.now() - startedAt);
    attachmentResult.textContent = `${outcome.fromFallback ? '已打开备用说明' : '已打开主要说明'}（${elapsed} 毫秒）。`;
  } catch (error) {
    if (attachmentRequest === request) attachmentResult.textContent = error.message;
  } finally {
    if (attachmentRequest === request) {
      attachmentRequest = undefined;
      attachmentOpen.disabled = false;
    }
  }
});

document.querySelector('#reader-attachment-download').addEventListener('click', () => {
  if (!selectedAttachment) return;
  const { title, text } = selectedAttachment;
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${title}.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

window.addEventListener('storage', event => {
  if (event.key === ATTACHMENT_STORAGE) {
    refreshAttachment(displayedNotice);
    return;
  }
  if (event.key?.startsWith(CORRECTION_PREFIX)) {
    if (event.key === CORRECTION_PREFIX + lookedUpId) showCorrectionResult();
    return;
  }
  refresh();
  showCorrectionResult();
});
version.addEventListener('change', showNotice);
download.addEventListener('click', () => {
  const current = readableNotices().find(entry => entry.version === version.value);
  if (current) downloadDelivery(createDelivery(current, noticeArticle.innerHTML));
});
refresh();
