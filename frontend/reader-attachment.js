import { readRecords } from './release-evidence.js';

export const ATTACHMENT_STORAGE = 'release-verify-desk:reader-attachments';
export const ATTACHMENTS = {
  directions: { title: '北岭现场步行说明', file: 'directions.txt' },
  accessible: { title: '北岭无障碍候车说明', file: 'accessible.txt' },
};

function attachmentKey(notice) {
  const { version, buildId, publishedAt } = notice;
  return JSON.stringify([version, buildId, publishedAt]);
}

export function attachmentFor(notice) {
  return notice ? readRecords(ATTACHMENT_STORAGE)[attachmentKey(notice)] : undefined;
}

export function saveAttachment(notice, primary, fallback) {
  if (!Object.hasOwn(ATTACHMENTS, primary) || !Object.hasOwn(ATTACHMENTS, fallback) || primary === fallback) {
    throw new Error('请选择两种不同的本站说明。');
  }
  const attachment = { primary, fallback };
  const records = readRecords(ATTACHMENT_STORAGE);
  localStorage.setItem(ATTACHMENT_STORAGE, JSON.stringify({ ...records, [attachmentKey(notice)]: attachment }));
}

export async function fetchAttachment(key, signal) {
  if (!Object.hasOwn(ATTACHMENTS, key)) throw new Error('本次说明尚不可用。');
  const { title, file } = ATTACHMENTS[key];
  const scopedReader = /^\/[\w-]+\/release-notice\.html$/.test(location.pathname);
  const base = scopedReader ? new URL('./', location.href) : import.meta.env.BASE_URL;
  const response = await fetch(`${base}reader-attachments/${file}`, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('本次说明暂时不可用。');
  const text = await response.text();
  if (!text.trim()) throw new Error('本次说明暂时不可用。');
  return { title, text };
}

// 主要与备用说明同时发起：主要先到用主要，主要在整段期间都没有可读正文时，
// 备用读到即可用，不再等主要说明失败后才开始取备用。
export function openAttachment(key, signal) {
  return fetchAttachment(key, signal);
}

// 实测核对：实际下载说明并与公开目录清单中的字节数、SHA-256 对照。
export async function openMeasuredAttachment(file, signal, map = ATTACHMENTS) {
  if (!Object.hasOwn(map, file.name)) throw new Error('请选择已有的读者现场说明。');
  const { title } = map[file.name];
  const scopedReader = /^\/[\w-]+\/release-notice\.html$/.test(location.pathname);
  const base = scopedReader ? new URL('./', location.href) : import.meta.env.BASE_URL;
  const response = await fetch(`${base}reader-attachments/${map[file.name].file}`,
    { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('本次说明暂时不可用。');
  const bytes = await response.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const digest = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
  const text = new TextDecoder().decode(bytes);
  if (!text.trim()) throw new Error('本次说明暂时不可用。');
  if (bytes.byteLength !== file.bytes || digest !== file.sha256) {
    throw new Error('说明内容与本站核对的公开文件不符。');
  }
  return { title, text, bytes: bytes.byteLength, sha256: digest };
}
