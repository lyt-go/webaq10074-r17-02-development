import { JSDOM } from 'jsdom';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FRONTEND = fileURLToPath(new URL('../frontend/', import.meta.url));
export const H = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

// 确定性的虚拟时钟：被测模块看到的 performance.now 完全由测试推进，不依赖真实等待。
export class VirtualClock {
  constructor() {
    this.nowMs = 0;
    this.timers = new Map();
    this.seq = 0;
  }
  now() {
    return this.nowMs;
  }
  setTimeout(fn, delay = 0) {
    const id = ++this.seq;
    this.timers.set(id, { at: this.nowMs + Math.max(0, delay), fn });
    return id;
  }
  clearTimeout(id) {
    this.timers.delete(id);
  }
  // 推进时长并同步执行到期回调；每轮之间清空微任务，让 Promise 链落定。
  async advance(ms) {
    const target = this.nowMs + ms;
    while (true) {
      const due = [...this.timers.values()].filter(timer => timer.at <= target)
        .sort((a, b) => a.at - b.at);
      if (!due.length) break;
      const next = due[0];
      this.timers.delete([...this.timers.entries()].find(([, t]) => t === next)[0]);
      this.nowMs = Math.max(this.nowMs, next.at);
      next.fn();
      await flushMicrotasks();
    }
    this.nowMs = target;
    await flushMicrotasks();
  }
}

export async function flushMicrotasks() {
  // 多轮 await，确保跨多个 then 的深层 Promise 链（含 advance 内部产生的链）全部落定。
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

// Node 的 webcrypto.subtle 等原生异步通过真实宏任务完成，虚拟时钟只调度假 fetch，
// 因此每轮额外让出一次真实宏任务，让原生 Promise（哈希计算）落定。
async function yieldMacrotask() {
  await new Promise(resolve => setImmediate(resolve));
}

// 有界推进虚拟时钟，直到目标 promise 落定；用 then 回调置位 + 充分排空微任务，
// 避免 marker 竞速因微任务次序把已落定 promise 误判为 pending。
export async function driveUntil(clock, promise, maxMs = 10000, step = 25) {
  let state = 'pending';
  let value;
  promise.then(v => { state = 'fulfilled'; value = v; }, e => { state = 'rejected'; value = e; });
  let guard = 0;
  const maxGuard = Math.ceil(maxMs / step) + 10;
  while (state === 'pending' && guard++ < maxGuard) {
    await clock.advance(step);
    await flushMicrotasks();
    await yieldMacrotask();
    await flushMicrotasks();
  }
  if (state === 'fulfilled') return { ok: true, value };
  if (state === 'rejected') throw value;
  throw new Error('虚拟时钟推进超过上限，流程可能无法落定。');
}

export async function settled(promise) {
  const marker = Symbol('pending');
  const value = await Promise.race([promise.then(() => true, () => false), Promise.resolve(marker)]);
  return value !== marker;
}

class FakeResponse {
  constructor(body, ok, isText) {
    this.ok = ok;
    this.status = ok ? 200 : 404;
    this._buffer = isText ? new TextEncoder().encode(body) : body;
  }
  async text() {
    return new TextDecoder().decode(this._buffer);
  }
  async arrayBuffer() {
    return this._buffer.buffer.slice(this._buffer.byteOffset, this._buffer.byteOffset + this._buffer.byteLength);
  }
}

// 按 reader-attachments/<file> 路由的假 fetch：每个文件可配置延迟、状态与替换正文。
export function makeFetch(clock, routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '');
    const file = path.split('reader-attachments/')[1];
    calls.push({ file, at: clock.now(), signal: init.signal, cache: init.cache });
    const route = routes[file];
    if (!route) throw new Error(`未配置的说明文件：${file}（路径 ${path}）`);
    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = clock.setTimeout(finish, route.delay ?? 0);
      init.signal?.addEventListener?.('abort', () => {
        if (settled) return;
        settled = true;
        clock.clearTimeout(timer);
        reject(new Error('AbortError'));
      });
    });
    if (!route.ok && route.ok !== undefined) return new FakeResponse('', false, true);
    const body = route.text ?? '';
    return new FakeResponse(body, true, true);
  };
  return { fetchImpl, calls };
}

export async function makeDom() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://127.0.0.1:5173/release-notice.html?version=3.2.0',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  return { dom, window };
}

// 在共享的全局环境上安装浏览器 API，供直接 import 前端 store 模块使用。
export async function installGlobals(window, clock, fetchImpl) {
  assignGlobal('window', window);
  assignGlobal('document', window.document);
  assignGlobal('localStorage', window.localStorage);
  assignGlobal('location', window.location);
  assignGlobal('navigator', window.navigator);
  assignGlobal('URLSearchParams', window.URLSearchParams);
  assignGlobal('Event', window.Event);
  assignGlobal('CustomEvent', window.CustomEvent);
  assignGlobal('performance', { now: () => clock.now() });
  assignGlobal('fetch', fetchImpl);
  assignGlobal('Response', window.Response);
  assignGlobal('Blob', window.Blob);
  // 强制使用 Node 的完整 WebCrypto（jsdom 自带的 subtle 在该上下文不会落定）。
  const nodeCrypto = (await import('node:crypto')).webcrypto;
  assignGlobal('crypto', nodeCrypto);
  assignWindow(window, 'crypto', nodeCrypto);
  assignWindow(window, 'performance', globalThis.performance);
  assignWindow(window, 'fetch', fetchImpl);
  window.URL.createObjectURL = () => 'blob:fake';
  window.URL.revokeObjectURL = () => {};
  await flushMicrotasks();
}

function assignWindow(window, name, value) {
  try {
    window[name] = value;
  } catch {
    Object.defineProperty(window, name, { value, configurable: true, writable: true });
  }
}

export function seedStorage(window, values) {
  window.localStorage.clear();
  for (const [key, value] of Object.entries(values)) {
    window.localStorage.setItem(key, JSON.stringify(value));
  }
}

export function currentStorage(window) {
  const all = {};
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    all[key] = JSON.parse(window.localStorage.getItem(key));
  }
  return all;
}

export function setStorage(window, key, value) {
  window.localStorage.setItem(key, JSON.stringify(value));
}

export function attachmentKey(edition) {
  return JSON.stringify([edition.version, edition.buildId, edition.publishedAt]);
}

export async function attachmentBytes(name) {
  const text = await readFile(join(FRONTEND, 'public/reader-attachments', name), 'utf8');
  return { text, bytes: new TextEncoder().encode(text).length, sha256: H(text) };
}

function assignGlobal(name, value) {
  try {
    globalThis[name] = value;
  } catch {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
}
