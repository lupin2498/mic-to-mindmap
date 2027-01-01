#!/usr/bin/env node
/* Kiểm thử giao diện thật bằng Playwright (Chromium, micro giả, nhận dạng giọng nói giả).
   - Tự bật máy chủ FastAPI trên thư mục dữ liệu tạm (không Ollama, không Whisper).
   - Tự dựng bản di động (như mobile/www) vào thư mục tạm và phục vụ ở origin khác: đó là bản ĐỘC LẬP (không máy chủ, lưu
     IndexedDB), cũng dùng để kiểm bản di động gọi API chéo origin khi người dùng nhập địa chỉ máy chủ. Mọi thứ nằm trong
     thư mục tạm nên chạy được nhiều lần --grep khác nhau cùng lúc.
   - Nhận dạng giọng nói: trang nào cũng được gắn một Web Speech API giả điều khiển được (window.__say...), hoặc một
     plugin M2MSpeech giả của ứng dụng di động; không bước nào gọi dịch vụ nhận dạng thật.
   - Bản PWA có bộ nhận dạng chạy ngay trong trang (asr/): chạy thật, chỉ thay mô hình tiếng Việt bằng mô hình "đồ chơi"
     vài chục KB trong asr-fixture/ (nghe các cặp âm sin, xem make_asr_fixture.py).
   Chạy:  node tests/e2e/run.js                 (tất cả)
          node tests/e2e/run.js --grep ghi-am   (lọc theo tên bước; không khớp bước nào là lỗi)
          node tests/e2e/run.js --shard 1/4     (chia các bước làm 4 phần, chạy phần 1; các phần chạy cùng lúc được)
          E2E_OUT=<thư mục> để lưu ảnh chụp. In PASS/FAIL từng bước, thoát mã khác 0 khi có bước đỏ. */
'use strict';
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const nodeCrypto = require('crypto');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = process.env.E2E_OUT || path.join(os.tmpdir(), 'm2m-e2e');
const grepIdx = process.argv.indexOf('--grep');
const GREP = grepIdx > -1 ? process.argv[grepIdx + 1] : '';
const shardIdx = process.argv.indexOf('--shard');
const [SHARD, SHARDS] = shardIdx > -1 ? process.argv[shardIdx + 1].split('/').map(Number) : [1, 1];
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const ASR_FIXTURE = path.join(__dirname, 'asr-fixture');
const XSS = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';
const VI = 'Hôm nay chúng ta họp về kế hoạch ra mắt sản phẩm mới. Kế hoạch ra mắt dự kiến vào tháng 12. ' +
  'Khách hàng đã phản hồi tốt về bản thử nghiệm. Bộ phận marketing cần chuẩn bị chiến dịch quảng cáo cho sản phẩm mới. ' +
  'An sẽ phụ trách liên hệ khách hàng lớn trước thứ sáu. Chúng ta thống nhất chốt ngân sách 500 triệu cho chiến dịch. ' +
  'Bình phải gửi báo cáo tiến độ vào ngày 15/11. Mọi người đồng ý tổ chức demo tại văn phòng.';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
function assert(cond, message) { if (!cond) throw new Error(`Khẳng định sai: ${message}`); }
function eq(actual, expected, message) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${message}: nhận ${JSON.stringify(actual)}, mong ${JSON.stringify(expected)}`);
}
async function until(fn, message, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (err) { last = err.message; }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Hết thời gian chờ: ${message} (giá trị cuối: ${JSON.stringify(last)})`);
}

const steps = [];
function step(name, fn, opts) { steps.push({ name, fn, opts: opts || {} }); }

let API = '';      // origin của máy chủ FastAPI
let WWW = '';      // origin của bản di động (mobile/www)
let PWA = '';      // địa chỉ bản cài PWA, phục vụ ở thư mục con như GitHub Pages (https://<tài khoản>.github.io/mic-to-mindmap/)
let browser;

async function api(method, url, body) {
  const resp = await fetch(API + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
  return { status: resp.status, data };
}
async function seedMeeting(title, transcript) {
  const m = (await api('POST', '/api/meetings', { title, participants: ['An', 'Bình'] })).data;
  await api('PUT', `/api/meetings/${m.id}/transcript`, { transcript: transcript || VI });
  await api('POST', `/api/meetings/${m.id}/process`, { transcribe: false });
  await until(async () => (await api('GET', `/api/meetings/${m.id}`)).data.status === 'done', `cuộc họp ${title} xử lý xong`);
  return m.id;
}
async function findMeeting(title) {
  return ((await api('GET', '/api/meetings')).data || []).find((m) => m.title === title);
}

/* Web Speech API giả: mỗi lần start() ghi lại, kết quả do bài test bơm vào (window.__say/__partial/__srEnd/__srError).
   window.__sr.auto: các câu tự phát ra ngay sau mỗi lần start(). stop() KHÔNG tự chốt phần đang nói dở (như vài
   trình duyệt thật), để kiểm ứng dụng tự giữ phần đó. */
function fakeWebSpeech(auto) {
  window.__sr = { starts: 0, stops: 0, active: null, auto: auto || [], lang: '', continuous: null, failStart: false };
  class FakeSR {
    start(track) {
      // như Chrome 133+: đối số không phải MediaStreamTrack thì ném TypeError ngay, không mở gì cả
      if (arguments.length && track !== undefined && !(track instanceof MediaStreamTrack)) {
        throw new TypeError("Failed to execute 'start' on 'SpeechRecognition': parameter 1 is not of type 'MediaStreamTrack'.");
      }
      if (window.__sr.failStart) throw new Error('InvalidStateError');
      window.__sr.track = track ? { kind: track.kind, readyState: track.readyState } : null;
      window.__sr.starts += 1; window.__sr.active = this; window.__sr.lang = this.lang; window.__sr.continuous = this.continuous;
      setTimeout(() => { if (this.onstart) this.onstart(); for (const text of window.__sr.auto) this._final(text); }, 20);
    }
    _emit(text, isFinal) { if (this.onresult) this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal })] }); }
    _final(text) { this._emit(text, true); }
    _partial(text) { this._emit(text, false); }
    _end() { if (window.__sr.active === this) window.__sr.active = null; if (this.onend) this.onend(); }
    _error(code) { if (this.onerror) this.onerror({ error: code }); }
    stop() { window.__sr.stops += 1; setTimeout(() => this._end(), 10); }
    abort() { this.stop(); }
  }
  window.SpeechRecognition = FakeSR; window.webkitSpeechRecognition = FakeSR;
  window.__say = (text) => { if (!window.__sr.active) throw new Error('bộ nhận dạng giả chưa chạy'); window.__sr.active._final(text); };
  window.__partial = (text) => { if (!window.__sr.active) throw new Error('bộ nhận dạng giả chưa chạy'); window.__sr.active._partial(text); };
  window.__srEnd = () => window.__sr.active && window.__sr.active._end();
  window.__srError = (code) => window.__sr.active && window.__sr.active._error(code);
}
/* Trình duyệt không có nhận dạng giọng nói (Firefox, WebView Android). */
function noWebSpeech() {
  window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined;
}
/* Plugin M2MSpeech giả của ứng dụng di động (Capacitor): ghi lại lời gọi, bài test bơm sự kiện bằng window.__nativeEmit. */
function fakeNativeSpeech() {
  window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined;   // WebView không có Web Speech API
  const native = window.__native = { calls: [], listeners: {}, startError: null, pending: '', awake: null, running: false };
  const emit = window.__nativeEmit = (name, data) => { (native.listeners[name] || []).slice().forEach((fn) => fn(data)); };
  window.__nativeSay = (text) => { if (!native.running) throw new Error('plugin giả chưa start'); emit('final', { text }); };
  window.Capacitor = { Plugins: { M2MSpeech: {
    addListener(name, fn) {
      (native.listeners[name] = native.listeners[name] || []).push(fn);
      return { remove() { const list = native.listeners[name]; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); } };
    },
    available() { return Promise.resolve({ available: true }); },
    start(options) {
      native.calls.push(['start', options]);
      if (native.startError) return Promise.reject(Object.assign(new Error(native.startError.message || 'lỗi'), { code: native.startError.code }));
      native.running = true;
      setTimeout(() => emit('state', { listening: true }), 5);
      return Promise.resolve({ started: true });
    },
    stop() {
      native.calls.push(['stop']);
      native.running = false;
      if (native.pending) { emit('final', { text: native.pending }); native.pending = ''; }
      emit('state', { listening: false });
      return Promise.resolve();
    },
    keepAwake(options) { native.calls.push(['keepAwake', options]); native.awake = options.on; return Promise.resolve(); },
    // nhận dạng từ file ghi âm có sẵn
    fileSupport() {
      const info = native.fileSupport || { available: true, onDevice: true };
      return native.fileSupportDelay ? new Promise((done) => setTimeout(() => done(info), native.fileSupportDelay)) : Promise.resolve(info);
    },
    fileBegin(options) {
      native.calls.push(['fileBegin', { name: options.name, size: options.size }]);
      const id = `f${++native.fileSeq}`;
      native.files[id] = [];
      return Promise.resolve({ id });
    },
    fileChunk(options) {
      native.calls.push(['fileChunk', { id: options.id, length: options.data.length }]);
      if (!native.files[options.id]) return Promise.reject(Object.assign(new Error('Không tìm thấy file tạm'), { code: 'unknown' }));
      native.files[options.id].push(options.data);
      return Promise.resolve();
    },
    fileTranscribe(options) {
      native.calls.push(['fileTranscribe', options]);
      if (native.fileError) return Promise.reject(Object.assign(new Error(native.fileError.message || 'lỗi'), { code: native.fileError.code }));
      return new Promise((resolve, reject) => { native.job = { id: options.id, resolve, reject }; });
    },
    fileCancel(options) {
      native.calls.push(['fileCancel', options]);
      if (native.job && native.job.id === options.id) {
        const job = native.job;
        native.job = null;
        job.reject(Object.assign(new Error('Đã hủy'), { code: 'cancelled' }));
      }
      delete native.files[options.id];
      return Promise.resolve();
    },
  } } };
  native.files = {}; native.fileSeq = 0; native.job = null; native.fileError = null; native.fileSupport = null;
  /* Ghép lại các khúc plugin đã nhận: độ dài và SHA-256, để so với file gốc. */
  window.__nativeFileBytes = async (id) => {
    const binary = (native.files[id] || []).map((b64) => atob(b64)).join('');
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return { length: bytes.length, sha: Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') };
  };
  window.__nativeFileDone = (text) => { const job = native.job; native.job = null; job.resolve({ text, duration: 754.5 }); };
  window.__nativeFileFail = (code, message) => {
    const job = native.job;
    native.job = null;
    job.reject(Object.assign(new Error(message || code), { code }));
  };
}
/* Plugin M2MFiles giả: giữ các file được yêu cầu lưu. files.next định trước lần lưu kế tiếp: 'cancel' (người dùng đóng bảng
   lưu), 'error' (ghi lỗi), 'hold' (bảng lưu còn mở, gọi files.release() mới xong). */
function fakeNativeFiles() {
  const files = window.__files = { saved: [], next: '', release: null };
  window.Capacitor.Plugins.M2MFiles = { save(options) {
    files.saved.push(options);
    const next = files.next;
    files.next = '';
    if (next === 'error') return Promise.reject(Object.assign(new Error('Không ghi được file vào chỗ đã chọn'), { code: 'storage' }));
    if (next === 'hold') return new Promise((resolve) => { files.release = () => resolve({ saved: true }); });
    return Promise.resolve({ saved: next !== 'cancel' });
  } };
}
/* Bảng Chia sẻ của iPhone khi chạy từ màn hình chính. share.next: tên lỗi cho lần mở kế tiếp; share.refuse: iOS luôn đòi cú chạm mới. */
function fakeShareSheet(standalone) {
  if (standalone) Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
  const share = window.__share = { files: [], keys: [], asked: 0, next: '', refuse: false, can: true };
  navigator.canShare = (data) => share.can && !!(data && data.files && data.files.length);
  navigator.share = async (data) => {
    share.asked += 1;
    const error = share.refuse ? 'NotAllowedError' : share.next;
    share.next = '';
    if (error) throw new DOMException('giả lập', error);
    share.keys = Object.keys(data);
    share.files.push(...data.files);
  };
}
const SPEECH = { web: fakeWebSpeech, none: noWebSpeech, native: fakeNativeSpeech };

/* Mở một trang mới kèm bộ gom lỗi console/pageerror. extra.speech: 'web' (mặc định) | 'none' | 'native';
   extra.auto: các câu bộ nhận dạng giả tự phát ra mỗi lần bật. */
async function open(url, viewport, extra) {
  const opts = Object.assign({}, extra || {});
  const speech = opts.speech || 'web';
  const auto = opts.auto || [];
  delete opts.speech; delete opts.auto;
  const context = await browser.newContext(Object.assign({ viewport, permissions: ['microphone'], acceptDownloads: true,
    hasTouch: viewport.width < 600, isMobile: viewport.width < 600, locale: 'vi-VN' }, opts));
  await context.addInitScript(SPEECH[speech], auto);
  const page = await context.newPage();
  page.errors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') page.errors.push(`console: ${msg.text()}`); });
  page.on('pageerror', (err) => page.errors.push(`pageerror: ${err.message}`));
  page.on('response', (resp) => { if (resp.status() >= 400) page.errors.push(`http ${resp.status()}: ${resp.request().method()} ${resp.url()}`); });
  page.apiCalls = [];
  page.requests = [];
  page.on('request', (req) => {
    page.requests.push(req.url());
    if (req.url().includes('/api/')) page.apiCalls.push(`${req.method()} ${req.url()}`);
  });
  if (url) {
    await page.goto(url);
    await page.waitForSelector('#btn-new-meeting');
  }
  return page;
}
/* Giữ các cuộc họp có tiêu đề nằm trong held.titles ở trạng thái "đang phân tích" cho tới khi bỏ khỏi tập. */
async function holdProcessing(page) {
  const held = { titles: new Set() };
  await page.route(/\/api\/meetings\/[0-9a-f]{12}$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const resp = await route.fetch();
    const json = await resp.json();
    if (resp.status() === 200 && held.titles.has(json.title)) { json.status = 'analyzing'; json.processing = true; json.analysis = null; }
    return route.fulfill({ response: resp, json });
  });
  return held;
}
async function analyzeText(page, title, text) {
  await page.click('.tab[data-tab="record"]');
  await page.fill('#meeting-title', title);
  await page.fill('#manual-transcript', text || VI);
  await page.click('#btn-analyze-text');
}
async function waitResult(page, title) {
  await until(() => page.evaluate((t) => document.querySelector('#tab-result').classList.contains('active')
    && document.querySelector('#result-title').value === t && document.querySelector('#result-status').hidden, title), `hiện kết quả của "${title}"`);
}
const activeTab = (page) => page.evaluate(() => document.querySelector('.tab.active').dataset.tab);
/* So với bề rộng khung nhìn bố cục (clientWidth), không phải innerWidth: trên điện thoại trang rộng hơn màn hình thì trình
   duyệt thu nhỏ cả trang và innerWidth rộng theo nội dung, nên so với innerWidth thì tràn ngang vẫn "đạt". */
const noOverflow = (page) => page.evaluate(() => document.scrollingElement.scrollWidth <= document.documentElement.clientWidth + 1);

// =============================================================== các bước
step('khoi-dong: trạng thái rỗng, huy hiệu cho biết đang chạy không cần AI, không lỗi console', async (ctx) => {
  // trình duyệt không có nhận dạng giọng nói (Firefox): nói rõ, và chỉ đường khác
  const bare = await open(API + '/', DESKTOP, { speech: 'none' });
  await until(() => bare.evaluate(() => document.querySelector('#badge-whisper').textContent === 'Giọng nói: máy không hỗ trợ'), 'huy hiệu khi không có nhận dạng');
  assert(/không có nhận dạng giọng nói/.test(await bare.textContent('#stt-line')) && await bare.isHidden('#live-captions-row'), 'dòng hướng dẫn khi không có nhận dạng');
  eq(bare.errors, [], 'lỗi console khi không có nhận dạng giọng nói');
  await bare.context().close();
  const page = ctx.page = await open(API + '/', DESKTOP);
  await until(() => page.evaluate(() => document.querySelector('#badge-ollama').textContent === 'Tóm tắt: không cần AI'), 'huy hiệu tóm tắt');
  eq(await page.textContent('#badge-whisper'), 'Giọng nói: nhận dạng trực tiếp', 'huy hiệu giọng nói');
  eq(await page.getAttribute('#badge-ollama', 'class'), 'badge ok', 'không cần AI không phải là trạng thái lỗi');
  assert(/chuyển thành văn bản ngay khi bạn nói/.test(await page.textContent('#stt-line')), 'dòng cho biết lời nói được chuyển thành văn bản');
  assert(await page.isChecked('#live-captions') && await page.isChecked('#auto-process'), 'mặc định: chuyển thành văn bản ngay và tự tóm tắt');
  assert((await page.textContent('#meeting-list')).includes('Chưa có cuộc họp nào'), 'danh sách rỗng có nội dung');
  await page.click('.tab[data-tab="result"]');
  assert(await page.isVisible('#result-empty'), 'tab kết quả có trạng thái rỗng');
  assert(await page.isHidden('#server-box'), 'bản web không hiện ô địa chỉ máy chủ');
  await page.click('.tab[data-tab="learning"]');
  await until(() => page.evaluate(() => document.querySelectorAll('#stats .stat').length === 7), 'thống kê học hỏi');
  assert((await page.textContent('#events')).includes('Chưa có gì được học'), 'nhật ký rỗng có nội dung');
  assert((await page.textContent('#glossary-table')).includes('Chưa có thuật ngữ nào'), 'bảng thuật ngữ rỗng có nội dung');
});

step('van-ban: dán văn bản → tóm tắt → sơ đồ tư duy (máy tính)', async (ctx) => {
  const page = ctx.page = await open(API + '/', DESKTOP);
  await page.selectOption('#meeting-language', 'auto');
  await page.fill('#meeting-participants', 'An, Bình');
  await analyzeText(page, 'Họp kế hoạch e2e');
  await waitResult(page, 'Họp kế hoạch e2e');
  assert((await page.inputValue('#edit-summary')).split('\n').length >= 3, 'có ít nhất 3 ý chính');
  assert((await page.locator('#mindmap .mm-node').count()) >= 4, 'mind map có nút');
  assert((await page.inputValue('#edit-transcript')).startsWith('Hôm nay'), 'transcript hiển thị');
  assert((await page.textContent('#result-meta')).includes('thuật toán không cần AI'), 'meta ghi cách tóm tắt');
  assert(/Xong! Tóm tắt bằng thuật toán không cần AI/.test(await page.textContent('#toast')), 'thông báo xong');
  // việc cần làm được tách thành đầu việc / người / hạn, không chép nguyên câu
  const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#actions-table tbody tr')).map((tr) =>
    [tr.querySelector('.a-task').value, tr.querySelector('.a-owner').value, tr.querySelector('.a-due').value]));
  assert(rows.some((r) => r[0] === 'Phụ trách liên hệ khách hàng lớn' && r[1] === 'An' && r[2] === 'trước thứ sáu'), `việc cần làm đã tách: ${JSON.stringify(rows)}`);
  // sơ đồ tư duy: có nhánh chủ đề, Quyết định và Việc cần làm, không lặp câu giữa các nhánh
  const nodes = await page.evaluate(() => Array.from(document.querySelectorAll('#mindmap .mm-node > text')).map((n) => n.textContent));
  assert(nodes.includes('Quyết định') && nodes.includes('Việc cần làm') && nodes.includes('Kế hoạch ra mắt'), `các nhánh: ${nodes.slice(0, 8).join(' | ')}`);
  eq(nodes.length, new Set(nodes).size, 'nút trùng nhau trong sơ đồ');
  const m = await findMeeting('Họp kế hoạch e2e');
  eq(m.language, 'auto', 'ngôn ngữ "Tự nhận dạng" được giữ nguyên');
  eq((await api('GET', `/api/meetings/${m.id}`)).data.transcript_source, 'manual', 'nguồn transcript');
  assert(await page.isHidden('#progress'), 'thanh tiến trình đã tắt');
  assert(await page.isEnabled('#btn-analyze-text'), 'nút tóm tắt bật lại');
  eq(await page.inputValue('#manual-transcript'), '', 'ô dán transcript được dọn');
  // bấm lặp nhanh không tạo trùng cuộc họp
  await page.click('.tab[data-tab="record"]');
  await page.fill('#meeting-title', 'Bấm đúp');
  await page.fill('#manual-transcript', VI);
  await page.dblclick('#btn-analyze-text');
  await waitResult(page, 'Bấm đúp');
  eq(((await api('GET', '/api/meetings')).data).filter((x) => x.title === 'Bấm đúp').length, 1, 'bấm đúp chỉ tạo một cuộc họp');
  // không đặt tiêu đề: lấy chủ đề nêu ở câu mở đầu, không còn một dãy "Cuộc họp" giống nhau
  await page.click('.tab[data-tab="record"]');
  await page.fill('#meeting-title', '');
  await page.fill('#manual-transcript', VI);
  await page.click('#btn-analyze-text');
  await waitResult(page, 'Kế hoạch ra mắt sản phẩm mới');
  eq(await page.locator('#mindmap .mm-node.root > text').textContent(), 'Kế hoạch ra mắt sản phẩm mới', 'gốc sơ đồ là tiêu đề tự đặt');
  await api('DELETE', `/api/meetings/${(await findMeeting('Kế hoạch ra mắt sản phẩm mới')).id}`);
});

step('xss: dữ liệu chứa HTML không được chạy ở bất kỳ màn hình nào', async (ctx) => {
  const id = await seedMeeting(XSS, `${VI} ${XSS} cần chuẩn bị ${XSS}.`);
  await api('PUT', `/api/meetings/${id}/analysis`, { summary: [XSS], decisions: [XSS], keywords: [XSS],
    action_items: [{ task: XSS, owner: XSS, due: XSS }], mindmap: { title: XSS, children: [{ title: XSS, children: [] }] } });
  await api('PUT', `/api/meetings/${id}/analysis`, { summary: [XSS, 'hai'] });
  for (let i = 0; i < 2; i++) await api('POST', `/api/meetings/${id}/rating`, { rating: 5, comment: XSS });
  await api('POST', '/api/glossary', { term: XSS, variant: `${XSS} sai` });
  const page = ctx.page = await open(API + '/', DESKTOP);
  await page.click('#meeting-list li');
  await page.waitForSelector('#result-body:not([hidden])');
  await page.click('.tab[data-tab="learning"]');
  await until(() => page.evaluate(() => document.querySelector('#ai-setup').textContent.includes('Góp ý trước đây')), 'gợi ý phong cách chứa góp ý');
  await page.fill('#ask-input', 'kế hoạch ra mắt sản phẩm');
  await page.click('#ask-form button');
  await until(() => page.evaluate(() => document.querySelectorAll('#ask-sources li').length > 0), 'có nguồn trả lời');
  await page.waitForTimeout(300);
  eq(await page.evaluate(() => window.__xss || 0), 0, 'số lần script chèn vào được chạy');
  eq(await page.evaluate(() => document.querySelectorAll('img[src="x"]').length), 0, 'số thẻ img bị chèn vào DOM');
  assert((await page.textContent('#ai-setup')).includes('<img src=x'), 'góp ý hiện dưới dạng chữ');
}, { allow: /Failed to load resource.*\/x\b|ERR_FILE_NOT_FOUND/ });

step('ket-qua: sửa tóm tắt, đánh giá, sửa transcript, thông báo "đã lưu" còn nguyên', async (ctx) => {
  await seedMeeting('Họp để sửa');
  const page = ctx.page = await open(API + '/', DESKTOP);
  await page.click('#meeting-list li:has-text("Họp để sửa")');
  await page.waitForSelector('#result-body:not([hidden])');
  await page.fill('#edit-summary', '- Ý thứ nhất đã sửa\n- Ý thứ hai đã sửa');
  await page.click('#btn-add-action');
  await page.locator('#actions-table tbody tr').last().locator('.a-task').fill('Việc mới thêm');
  await page.click('#btn-save-analysis');
  await until(() => page.evaluate(() => document.querySelector('#save-analysis-msg').textContent.includes('ví dụ mẫu')), 'thông báo đã lưu');
  await page.waitForTimeout(400);
  assert((await page.textContent('#save-analysis-msg')).includes('Đã lưu'), 'thông báo đã lưu không bị xóa');
  eq(await page.inputValue('#edit-summary'), '- Ý thứ nhất đã sửa\n- Ý thứ hai đã sửa', 'ý chính sau khi lưu');
  assert((await page.textContent('#result-meta')).includes('(đã sửa)'), 'meta ghi đã sửa');
  await page.click('#btn-rate');
  await until(() => page.evaluate(() => !document.querySelector('#toast').hidden), 'nhắc chọn số sao');
  await page.click('#stars button[data-v="4"]');
  await page.fill('#rating-comment', 'ghi rõ con số');
  await page.click('#btn-rate');
  await until(() => page.evaluate(() => document.querySelector('#rating-msg').textContent.includes('ví dụ mẫu')), 'thông báo đánh giá');
  const old = await page.inputValue('#edit-transcript');
  await page.fill('#edit-transcript', old.replace('bản thử nghiệm', 'bản beta'));
  await page.click('#btn-save-transcript');
  await until(() => page.evaluate(() => document.querySelector('#save-transcript-msg').textContent.includes('"thử nghiệm"→"beta"')), 'thông báo học thuật ngữ');
  // chờ đúng lượt phân tích mới: máy bận thì ngay sau cú bấm trang vẫn còn hiện kết quả cũ
  const again = page.waitForResponse(async (r) => r.request().method() === 'GET' && /\/api\/meetings\/[0-9a-f]{12}$/.test(r.url()) && !(await r.json()).processing);
  await page.click('#btn-save-transcript-reanalyze');
  await again;
  await until(() => page.evaluate(() => document.querySelector('#result-status').hidden && !!document.querySelector('#result-meta').textContent), 'phân tích lại xong');
  await page.waitForTimeout(100);
  // đổi tiêu đề; để trống thì trả về tiêu đề cũ thay vì hiện ô rỗng
  await page.fill('#result-title', 'Họp đã đổi tên');
  await page.press('#result-title', 'Tab');
  await until(async () => !!(await findMeeting('Họp đã đổi tên')), 'tiêu đề mới được lưu');
  await page.fill('#result-title', '   ');
  await page.press('#result-title', 'Tab');
  await until(() => page.evaluate(() => document.querySelector('#result-title').value === 'Họp đã đổi tên'), 'tiêu đề trống được trả về giá trị cũ');
  // xóa
  page.once('dialog', (d) => d.accept());
  await page.click('#btn-delete');
  await until(() => page.isVisible('#result-empty'), 'về trạng thái rỗng sau khi xóa');
  assert(!(await findMeeting('Họp đã đổi tên')), 'cuộc họp đã bị xóa trên máy chủ');
});

step('mindmap: chọn, sửa chữ, thêm, xóa, thu gọn, zoom, xuất SVG và PNG', async (ctx) => {
  await seedMeeting('Họp mind map');
  const page = ctx.page = await open(API + '/', DESKTOP);
  await page.click('#meeting-list li:has-text("Họp mind map")');
  await page.waitForSelector('#mindmap .mm-node');
  const count = () => page.locator('#mindmap .mm-node').count();
  const before = await count();
  const box = await page.locator('#mindmap').boundingBox();
  const inside = await page.evaluate(() => Array.from(document.querySelectorAll('#mindmap .mm-node')).filter((n) => {
    const r = n.getBoundingClientRect(), c = document.querySelector('#mindmap').getBoundingClientRect();
    return r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom;
  }).length);
  eq(inside, before, 'mọi nút nằm trong khung sau khi vừa khung');
  // màn rộng: đọc cột bên phải từ trên xuống rồi tới cột bên trái là đúng thứ tự người nói
  const reading = () => page.evaluate(() => {
    const middle = document.querySelector('#mindmap .mm-node.root').getBoundingClientRect().left;
    const branches = Array.from(document.querySelectorAll('#mindmap .mm-node:not(.root)')).filter((n) => n.querySelector(':scope > rect').getAttribute('fill') !== '#ffffff')
      .map((n) => { const r = n.getBoundingClientRect(); return { left: r.left < middle, y: r.top, name: n.querySelector(':scope > text').textContent }; });
    return branches.sort((a, b) => a.left - b.left || a.y - b.y).map((b) => (b.left ? 'trái: ' : 'phải: ') + b.name);
  });
  const names = (await api('GET', `/api/meetings/${(await findMeeting('Họp mind map')).id}`)).data.analysis.mindmap.children.map((c) => c.title);
  const placed = await reading();
  eq(placed, names.map((name, i) => (i < Math.ceil(names.length / 2) ? 'phải: ' : 'trái: ') + name), 'các nhánh xếp theo đúng thứ tự nói');
  // thêm nhánh mới vào gốc: các nhánh đang có giữ nguyên phía
  await page.locator('#mindmap .mm-node.root').click();
  await page.click('#mm-add-child');
  await page.waitForSelector('.mm-editor');
  await page.fill('.mm-editor', 'Nhánh thêm');
  await page.press('.mm-editor', 'Enter');
  const more = await reading();
  assert(more.length === placed.length + 1 && placed.every((b) => more.includes(b)), `thêm nhánh không làm nhánh khác đổi phía: ${JSON.stringify(more)}`);
  await page.locator('#mindmap .mm-node:has-text("Nhánh thêm")').click();
  await page.click('#mm-delete');
  eq(await reading(), placed, 'xóa nhánh vừa thêm thì trở lại như cũ');
  await page.locator('#mindmap .mm-node:not(.root)').first().click();
  eq(await page.locator('#mindmap .mm-node.selected').count(), 1, 'nhấp chọn một nút');
  await page.locator('#mindmap .mm-node.selected').dblclick();
  await page.waitForSelector('.mm-editor');
  await page.fill('.mm-editor', 'Nhánh đã sửa');
  await page.press('.mm-editor', 'Enter');
  assert((await page.textContent('#mindmap')).includes('Nhánh đã sửa'), 'sửa chữ nút');
  assert((await page.textContent('#save-analysis-msg')).includes('chưa lưu'), 'báo có thay đổi chưa lưu');
  await page.locator('#mindmap .mm-node:has-text("Nhánh đã sửa")').click();
  await page.click('#mm-add-child');
  await page.waitForSelector('.mm-editor');
  // chữ dài phải xuống dòng với mọi phông (máy CI dùng phông rộng hơn máy phát triển) mà đọc ra vẫn nguyên văn
  const longTitle = 'Ý con mới dài tới mức chắc chắn phải xuống dòng với mọi phông chữ trên mọi máy';
  await page.fill('.mm-editor', longTitle);
  await page.press('.mm-editor', 'Enter');
  eq(await count(), before + 1, 'thêm một nút');
  const longNode = page.locator('#mindmap .mm-node:has-text("Ý con mới")');
  assert(await longNode.locator('tspan').count() >= 2, 'nút dài được xuống dòng');
  eq(await longNode.locator('> text').textContent(), longTitle, 'chữ của nút nhiều dòng đọc ra không dính liền');
  await longNode.click();
  await page.click('#mm-delete');
  eq(await count(), before, 'xóa nút vừa thêm');
  await page.click('#mm-delete');
  await until(() => page.evaluate(() => !document.querySelector('#toast').hidden), 'nhắc chọn nút trước khi xóa');
  await page.locator('#mindmap .mm-toggle').first().click();
  assert(await count() < before, 'thu gọn nhánh giảm số nút');
  await page.locator('#mindmap .mm-toggle').first().click();
  eq(await count(), before, 'mở lại nhánh');
  const scale = () => page.evaluate(() => Number(/scale\(([\d.]+)\)/.exec(document.querySelector('#mindmap svg > g').getAttribute('transform'))[1]));
  const s0 = await scale();
  await page.click('#mm-zoom-in');
  assert(await scale() > s0, 'phóng to');
  const s1 = await scale();
  await page.click('#mm-zoom-out');
  assert(await scale() < s1, 'thu nhỏ');
  await page.mouse.move(box.x + 20, box.y + 20); await page.mouse.down(); await page.mouse.move(box.x + 120, box.y + 90, { steps: 4 }); await page.mouse.up();
  await page.click('#mm-fit');
  assert(Math.abs(await scale() - s0) < 0.01, 'vừa khung trả về tỉ lệ ban đầu');
  let [dl] = await Promise.all([page.waitForEvent('download'), page.click('#mm-export-svg')]);
  const svg = fs.readFileSync(await dl.path(), 'utf8');
  eq(dl.suggestedFilename(), 'Họp mind map-mindmap.svg', 'tên file SVG');
  assert(svg.startsWith('<svg') && svg.includes('viewBox'), `SVG có thẻ gốc và viewBox: ${svg.slice(0, 120)}`);
  assert(svg.includes('Nhánh đã sửa'), 'SVG chứa chữ của nút đã sửa');
  assert(!svg.includes('mm-editor') && (svg.match(/<tspan/g) || []).length >= before, 'SVG đủ nút, không lẫn ô sửa chữ');
  [dl] = await Promise.all([page.waitForEvent('download'), page.click('#mm-export-png')]);
  const png = fs.readFileSync(await dl.path());
  assert(png.length > 3000 && png.subarray(1, 4).toString() === 'PNG', `file PNG hợp lệ (${png.length} byte)`);
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  assert(w > 400 && h > 100, `PNG có kích thước hợp lý ${w}x${h}`);
  // lưu mind map đã sửa và đọc lại từ máy chủ
  await page.click('#btn-save-analysis');
  const m = await findMeeting('Họp mind map');
  await until(async () => JSON.stringify((await api('GET', `/api/meetings/${m.id}`)).data.analysis.mindmap).includes('Nhánh đã sửa'), 'mind map đã sửa được lưu');
  const [md] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export-md')]);
  const text = fs.readFileSync(await md.path(), 'utf8');
  assert(text.startsWith('# Họp mind map') && text.includes('Nhánh đã sửa') && text.includes('## Sơ đồ tư duy') && text.includes('## Văn bản'), 'file Markdown xuất ra đúng nội dung');
});

/* Theo dõi các luồng micro trang đã mở. Hộp thoại xin quyền thật luôn có độ trễ: giả lập để lộ lỗi bấm lặp. */
async function withFakeMic(page) {
  await page.addInitScript(() => {
    window.__streams = [];
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => { await new Promise((r) => setTimeout(r, 200)); const s = await orig(c); window.__streams.push(s); return s; };
  });
}
const RECORDING = /^Đang ghi/;   // "Đang ghi và chuyển thành văn bản…" hoặc "Đang ghi âm…"
const recState = (page) => page.textContent('#rec-state');
const waitRecording = (page, message) => until(async () => RECORDING.test(await recState(page)), message || 'bắt đầu ghi');
const say = (page, text) => page.evaluate((t) => window.__say(t), text);
const liveTracks = (page) => page.evaluate(() => window.__streams.reduce((n, s) => n + s.getTracks().filter((t) => t.readyState === 'live').length, 0));

const SPOKEN = ['hôm nay chúng ta họp về kế hoạch ra mắt sản phẩm mới', 'kế hoạch ra mắt dự kiến vào tháng 12',
  'khách hàng đã phản hồi tốt về bản thử nghiệm', 'an sẽ phụ trách liên hệ khách hàng lớn trước thứ sáu',
  'chúng ta thống nhất chốt ngân sách 500 triệu cho chiến dịch', 'bình phải gửi báo cáo tiến độ vào ngày 15 tháng 11',
  'bộ phận marketing cần chuẩn bị chiến dịch quảng cáo cho sản phẩm mới'];

step('ghi-am: nói → văn bản hiện ngay → xem trước → dừng là tự tóm tắt và vẽ sơ đồ tư duy', async (ctx) => {
  const page = ctx.page = await open(null, DESKTOP);
  await withFakeMic(page);
  await page.goto(API + '/');
  await page.fill('#meeting-participants', 'An, Bình');
  await page.click('#btn-record');
  await waitRecording(page);
  eq(await recState(page), 'Đang ghi và chuyển thành văn bản…', 'dòng trạng thái khi vừa ghi vừa nhận dạng');
  assert(await page.isEnabled('#btn-pause') && await page.isEnabled('#btn-stop'), 'nút tạm dừng và dừng bật');
  eq(await page.evaluate(() => [window.__sr.lang, window.__sr.continuous]), ['vi-VN', true], 'ngôn ngữ và chế độ nhận dạng');
  // phần đang nói dở hiện màu nhạt, câu đã chốt thành văn bản có viết hoa và dấu chấm
  await page.evaluate(() => window.__partial('hôm nay chúng ta'));
  eq(await page.textContent('#live-transcript .interim'), 'hôm nay chúng ta', 'phần đang nói dở');
  await say(page, SPOKEN[0]);
  eq(await page.textContent('#live-transcript'), 'Hôm nay chúng ta họp về kế hoạch ra mắt sản phẩm mới. ', 'câu đầu tiên');
  assert(await page.isHidden('#live-preview'), 'mới một câu thì chưa xem trước');
  for (const sentence of SPOKEN.slice(1, 5)) await say(page, sentence);
  // xem trước tự cập nhật trong lúc nói, không gọi máy chủ
  const calls = page.apiCalls.length;
  await until(() => page.evaluate(() => !document.querySelector('#live-preview').hidden && document.querySelectorAll('#live-summary li').length >= 3
    && document.querySelectorAll('#live-mindmap .mm-node').length >= 5), 'xem trước ý chính và sơ đồ tư duy');
  eq(await page.locator('#live-mindmap .mm-node.root > text').textContent(), 'Kế hoạch ra mắt sản phẩm mới', 'gốc sơ đồ xem trước lấy từ câu mở đầu');
  eq(page.apiCalls.length, calls, 'số lời gọi máy chủ khi xem trước');
  await page.locator('#live-mindmap .mm-node:not(.root)').first().dblclick();
  eq(await page.locator('.mm-editor').count(), 0, 'sơ đồ xem trước chỉ để xem, không sửa được');
  // dịch vụ nhận dạng tự ngắt (im lặng, hết phiên): tự chạy lại, không mất chữ, người dùng không phải làm gì
  await page.evaluate(() => { window.__partial('bình phải gửi'); window.__srEnd(); });
  await until(() => page.evaluate(() => window.__sr.starts === 2 && !!window.__sr.active), 'bộ nhận dạng tự chạy lại');
  assert((await page.textContent('#live-transcript')).includes('Bình phải gửi.'), 'phần đang nói dở lúc dịch vụ ngắt được giữ lại');
  eq(await recState(page), 'Đang ghi và chuyển thành văn bản…', 'vẫn đang ghi sau khi dịch vụ tự chạy lại');
  await until(async () => (await page.textContent('#rec-timer')) >= '00:01', 'đồng hồ chạy', 5000);
  // tạm dừng: đồng hồ đứng, nhận dạng dừng; tiếp tục: chạy lại
  await page.click('#btn-pause');
  const t1 = await page.textContent('#rec-timer');
  await until(() => page.evaluate(() => !window.__sr.active), 'nhận dạng dừng khi tạm dừng');
  await page.waitForTimeout(1300);
  eq(await page.textContent('#rec-timer'), t1, 'đồng hồ đứng yên khi tạm dừng');
  eq(await page.textContent('#btn-pause'), '▶ Tiếp tục', 'nhãn nút khi tạm dừng');
  await page.click('#btn-pause');
  await until(() => page.evaluate(() => window.__sr.starts === 3 && !!window.__sr.active), 'nhận dạng chạy lại sau khi tiếp tục');
  await say(page, SPOKEN[5]);
  await page.evaluate(() => window.__partial('bộ phận marketing cần chuẩn bị chiến dịch'));   // đang nói dở thì bấm dừng
  await page.click('#btn-stop');
  // dừng là tự xử lý: không phải bấm thêm nút nào
  await until(() => page.evaluate(() => document.querySelector('#tab-result').classList.contains('active')
    && document.querySelector('#result-status').hidden && !document.querySelector('#result-body').hidden), 'tự mở kết quả sau khi dừng', 10000);
  eq(await liveTracks(page), 0, 'micro đã tắt sau khi dừng');
  eq(await page.inputValue('#result-title'), 'Kế hoạch ra mắt sản phẩm mới', 'tiêu đề tự đặt theo nội dung');
  const transcript = await page.inputValue('#edit-transcript');
  assert(transcript.startsWith('Hôm nay chúng ta họp về') && transcript.endsWith('Bộ phận marketing cần chuẩn bị chiến dịch.'), `văn bản đủ từ đầu tới câu nói dở cuối: ${transcript.slice(-80)}`);
  eq(await page.textContent('#transcript-source'), '(nhận dạng trực tiếp khi nói)', 'nguồn văn bản');
  assert((await page.inputValue('#edit-summary')).split('\n').length >= 3, 'có ý chính');
  assert((await page.inputValue('#edit-decisions')).includes('500 triệu'), 'có quyết định');
  const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#actions-table tbody tr')).map((tr) =>
    [tr.querySelector('.a-task').value, tr.querySelector('.a-owner').value, tr.querySelector('.a-due').value]));
  assert(rows.some((r) => r[1] === 'An' && r[2] === 'trước thứ sáu') && rows.some((r) => r[1] === 'Bình' && r[2] === 'ngày 15 tháng 11'), `việc cần làm có người và hạn: ${JSON.stringify(rows)}`);
  assert((await page.locator('#mindmap .mm-node').count()) >= 6, 'sơ đồ tư duy có nút');
  // máy tính: vẫn ghi kèm file âm thanh để nghe lại
  const m = await findMeeting('Kế hoạch ra mắt sản phẩm mới');
  const full = (await api('GET', `/api/meetings/${m.id}`)).data;
  eq([full.status, full.has_audio, full.transcript_source, full.engine], ['done', true, 'browser', 'heuristic'], 'cuộc họp trên máy chủ');
  assert(full.duration_sec > 1 && full.duration_sec < 60, `thời lượng hợp lý (${full.duration_sec})`);
  const audio = await fetch(`${API}/api/meetings/${m.id}/audio`);
  eq(audio.headers.get('content-type'), 'audio/webm', 'kiểu nội dung âm thanh phát lại');
  assert((await audio.arrayBuffer()).byteLength > 1000, 'âm thanh trên máy chủ có dữ liệu');
  await page.click('.tab[data-tab="record"]');
  assert(await page.isHidden('#progress') && await page.isHidden('#preview') && await page.isHidden('#live-preview') && await page.isHidden('#live-transcript'), 'tab ghi âm được dọn sau khi xử lý xong');
  eq(await recState(page), 'Sẵn sàng. Nhấn nút đỏ để bắt đầu.', 'dòng trạng thái về ban đầu');
});

step('ghi-am-tay: tắt tự động thì dừng xong được nghe lại rồi mới bấm xử lý; không nhận dạng được gì thì báo rõ', async (ctx) => {
  const page = ctx.page = await open(null, DESKTOP);
  await withFakeMic(page);
  await page.goto(API + '/');
  await page.uncheck('#auto-process');
  await page.fill('#meeting-title', 'Bản ghi xử lý tay');
  await page.click('#btn-record');
  await waitRecording(page);
  for (const sentence of SPOKEN.slice(0, 3)) await say(page, sentence);
  await page.waitForTimeout(1200);
  await page.click('#btn-stop');
  await page.waitForSelector('#preview:not([hidden])');
  eq(await liveTracks(page), 0, 'micro đã tắt sau khi dừng');
  assert(/MB · 00:0\d · 32 từ đã nhận dạng/.test(await page.textContent('#preview-info')), `thông tin bản ghi: ${await page.textContent('#preview-info')}`);
  eq(await recState(page), 'Đã dừng. Nhấn "Tóm tắt & vẽ sơ đồ tư duy" để xử lý.', 'hướng dẫn sau khi dừng');
  const size = await page.evaluate(async () => (await (await fetch(document.querySelector('#audio-preview').src)).blob()).size);
  assert(size > 1000, `bản ghi nghe lại được (${size} byte)`);
  assert(!(await findMeeting('Bản ghi xử lý tay')), 'chưa bấm xử lý thì chưa gửi gì đi');
  await page.reload();
  await page.waitForSelector('#btn-new-meeting');
  assert(!(await page.isChecked('#auto-process')), 'lựa chọn tắt tự động được nhớ sau khi tải lại trang');
  // ghi lại rồi bấm xử lý
  await page.fill('#meeting-title', 'Bản ghi xử lý tay');
  await page.click('#btn-record');
  await waitRecording(page);
  for (const sentence of SPOKEN.slice(0, 4)) await say(page, sentence);
  await page.click('#btn-stop');
  await page.waitForSelector('#preview:not([hidden])');
  await page.click('#btn-process');
  await waitResult(page, 'Bản ghi xử lý tay');
  // ghi mà không nói gì: không tạo cuộc họp rỗng
  await page.click('.tab[data-tab="record"]');
  await page.fill('#meeting-title', 'Im lặng');
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('không có micro')); });
  await page.click('#btn-record');     // không mở được micro để ghi file nhưng nhận dạng vẫn chạy
  await waitRecording(page);
  await page.click('#btn-stop');
  await until(async () => /Không nhận dạng được lời nói nào/.test(await recState(page)), 'báo không nhận dạng được gì');
  assert(await page.isHidden('#preview') && !(await findMeeting('Im lặng')), 'không tạo cuộc họp rỗng');
});

step('ghi-am-loi: dịch vụ nhận dạng lỗi thì báo bằng câu dễ hiểu, bản ghi âm vẫn được giữ', async (ctx) => {
  const page = ctx.page = await open(null, DESKTOP);
  await withFakeMic(page);
  await page.goto(API + '/');
  await page.fill('#meeting-title', 'Nhận dạng bị lỗi');
  await page.click('#btn-record');
  await waitRecording(page);
  await say(page, SPOKEN[0]);
  // trình duyệt thu hồi quyền nhận dạng giữa chừng
  await page.evaluate(() => { window.__srError('not-allowed'); window.__srEnd(); });
  await until(() => page.evaluate(() => document.querySelector('#toast').classList.contains('error') && /quyền/.test(document.querySelector('#toast').textContent)), 'báo thiếu quyền');
  assert((await page.textContent('#toast')).includes('Bản ghi âm vẫn tiếp tục'), 'cho biết bản ghi âm vẫn chạy');
  eq(await recState(page), 'Đang ghi âm (đã ngừng chuyển thành văn bản)…', 'dòng trạng thái sau khi nhận dạng dừng');
  eq(await page.evaluate(() => window.__sr.starts), 1, 'không tự chạy lại sau lỗi quyền');
  await page.waitForTimeout(1100);
  await page.click('#btn-stop');
  // câu đã nhận dạng trước khi lỗi vẫn được dùng
  await waitResult(page, 'Nhận dạng bị lỗi');
  assert((await page.inputValue('#edit-transcript')).startsWith('Hôm nay chúng ta họp về'), 'văn bản trước khi lỗi được giữ');
  // mạng chập chờn: thử lại vài lần rồi mới bỏ cuộc
  await page.click('.tab[data-tab="record"]');
  await page.fill('#meeting-title', 'Mất mạng nhận dạng');
  await page.click('#btn-record');
  await waitRecording(page);
  for (let i = 1; i <= 2; i++) {
    const before = await page.evaluate(() => window.__sr.starts);
    await page.evaluate(() => { window.__srError('network'); window.__srEnd(); });
    await until(() => page.evaluate((b) => window.__sr.starts === b + 1 && !!window.__sr.active, before), `tự thử lại lần ${i} khi lỗi mạng`);
  }
  await page.evaluate(() => { window.__srError('network'); window.__srEnd(); });
  await until(() => page.evaluate(() => /không kết nối được/.test(document.querySelector('#toast').textContent)), 'báo dịch vụ nhận dạng không kết nối được');
  await page.click('#btn-stop');
  await page.waitForSelector('#preview:not([hidden])');
  eq(await recState(page), 'Đã dừng. Bản ghi chỉ có âm thanh, chưa có văn bản để tóm tắt.', 'không có văn bản thì không tự xử lý');
  await page.click('#btn-discard');
});

step('ghi-am-mp4: trình duyệt chỉ ghi được audio/mp4 (như iOS) vẫn tải lên và phát lại đúng kiểu', async (ctx) => {
  const page = ctx.page = await open(null, PHONE, { speech: 'none' });
  await page.addInitScript(() => {
    // iOS (WKWebView/Safari) không ghi được webm/ogg, chỉ có audio/mp4
    const orig = MediaRecorder.isTypeSupported.bind(MediaRecorder);
    window.__mp4Supported = orig('audio/mp4');
    MediaRecorder.isTypeSupported = (t) => !/webm|ogg/.test(t) && orig(t);
  });
  await page.goto(API + '/');
  if (!(await page.evaluate(() => window.__mp4Supported))) { ctx.skip = 'Chromium này không ghi được audio/mp4'; return; }
  await page.fill('#meeting-title', 'Bản ghi mp4');
  await page.tap('#btn-record');
  await waitRecording(page, 'bắt đầu ghi mp4');
  eq(await recState(page), 'Đang ghi âm…', 'không có nhận dạng thì chỉ ghi âm');
  await page.waitForTimeout(1500);
  await page.tap('#btn-stop');
  await page.waitForSelector('#preview:not([hidden])');
  const local = await page.evaluate(async () => { const b = await (await fetch(document.querySelector('#audio-preview').src)).blob(); return { size: b.size, type: b.type }; });
  assert(local.size > 500 && local.type.startsWith('audio/mp4'), `bản ghi là audio/mp4 có dữ liệu (${JSON.stringify(local)})`);
  // không Whisper, không nhận dạng trực tiếp: không tự gửi đi; người dùng vẫn bấm xử lý được và nhận lời giải thích
  eq(await recState(page), 'Đã dừng. Bản ghi chỉ có âm thanh, chưa có văn bản để tóm tắt.', 'không tự xử lý bản ghi không có văn bản');
  await page.tap('#btn-process');
  await until(() => page.evaluate(() => document.querySelector('#tab-result').classList.contains('active') && /faster-whisper/.test(document.querySelector('#result-status').textContent)), 'giải thích vì sao chưa có văn bản');
  const m = await findMeeting('Bản ghi mp4');
  eq([m.status, m.has_audio], ['error', true], 'trạng thái cuộc họp trên máy chủ');
  const audio = await fetch(`${API}/api/meetings/${m.id}/audio`);
  eq(audio.headers.get('content-type'), 'audio/mp4', 'kiểu nội dung phát lại');
  const bytes = Buffer.from(await audio.arrayBuffer());
  eq(bytes.length, local.size, 'kích thước file trên máy chủ');
  eq(bytes.subarray(4, 8).toString('latin1'), 'ftyp', 'file trên máy chủ là MP4 thật (hộp ftyp)');
  assert(m.duration_sec > 1 && m.duration_sec < 30, `thời lượng hợp lý (${m.duration_sec})`);
});

step('ghi-am-bam-lap: bấm đúp nút ghi không mở hai luồng micro', async (ctx) => {
  const page = ctx.page = await open(null, DESKTOP);
  await withFakeMic(page);
  await page.goto(API + '/');
  await page.dblclick('#btn-record');
  await page.waitForTimeout(900);
  eq(await page.evaluate(() => window.__streams.length), 1, 'số lần mở micro sau khi bấm đúp');
  // dù đang ghi hay đã dừng, không được còn luồng micro mồ côi
  if (await page.isEnabled('#btn-stop')) await page.click('#btn-stop');
  await page.waitForTimeout(300);
  eq(await liveTracks(page), 0, 'micro còn bật sau khi dừng');
  eq(await page.evaluate(() => !!window.__sr.active), false, 'bộ nhận dạng còn chạy sau khi dừng');
  // tạo cuộc họp mới giữa lúc ghi: hủy bản ghi, tắt micro và nhận dạng, không hiện bản xem trước, không tự gửi đi
  await page.click('#btn-record');
  await waitRecording(page, 'ghi lần hai');
  await say(page, SPOKEN[0]);
  const before = ((await api('GET', '/api/meetings')).data || []).length;
  await page.click('#btn-new-meeting');
  await page.waitForTimeout(500);
  eq(await liveTracks(page), 0, 'micro tắt khi tạo cuộc họp mới');
  eq(await page.evaluate(() => !!window.__sr.active), false, 'nhận dạng tắt khi tạo cuộc họp mới');
  assert(await page.isHidden('#preview') && await page.isHidden('#live-transcript'), 'bản ghi dở bị hủy');
  eq(((await api('GET', '/api/meetings')).data || []).length, before, 'bản ghi đã hủy không được gửi đi');
});

step('ghi-am-micro-kho: micro bị từ chối thì nói phải làm gì bằng tiếng Việt; không mở được bộ đo mức âm thì vẫn ghi; bộ ghi không chạy thì nhả micro', async (ctx) => {
  const page = ctx.page = await open(null, PHONE, { speech: 'none' });
  await withFakeMic(page);
  await page.addInitScript(() => {
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) => (window.__deny ? Promise.reject(new DOMException('Permission denied', window.__deny)) : orig(c));
  });
  await page.goto(API + '/');
  await page.waitForSelector('#btn-record');
  const toast = () => page.textContent('#toast');
  for (const [name, hint] of [['NotAllowedError', 'cấp quyền micro'], ['NotFoundError', 'Không tìm thấy micro'], ['NotReadableError', 'ứng dụng khác']]) {
    await page.evaluate((n) => { window.__deny = n; }, name);
    await page.click('#btn-record');
    await until(async () => (await toast()).includes(hint), `câu báo cho ${name}`);
    assert(!/denied/i.test(await toast()), `không lộ câu tiếng Anh: ${await toast()}`);
    assert(!RECORDING.test(await recState(page)), 'không hiện đang ghi');
  }
  // bộ ghi từ chối chạy: báo lỗi và nhả micro
  await page.evaluate(() => { window.__deny = ''; window.__start = MediaRecorder.prototype.start; MediaRecorder.prototype.start = () => { throw new Error('bo ghi hong'); }; });
  await page.click('#btn-record');
  await until(async () => (await toast()).includes('bo ghi hong'), 'báo bộ ghi không chạy');
  eq(await liveTracks(page), 0, 'micro đã nhả');
  // máy không mở được bộ đo mức âm: bản ghi vẫn phải chạy
  await page.evaluate(() => { MediaRecorder.prototype.start = window.__start; window.AudioContext = window.webkitAudioContext = function () { throw new Error('het bo am thanh'); }; });
  await page.click('#btn-record');
  await waitRecording(page, 'vẫn ghi khi không có bộ đo mức âm');
  await page.waitForTimeout(1200);
  await page.click('#btn-stop');
  await page.waitForSelector('#preview:not([hidden])');
  eq(await liveTracks(page), 0, 'dừng xong thì nhả micro');
  await page.click('#btn-discard');
});

step('ghi-am-ngat: micro bị ngắt giữa chừng thì dừng và giữ phần đã ghi; đóng trang khi còn bản ghi thì hỏi lại', async (ctx) => {
  const page = ctx.page = await open(null, DESKTOP);
  await withFakeMic(page);
  await page.goto(API + '/');
  // chưa có gì để mất: rời trang không bị hỏi
  let asked = 0;
  page.on('dialog', async (d) => { if (d.type() === 'beforeunload') { asked += 1; await d.dismiss(); } else await d.accept(); });
  await page.click('#btn-record');
  await waitRecording(page);
  await say(page, SPOKEN[0]);
  await page.waitForTimeout(1300);
  // hệ điều hành thu hồi micro (rút tai nghe, app khác chiếm, thu hồi quyền)
  await page.evaluate(() => window.__streams[0].getAudioTracks()[0].dispatchEvent(new Event('ended')));
  await page.waitForSelector('#preview:not([hidden])');
  assert(/Micro bị ngắt lúc 00:0\d/.test(await recState(page)), 'báo micro bị ngắt kèm thời điểm');
  assert(await page.isDisabled('#btn-stop') && await page.isDisabled('#btn-pause'), 'giao diện về trạng thái đã dừng');
  eq(await page.evaluate(() => !!window.__sr.active), false, 'nhận dạng dừng theo');
  const t = await page.textContent('#rec-timer');
  await page.waitForTimeout(700);
  eq(await page.textContent('#rec-timer'), t, 'đồng hồ không chạy tiếp');
  const size = await page.evaluate(async () => (await (await fetch(document.querySelector('#audio-preview').src)).blob()).size);
  assert(size > 500, `phần đã ghi được giữ (${size} byte)`);
  assert(/từ đã nhận dạng/.test(await page.textContent('#preview-info')), 'phần văn bản đã nhận dạng được giữ');
  // bị ngắt ngoài ý muốn thì không tự gửi đi: để người dùng quyết định
  await page.waitForTimeout(600);
  eq(await activeTab(page), 'record', 'không tự xử lý bản ghi bị ngắt');
  // còn bản ghi chưa gửi: đóng trang phải hỏi lại
  await page.close({ runBeforeUnload: true });
  await until(() => asked === 1, 'hộp thoại xác nhận rời trang');
  assert(!page.isClosed(), 'trang còn mở sau khi người dùng chọn ở lại');
  await page.click('#btn-discard');
  await page.close({ runBeforeUnload: true });
  await until(() => page.isClosed(), 'không còn gì để mất thì đóng trang ngay');
  eq(asked, 1, 'số lần bị hỏi');
});

step('phu-de: văn bản của bản ghi trước không dính vào file tải lên sau', async (ctx) => {
  const page = ctx.page = await open(null, DESKTOP, { auto: ['phụ đề của bản ghi trước'] });
  await withFakeMic(page);
  await page.goto(API + '/');
  await page.uncheck('#auto-process');
  await page.click('#btn-record');
  await until(() => page.evaluate(() => document.querySelector('#live-transcript').textContent.includes('Phụ đề của bản ghi trước.')), 'văn bản trực tiếp hiện');
  await page.click('#btn-stop');
  await page.waitForSelector('#preview:not([hidden])');
  await page.setInputFiles('#audio-file', { name: 'họp tuần 45.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('ID3-fake-mp3-data') });
  eq(await page.inputValue('#meeting-title'), 'họp tuần 45', 'tiêu đề lấy từ tên file');
  // file hỏng: trình duyệt không đọc được nên không chuyển thành văn bản được, nói rõ và vẫn giữ file để lưu/nghe
  await until(async () => /Không đọc được file âm thanh/.test(await recState(page)), 'báo không đọc được file');
  assert(await page.isHidden('#live-transcript'), 'ẩn văn bản của bản ghi trước khi chọn file khác');
  assert(await page.isHidden('#file-progress') && await page.isEnabled('#btn-record'), 'xong thì tắt tiến trình, bật lại nút ghi');
  assert(await page.isVisible('#preview'), 'vẫn giữ file để tải lên nghe lại');
  await page.click('#btn-process');
  await until(async () => { const m = await findMeeting('họp tuần 45'); return m && ['error', 'done'].includes(m.status); }, 'file tải lên được xử lý xong');
  const m = await findMeeting('họp tuần 45');
  const full = (await api('GET', `/api/meetings/${m.id}`)).data;
  eq(full.transcript || '', '', 'văn bản của file tải lên (không được là văn bản của bản ghi trước)');
  eq(full.status, 'error', 'không có Whisper và không có văn bản thì phải báo lỗi, không tóm tắt nội dung của bản ghi khác');
});

/* File WAV thật (16 kHz một kênh, tiếng ù nhỏ) để trình duyệt phát được. */
function wavBuffer(seconds) {
  const rate = 16000;
  const samples = Math.round(rate * seconds);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(36 + samples * 2, 4); buffer.write('WAVE', 8);
  buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36); buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(800 * Math.sin(2 * Math.PI * 220 * i / rate)), 44 + i * 2);
  return buffer;
}

step('nhap-file: nhập bản ghi âm có sẵn → trình duyệt nghe file, chuyển thành văn bản → tự tóm tắt; không mở micro', async (ctx) => {
  const page = ctx.page = await open(null, DESKTOP);
  await withFakeMic(page);
  await page.goto(API + '/');
  await page.fill('#meeting-participants', 'An, Bình');
  await until(() => page.evaluate(() => /Trình duyệt nghe file/.test(document.querySelector('#file-note').textContent)), 'giải thích cách chuyển file');
  await page.setInputFiles('#audio-file', { name: 'Recording 12.wav', mimeType: 'audio/wav', buffer: wavBuffer(2.5) });
  await until(() => page.evaluate(() => !!(window.__sr.active && window.__sr.track)), 'bộ nhận dạng nghe luồng âm thanh của file');
  eq(await page.evaluate(() => window.__sr.track), { kind: 'audio', readyState: 'live' }, 'nhận dạng từ track âm thanh, không phải micro');
  eq(await page.evaluate(() => window.__sr.lang), 'vi-VN', 'ngôn ngữ nhận dạng');
  assert(await page.isVisible('#file-progress') && await page.isVisible('#btn-file-cancel'), 'hiện tiến trình và nút hủy');
  assert(await page.isDisabled('#btn-record'), 'không cho ghi âm trong lúc đang chuyển file');
  assert(await page.evaluate(() => document.querySelector('#file-pick').classList.contains('disabled')), 'không cho nhập file thứ hai cùng lúc');
  for (const sentence of SPOKEN.slice(0, 5)) await say(page, sentence);
  assert((await page.textContent('#live-transcript')).startsWith('Hôm nay chúng ta họp về kế hoạch ra mắt sản phẩm mới.'), 'văn bản hiện dần');
  assert(/\d+ từ/.test(await page.textContent('#file-progress-text')), 'tiến trình đếm số từ');
  // file phát hết thì tự dừng, tự tóm tắt và vẽ sơ đồ tư duy
  await until(() => page.evaluate(() => document.querySelector('#tab-result').classList.contains('active')
    && document.querySelector('#result-title').value === 'Kế hoạch ra mắt sản phẩm mới' && document.querySelector('#result-status').hidden), 'tự tóm tắt sau khi chuyển xong', 20000);
  const m = await findMeeting('Kế hoạch ra mắt sản phẩm mới');
  const full = (await api('GET', `/api/meetings/${m.id}`)).data;
  eq(full.transcript_source, 'file', 'nguồn văn bản');
  assert(full.has_audio && full.duration_sec > 2 && full.duration_sec < 3, `lưu file để nghe lại, đúng thời lượng (${full.duration_sec})`);
  assert(full.transcript.includes('An sẽ phụ trách liên hệ khách hàng lớn trước thứ sáu.'), 'văn bản đủ các câu');
  eq(await page.textContent('#transcript-source'), '(nhận dạng từ file ghi âm)', 'ghi rõ văn bản lấy từ file');
  assert((await page.locator('#mindmap .mm-node').count()) >= 4, 'có sơ đồ tư duy');
  eq(await page.evaluate(() => window.__streams.length), 0, 'không mở micro');
  assert(await page.isEnabled('#btn-record'), 'xong thì bật lại nút ghi');
  // hủy giữa chừng: không tạo cuộc họp, giao diện trở lại như cũ
  await page.click('.tab[data-tab="record"]');
  const before = ((await api('GET', '/api/meetings')).data || []).length;
  await page.setInputFiles('#audio-file', { name: 'Họp hủy.wav', mimeType: 'audio/wav', buffer: wavBuffer(4) });
  await until(() => page.evaluate(() => !!(window.__sr.active && window.__sr.track)), 'đang nghe file thứ hai');
  await say(page, 'câu này sẽ bị hủy');
  await page.click('#btn-file-cancel');
  await until(async () => /Đã hủy/.test(await recState(page)), 'báo đã hủy');
  assert(await page.isHidden('#file-progress') && await page.isHidden('#live-transcript') && await page.isHidden('#preview'), 'dọn giao diện');
  assert(await page.isEnabled('#btn-record'), 'bật lại nút ghi');
  await new Promise((r) => setTimeout(r, 4500));   // quá thời lượng file: không có gì tự chạy tiếp
  eq(((await api('GET', '/api/meetings')).data || []).length, before, 'hủy thì không tạo cuộc họp');
});

step('nhap-file-ngat: dịch vụ nhận dạng tự tắt liên tiếp lúc đang nghe file thì file chỉ phát khi có bộ nhận dạng nghe, không mất câu', async (ctx) => {
  const page = ctx.page = await open(null, DESKTOP);
  await withFakeMic(page);
  await page.goto(API + '/');
  await until(() => page.evaluate(() => /Trình duyệt nghe file/.test(document.querySelector('#file-note').textContent)), 'sẵn sàng');
  // ghi lại mỗi lần file được cho phát: lúc đó có bộ nhận dạng nào đang nghe hay không
  await page.evaluate(() => {
    window.__plays = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { window.__plays.push(!!window.__sr.active); return play.call(this); };
  });
  await page.setInputFiles('#audio-file', { name: 'Họp mạng chập chờn.wav', mimeType: 'audio/wav', buffer: wavBuffer(5) });
  await until(() => page.evaluate(() => !!(window.__sr.active && window.__sr.track)), 'bắt đầu nghe file');
  await say(page, SPOKEN[0]);
  // dịch vụ tắt ngay sau khi bật, hai lần liền: ứng dụng tạm dừng file, chờ một lúc rồi bật bộ nhận dạng mới.
  // Hẹn giờ "phát phòng khi dịch vụ không báo đã bật" của bộ nhận dạng cũ không được cho file phát lúc chưa ai nghe.
  for (let i = 1; i <= 2; i++) {
    const starts = await page.evaluate(() => window.__sr.starts);
    await page.evaluate(() => window.__srEnd());
    await until(() => page.evaluate((n) => window.__sr.starts > n && !!window.__sr.active, starts), `bật lại lần ${i}`, 5000);
  }
  await page.waitForTimeout(900);   // quá hạn mọi hẹn giờ của các bộ nhận dạng đã tắt
  eq(await page.evaluate(() => window.__plays.filter((listening) => !listening).length), 0, 'số lần phát file khi không có bộ nhận dạng nào nghe');
  for (const sentence of SPOKEN.slice(1, 5)) await say(page, sentence);
  await until(() => page.evaluate(() => document.querySelector('#tab-result').classList.contains('active')
    && document.querySelector('#result-status').hidden), 'tự tóm tắt sau khi chuyển xong', 20000);
  const transcript = await page.inputValue('#edit-transcript');
  for (const sentence of SPOKEN.slice(0, 5)) assert(transcript.toLowerCase().includes(sentence.toLowerCase()), `đủ câu "${sentence}"`);
});

step('nen-xong-muon: bản ghi mới không bị xóa khi cuộc họp trước xử lý xong', async (ctx) => {
  const page = ctx.page = await open(null, DESKTOP);
  await withFakeMic(page);
  const held = await holdProcessing(page);
  await page.goto(API + '/');
  await page.uncheck('#auto-process');
  held.titles.add('Họp xử lý lâu');
  await analyzeText(page, 'Họp xử lý lâu');
  await until(() => page.evaluate(() => /Đang tóm tắt/.test(document.querySelector('#progress-text').textContent)), 'đang xử lý cuộc họp đầu');
  // trong lúc chờ, ghi âm cuộc họp tiếp theo và gõ ghi chú mới
  await page.fill('#meeting-title', 'Họp thứ hai');
  await page.click('#btn-record');
  await waitRecording(page, 'ghi bản thứ hai');
  await say(page, SPOKEN[2]);
  await page.waitForTimeout(1200);
  await page.click('#btn-stop');
  await page.waitForSelector('#preview:not([hidden])');
  await page.fill('#manual-transcript', 'ghi chú đang gõ dở cho cuộc họp thứ hai');
  held.titles.delete('Họp xử lý lâu');
  await until(() => page.isHidden('#progress'), 'cuộc họp đầu xử lý xong');
  await page.waitForTimeout(300);
  eq(await activeTab(page), 'record', 'không bị kéo khỏi tab ghi âm khi còn bản ghi chưa gửi');
  assert(/Họp xử lý lâu.*xử lý xong/.test(await page.textContent('#toast')), 'có thông báo cuộc họp trước đã xong');
  assert(await page.isVisible('#preview'), 'bản ghi thứ hai còn nguyên');
  assert((await page.textContent('#live-transcript')).includes('Khách hàng đã phản hồi tốt'), 'văn bản của bản ghi thứ hai còn nguyên');
  eq(await page.inputValue('#manual-transcript'), 'ghi chú đang gõ dở cho cuộc họp thứ hai', 'ghi chú đang gõ còn nguyên');
  assert(await page.isEnabled('#btn-process'), 'xử lý được bản ghi thứ hai');
  await page.click('#btn-process');
  await until(async () => { const m = await findMeeting('Họp thứ hai'); return m && m.has_audio && m.status === 'done'; }, 'bản ghi thứ hai được tải lên và xử lý');
});

step('polling: hai cuộc họp xử lý cùng lúc không làm kẹt thanh tiến trình', async (ctx) => {
  await seedMeeting('Họp cũ để phân tích lại');
  const page = ctx.page = await open(null, DESKTOP);
  const held = await holdProcessing(page);
  await page.goto(API + '/');
  held.titles.add('Họp đang chạy');
  await analyzeText(page, 'Họp đang chạy');
  await until(() => page.evaluate(() => /Đang tóm tắt/.test(document.querySelector('#progress-text').textContent)), 'đang xử lý');
  await page.click('#meeting-list li:has-text("Họp cũ để phân tích lại")');
  await waitResult(page, 'Họp cũ để phân tích lại');
  await page.fill('#edit-summary', '- đang sửa dở, đừng kéo tôi đi');
  await page.click('#btn-reanalyze');
  await until(() => page.evaluate(() => document.querySelector('#result-status').hidden && document.querySelector('#edit-summary').value.split('\n').length >= 3), 'phân tích lại cuộc họp cũ xong');
  await page.fill('#edit-summary', '- đang sửa dở, đừng kéo tôi đi');
  held.titles.delete('Họp đang chạy');
  await until(() => page.evaluate(() => /Họp đang chạy.*xử lý xong/.test(document.querySelector('#toast').textContent)), 'báo cuộc họp kia đã xong');
  eq(await page.inputValue('#result-title'), 'Họp cũ để phân tích lại', 'vẫn ở cuộc họp đang xem');
  eq(await page.inputValue('#edit-summary'), '- đang sửa dở, đừng kéo tôi đi', 'nội dung đang sửa còn nguyên');
  await page.click('.tab[data-tab="record"]');
  assert(await page.isHidden('#progress'), 'thanh tiến trình không kẹt');
  assert(await page.isEnabled('#btn-analyze-text') && await page.isEnabled('#btn-process'), 'các nút xử lý bật lại');
  eq(await page.inputValue('#manual-transcript'), '', 'ô transcript đã xử lý được dọn');
});

step('polling-som: gửi xong mở ngay cuộc họp khác, lúc máy chủ còn chưa trả lời, thì xong cũng không bị kéo đi', async (ctx) => {
  await seedMeeting('Họp đang xem');
  const page = ctx.page = await open(null, DESKTOP);
  // Làm chậm lời gọi "xử lý": người dùng kịp bấm sang cuộc họp khác trước khi ứng dụng bắt đầu hỏi trạng thái.
  // (Trên máy chậm khoảng trống này có thật; CI từng đỏ vì nó.)
  await page.route(/\/api\/meetings\/[0-9a-f]{12}\/process$/, async (route) => {
    await new Promise((r) => setTimeout(r, 700));
    return route.continue();
  });
  await page.goto(API + '/');
  await analyzeText(page, 'Họp gửi rồi đi');
  await until(() => page.evaluate(() => !document.querySelector('#progress').hidden), 'đang gửi');
  await page.click('#meeting-list li:has-text("Họp đang xem")');
  await waitResult(page, 'Họp đang xem');
  await page.fill('#edit-summary', '- đang sửa dở, đừng kéo tôi đi');
  await until(() => page.evaluate(() => /Họp gửi rồi đi.*xử lý xong/.test(document.querySelector('#toast').textContent)), 'báo cuộc họp vừa gửi đã xong', 12000);
  eq(await page.inputValue('#result-title'), 'Họp đang xem', 'vẫn ở cuộc họp đang xem');
  eq(await page.inputValue('#edit-summary'), '- đang sửa dở, đừng kéo tôi đi', 'nội dung đang sửa còn nguyên');
  await page.click('.tab[data-tab="record"]');
  assert(await page.isHidden('#progress'), 'thanh tiến trình không kẹt');
  eq(await page.inputValue('#manual-transcript'), '', 'ô văn bản đã gửi được dọn');
});

step('mang: mất mạng thoáng qua lúc polling không làm kẹt, mất hẳn thì báo lỗi', async (ctx) => {
  const page = ctx.page = await open(null, DESKTOP);
  const held = await holdProcessing(page);
  let dropNext = 0;
  await page.route(/\/api\/meetings\/[0-9a-f]{12}$/, (route) => {
    if (route.request().method() === 'GET' && dropNext > 0) { dropNext -= 1; return route.abort('internetdisconnected'); }
    return route.fallback();
  });
  await page.goto(API + '/');
  held.titles.add('Họp mạng chập chờn');
  await analyzeText(page, 'Họp mạng chập chờn');
  await until(() => page.evaluate(() => /Đang tóm tắt/.test(document.querySelector('#progress-text').textContent)), 'đang xử lý');
  dropNext = 2;
  await until(() => dropNext === 0, 'hai lần hỏi trạng thái bị rớt', 10000);
  held.titles.delete('Họp mạng chập chờn');
  await waitResult(page, 'Họp mạng chập chờn');
  assert(await page.isHidden('#progress'), 'thanh tiến trình tắt sau khi mạng có lại');
  // mất hẳn: tạo cuộc họp thất bại -> báo lỗi, không kẹt nút
  await page.route(/\/api\//, (route) => route.abort('internetdisconnected'));
  await analyzeText(page, 'Họp không có mạng');
  await until(() => page.evaluate(() => document.querySelector('#toast').classList.contains('error') && /Không kết nối được server/.test(document.querySelector('#toast').textContent)), 'báo lỗi kết nối');
  assert(await page.isHidden('#progress') && await page.isEnabled('#btn-analyze-text'), 'không kẹt trạng thái đang xử lý');
  eq(await page.inputValue('#manual-transcript'), VI, 'giữ nguyên nội dung người dùng đã dán');
}, { allow: /ERR_INTERNET_DISCONNECTED|Failed to load resource/ });

step('dieu-huong: bấm nhanh hai cuộc họp thì hiện cuộc họp bấm sau', async (ctx) => {
  const a = await seedMeeting('Họp A trả lời chậm');
  await seedMeeting('Họp B trả lời nhanh');
  const page = ctx.page = await open(null, DESKTOP);
  await page.route(new RegExp(`/api/meetings/${a}$`), async (route) => { await new Promise((r) => setTimeout(r, 700)); return route.fallback(); });
  await page.goto(API + '/');
  await page.waitForSelector('#meeting-list li:has-text("Họp A trả lời chậm")');
  await page.click('#meeting-list li:has-text("Họp A trả lời chậm")');
  await page.click('#meeting-list li:has-text("Họp B trả lời nhanh")');
  await page.waitForTimeout(1200);
  eq(await page.inputValue('#result-title'), 'Họp B trả lời nhanh', 'cuộc họp đang hiển thị');
  eq(await page.textContent('#meeting-list li.active .title'), 'Họp B trả lời nhanh', 'mục đang chọn trong danh sách');
  // tìm kiếm: có kết quả, không có kết quả (trạng thái rỗng nói rõ)
  await page.fill('#search-meetings', 'trả lời nhanh');
  await until(() => page.evaluate(() => document.querySelectorAll('#meeting-list li .title').length === 1), 'lọc còn một cuộc họp');
  await page.fill('#search-meetings', 'chuỗi-không-tồn-tại');
  await until(() => page.evaluate(() => /Không tìm thấy/.test(document.querySelector('#meeting-list').textContent)), 'trạng thái rỗng của tìm kiếm');
});

step('ban-phim: dùng được bằng bàn phím, nút có tên trợ năng', async (ctx) => {
  await seedMeeting('Họp bàn phím');
  const page = ctx.page = await open(API + '/', DESKTOP);
  await page.waitForSelector('#meeting-list li:has-text("Họp bàn phím")');
  await page.focus('#meeting-list li:has-text("Họp bàn phím")');
  await page.keyboard.press('Enter');
  await waitResult(page, 'Họp bàn phím');
  const unnamed = await page.evaluate(() => Array.from(document.querySelectorAll('button, input:not([type=hidden]), select, textarea'))
    .filter((n) => n.offsetParent !== null)
    .filter((n) => {
      const text = n.tagName === 'BUTTON' ? n.textContent.replace(/[^\p{L}\p{N}]/gu, '') : '';
      const label = n.getAttribute('aria-label') || n.getAttribute('aria-labelledby') || n.getAttribute('title') || (n.labels && n.labels.length ? 'x' : '');
      return !text && !label;
    }).map((n) => n.id || n.className || n.outerHTML.slice(0, 60)));
  eq(unnamed, [], 'phần tử tương tác thiếu tên trợ năng ở tab kết quả');
  await page.click('.tab[data-tab="record"]');
  eq(await page.getAttribute('#btn-record', 'aria-label'), 'Bắt đầu ghi âm', 'nhãn nút ghi âm');
  eq(await page.getAttribute('#toast', 'role'), 'status', 'thông báo có role để trình đọc màn hình đọc');
  // Enter trong ô hỏi trí nhớ gửi câu hỏi; phím tắt không ăn vào ô nhập
  await page.click('.tab[data-tab="learning"]');
  await page.fill('#ask-input', 'ngân sách chiến dịch');
  await page.press('#ask-input', 'Enter');
  await until(() => page.evaluate(() => !document.querySelector('#ask-answer').hidden && document.querySelectorAll('#ask-sources li').length > 0), 'Enter gửi câu hỏi');
  await page.fill('#glossary-term', 'Nguyễn Minh Quang');
  await page.press('#glossary-term', 'Enter');
  await until(() => page.evaluate(() => document.querySelector('#glossary-table').textContent.includes('Nguyễn Minh Quang')), 'Enter thêm thuật ngữ');
  await page.locator('#glossary-table tr:has-text("Nguyễn Minh Quang") button').click();
  await until(() => page.evaluate(() => !document.querySelector('#glossary-table').textContent.includes('Nguyễn Minh Quang')), 'xóa thuật ngữ');
});

step('chu-dai: chữ rất dài không dấu cách không đẩy nút ra khỏi thẻ, không tràn ngang', async (ctx) => {
  const long = 'Thuậtngữrấtdàikhôngcódấucách'.repeat(4).slice(0, 110);
  await api('POST', '/api/glossary', { term: `${long}-đúng`, variant: `${long}-sai` });
  const id = await seedMeeting('Tiêuđềrấtdàikhôngcódấucách'.repeat(7));
  await api('PUT', `/api/meetings/${id}/analysis`, { summary: ['Ýchínhkhôngcódấucách'.repeat(12)], keywords: ['từkhóadài'.repeat(6)],
    action_items: [{ task: 'Việc'.repeat(60), owner: 'Ngườiphụtrách'.repeat(5), due: 'hạn'.repeat(20) }] });
  await api('POST', `/api/meetings/${id}/rating`, { rating: 5, comment: 'gópýkhôngdấucách'.repeat(40) });
  for (const viewport of [DESKTOP, PHONE]) {
    const page = ctx.page = await open(API + '/', viewport);
    await page.click('.tab[data-tab="learning"]');
    const btn = page.locator(`#glossary-table tr:has-text("${long}-đúng") button`);
    await btn.waitFor();
    const reachable = await btn.evaluate((b) => {
      b.scrollIntoView({ block: 'center' });
      const r = b.getBoundingClientRect(), card = b.closest('.card').getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { insideCard: r.right <= card.right + 1 && r.left >= card.left - 1, hit: hit === b };
    });
    eq(reachable, { insideCard: true, hit: true }, `nút xóa thuật ngữ bấm được (${viewport.width}px)`);
    assert(await noOverflow(page), `tab học hỏi không tràn ngang (${viewport.width}px)`);
    await page.click('#meeting-list li >> nth=0');
    await page.waitForSelector('#result-body:not([hidden])');
    assert(await noOverflow(page), `tab kết quả không tràn ngang (${viewport.width}px)`);
    const cards = await page.evaluate(() => Array.from(document.querySelectorAll('#tab-result .card')).filter((c) => c.scrollWidth > c.clientWidth + 1).length);
    eq(cards, 0, `số thẻ bị nội dung đẩy tràn (${viewport.width}px)`);
    // phông của máy CI rộng hơn máy phát triển: giãn chữ thêm 1px để khẳng định không phụ thuộc phông của máy chạy test
    // (CI từng đỏ ở đây vì hai nút "Lưu ..." không xuống dòng)
    const wide = await page.evaluate(() => {
      const st = document.createElement('style');
      st.textContent = '* { letter-spacing: 1px !important; }';
      document.head.appendChild(st);
      const bad = Array.from(document.querySelectorAll('#tab-result .card')).filter((c) => c.scrollWidth > c.clientWidth + 1).length
        + (document.scrollingElement.scrollWidth > document.documentElement.clientWidth + 1 ? 1 : 0);
      st.remove();
      return bad;
    });
    eq(wide, 0, `chữ rộng hơn vẫn không đẩy thẻ hay trang tràn ngang (${viewport.width}px)`);
    if (viewport === DESKTOP) await page.context().close();
  }
  await api('DELETE', `/api/meetings/${id}`);
  for (const g of (await api('GET', '/api/glossary')).data) if (g.term.startsWith(long)) await api('DELETE', `/api/glossary/${g.id}`);
});

step('gioi-han: nhập dài quá giới hạn của máy chủ thì ô nhập tự chặn, không hiện lỗi JSON thô', async (ctx) => {
  const page = ctx.page = await open(API + '/', DESKTOP);
  // Giới hạn của API: tiêu đề 200, góp ý 1000, thuật ngữ 120, câu hỏi 1000 ký tự
  await analyzeText(page, 'Tiêu đề rất dài '.repeat(30));
  const toastText = () => page.evaluate(() => { const t = document.querySelector('#toast'); return t.hidden ? '' : t.textContent; });
  await until(async () => (await activeTab(page)) === 'result' || (await toastText()) !== '', 'có kết quả hoặc thông báo');
  const shown = await toastText();
  assert(!/string_too_long|"loc"/.test(shown), `không hiện lỗi kiểm tra dữ liệu dạng JSON thô: ${shown.slice(0, 120)}`);
  await until(() => page.evaluate(() => document.querySelector('#result-status').hidden && !document.querySelector('#result-body').hidden), 'hiện kết quả');
  const kept = (await page.inputValue('#result-title')).length;   // máy chủ bỏ dấu cách cuối nên có thể là 199
  assert(kept >= 199 && kept <= 200, `tiêu đề được cắt ở 200 ký tự (nhận ${kept})`);
  await page.fill('#result-title', 'Đổi tên dài '.repeat(40));
  await page.locator('#result-title').blur();
  await page.click('#stars button[data-v="5"]');
  await page.fill('#rating-comment', 'góp ý dài '.repeat(200));
  await page.click('#btn-rate');
  await until(() => page.evaluate(() => document.querySelector('#rating-msg').textContent.trim() !== ''), 'đánh giá kèm góp ý dài được ghi nhận');
  await page.click('.tab[data-tab="learning"]');
  await page.fill('#glossary-term', 'Thuật ngữ dài '.repeat(20));
  await page.fill('#glossary-variant', 'dạng sai dài '.repeat(20));
  await page.press('#glossary-term', 'Enter');
  await until(async () => (await api('GET', '/api/glossary')).data.some((g) => g.term.startsWith('Thuật ngữ dài') && g.term.length <= 120 && g.variant.length <= 120),
    'thuật ngữ dài được thêm sau khi ô nhập chặn ở 120 ký tự');
  await page.fill('#ask-input', 'ngân sách chiến dịch '.repeat(80));
  await page.press('#ask-input', 'Enter');
  await until(() => page.evaluate(() => !document.querySelector('#ask-answer').hidden), 'câu hỏi dài vẫn có trả lời');
  assert(!(await page.textContent('#ask-answer')).startsWith('Lỗi'), 'trả lời không phải thông báo lỗi');
  const renamed = await findMeeting('Đổi tên dài '.repeat(40).slice(0, 200).trim());
  assert(renamed, 'tiêu đề mới (cắt ở 200 ký tự) đã được lưu');
  await api('DELETE', `/api/meetings/${renamed.id}`);
  for (const g of (await api('GET', '/api/glossary')).data) if (g.term.startsWith('Thuật ngữ dài')) await api('DELETE', `/api/glossary/${g.id}`);
});

step('ngon-ngu: tiếng Anh và transcript không dấu câu vẫn ra kết quả', async (ctx) => {
  const page = ctx.page = await open(API + '/', DESKTOP);
  await page.selectOption('#meeting-language', 'en');
  await analyzeText(page, 'English sync', 'Today we reviewed the launch plan for the new product. The launch plan is scheduled for December. ' +
    'Anna will contact the key customers by Friday. We agreed to approve the marketing budget. The marketing team should prepare the campaign next week.');
  await waitResult(page, 'English sync');
  assert(/launch plan/i.test(await page.inputValue('#edit-keywords')), 'từ khóa tiếng Anh');
  assert((await page.inputValue('#edit-decisions')).includes('agreed'), 'quyết định tiếng Anh');
  eq(await page.locator('#actions-table tbody tr .a-owner').first().inputValue(), 'Anna', 'người phụ trách');
  await page.click('.tab[data-tab="record"]');
  await page.selectOption('#meeting-language', 'vi');
  const flat = VI.replace(/[.,]/g, '').toLowerCase().repeat(3);
  await analyzeText(page, 'Không dấu câu', flat);
  await waitResult(page, 'Không dấu câu');
  const summary = (await page.inputValue('#edit-summary')).split('\n');
  assert(summary.length >= 3 && summary.every((s) => s.length < 200), `tóm tắt được tách thành ý ngắn (${summary.length} ý)`);
  assert((await page.locator('#mindmap .mm-node').count()) >= 4, 'mind map có nút');
});

step('dien-thoai: bố cục 390px không tràn ngang, mind map đọc được', async (ctx) => {
  await seedMeeting('Họp trên điện thoại');
  const page = ctx.page = await open(API + '/', PHONE);
  assert(await noOverflow(page), 'tab ghi âm không tràn ngang');
  await page.tap('#meeting-list li:has-text("Họp trên điện thoại")');
  await waitResult(page, 'Họp trên điện thoại');
  assert(await noOverflow(page), 'tab kết quả không tràn ngang');
  const mm = await page.evaluate(() => {
    const t = document.querySelector('#mindmap svg > g').getAttribute('transform');
    const root = document.querySelector('#mindmap .mm-node.root').getBoundingClientRect(), c = document.querySelector('#mindmap').getBoundingClientRect();
    const nodes = Array.from(document.querySelectorAll('#mindmap .mm-node')).map((n) => n.getBoundingClientRect());
    return { scale: Number(/scale\(([\d.]+)\)/.exec(t)[1]), nodes: nodes.length,
      rootInside: root.left >= c.left && root.right <= c.right && root.top >= c.top && root.bottom <= c.bottom,
      rootOnTop: root.top - c.top < c.height / 3,   // không khẳng định từng pixel: phông trên CI rộng hơn máy phát triển
      widthFits: nodes.every((r) => r.left >= c.left - 1 && r.right <= c.right + 1) };
  });
  assert(mm.scale >= 0.55 && mm.rootInside, `mind map đủ lớn và nút gốc nằm trong khung (${JSON.stringify(mm)})`);
  // điện thoại cầm dọc: cả ba cấp vừa bề ngang (không phải kéo sang hai bên), đọc từ nút gốc ở trên cùng xuống
  assert(mm.nodes >= 8 && mm.widthFits && mm.rootOnTop, `sơ đồ vừa bề ngang màn hình, nút gốc ở trên cùng (${JSON.stringify(mm)})`);
  assert(await page.isHidden('#result-status'), 'không hiện thanh trạng thái rỗng');
  // iPhone phóng to cả trang khi bấm vào ô có chữ dưới 16px rồi không thu lại
  await page.evaluate(() => document.querySelector('#mindmap .mm-node:not(.root)').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  await page.waitForSelector('#mindmap .mm-editor');
  const tiny = await page.evaluate(() => Array.from(document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]), select, textarea'))
    .filter((n) => parseFloat(getComputedStyle(n).fontSize) < 16).map((n) => `${n.id || n.className}: ${getComputedStyle(n).fontSize}`));
  eq(tiny, [], 'ô nhập nào cũng từ 16px trở lên trên điện thoại');
  await page.keyboard.press('Escape');
  for (const size of [PHONE, { width: 320, height: 640 }]) {
    await page.setViewportSize(size);
    assert(await noOverflow(page), `màn hình ${size.width}px không tràn ngang`);
  }
  // bàn phím ảo mở, màn hình còn 340px: ô đang gõ không bị đầu trang che
  await page.setViewportSize({ width: 360, height: 340 });
  for (const box of ['#edit-summary', '.a-owner', '#rating-comment', '#edit-transcript']) {
    const hidden = await page.evaluate((sel) => {
      const node = document.querySelector(sel);
      node.blur(); window.scrollTo(0, 0); node.focus();
      const r = node.getBoundingClientRect(), y = Math.max(r.top, 0) + 12;
      const top = document.elementFromPoint(r.left + r.width / 2, y);
      return top === node ? '' : `${sel} bị ${top ? top.id || top.className || top.tagName : 'mép màn hình'} che ở ${Math.round(y)}px`;
    }, box);
    eq(hidden, '', 'ô đang gõ còn nhìn thấy khi bàn phím ảo mở');
  }
  await page.setViewportSize(PHONE);
  const small = await page.evaluate(() => Array.from(document.querySelectorAll('.tab, #btn-new-meeting, #btn-reanalyze, #btn-save-analysis, #btn-delete'))
    .filter((n) => n.offsetParent !== null).map((n) => ({ id: n.id || n.dataset.tab, h: Math.round(n.getBoundingClientRect().height) })).filter((x) => x.h < 32));
  eq(small, [], 'nút chính đủ cao để chạm');
  await page.tap('.tab[data-tab="learning"]');
  await until(() => page.evaluate(() => document.querySelectorAll('#stats .stat').length === 7), 'thống kê');
  assert(await noOverflow(page), 'tab học hỏi không tràn ngang');
  // xoay ngang
  await page.setViewportSize({ width: 844, height: 390 });
  await page.tap('.tab[data-tab="result"]');
  assert(await noOverflow(page), 'xoay ngang không tràn');
});

step('dau-trang: kết quả luôn hiện từ tiêu đề, dù trước đó trang đang cuộn xuống dưới', async (ctx) => {
  await seedMeeting('Cuộc họp thứ nhất'); await seedMeeting('Cuộc họp thứ hai');
  const seen = (page) => page.evaluate(() => {
    const r = document.querySelector('#result-title').getBoundingClientRect();
    const top = document.elementFromPoint(r.left + 20, r.top + r.height / 2);
    return { y: Math.round(r.top), cao: window.innerHeight, che: !top || top.id !== 'result-title', cuon: Math.round(window.scrollY) };
  });
  const atTop = async (page, why) => {
    const at = await seen(page);
    assert(!at.che && at.y > 0 && at.y < at.cao / 2, `${why} (${JSON.stringify(at)})`);
  };
  const phone = ctx.page = await open(API + '/', PHONE);
  await phone.evaluate(() => { for (let d = document.querySelector('#manual-transcript').closest('details'); d; d = d.parentElement.closest('details')) d.open = true; });
  await phone.fill('#meeting-title', 'Dán ở cuối trang');
  await phone.fill('#manual-transcript', VI);
  await phone.evaluate(() => document.querySelector('#btn-analyze-text').scrollIntoView({ block: 'center' }));
  assert(await phone.evaluate(() => window.scrollY > 200), 'nút phân tích nằm sâu dưới trang');
  await phone.tap('#btn-analyze-text');
  await waitResult(phone, 'Dán ở cuối trang');
  await atTop(phone, 'phân tích xong thì thấy tiêu đề');
  await phone.context().close();
  // máy tính: đang đọc cuối cuộc họp này mà bấm sang cuộc họp khác
  const page = ctx.page = await open(API + '/', DESKTOP);
  await page.click('#meeting-list li:has-text("Cuộc họp thứ nhất")');
  await waitResult(page, 'Cuộc họp thứ nhất');
  await page.evaluate(() => window.scrollTo(0, 400));
  assert((await seen(page)).y < 0, 'đã cuộn qua tiêu đề');
  await page.click('#meeting-list li:has-text("Cuộc họp thứ hai")');
  await waitResult(page, 'Cuộc họp thứ hai');
  await atTop(page, 'mở cuộc họp khác thì thấy tiêu đề của nó');
});

step('bang-viec: đọc được trọn việc, người phụ trách và hạn ở mọi cỡ màn hình; một việc luôn là một dòng', async (ctx) => {
  await seedMeeting('Bảng việc dễ đọc', ['hôm nay mình họp về kế hoạch tháng tới',
    'nhờ anh tuấn gọi lại cho từng khách hàng cũ ở khu vực phía nam xem có đặt tiếp không trước ngày mùng năm tháng một nhé',
    'chị lan gửi báo giá cho khách trong tuần này nhé'].join('\n'));
  const page = ctx.page = await open(API + '/', DESKTOP);
  await page.click('#meeting-list li:has-text("Bảng việc dễ đọc")');
  await waitResult(page, 'Bảng việc dễ đọc');
  const cut = () => page.evaluate(() => Array.from(document.querySelectorAll('.a-task, .a-owner, .a-due'))
    .filter((n) => n.clientWidth < 90 || n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1)
    .map((n) => `${n.className} ${n.clientWidth}x${n.clientHeight} (chữ ${n.scrollWidth}x${n.scrollHeight}): ${n.value}`));
  const long = page.locator('.a-task').first();
  assert((await long.inputValue()).length > 60 && (await page.locator('.a-due').first().inputValue()) === 'trước ngày mùng năm tháng một', 'việc dài và hạn dài để thử');
  for (const width of [1280, 1024, 820, 390, 320, 1280]) {   // xoay máy, kéo cửa sổ: ô tự đo lại
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(120);
    eq(await cut(), [], `chữ bị cắt ở màn hình ${width}px`);
    assert(await noOverflow(page), `màn hình ${width}px không tràn ngang`);
  }
  // mở cuộc họp lúc đang ở tab khác (ô đang ẩn, chưa đo được) rồi mới sang tab Kết quả
  await page.click('.tab[data-tab="learning"]');
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.click('.tab[data-tab="result"]');
  await until(async () => (await cut()).length === 0, 'ô đo lại khi tab Kết quả hiện ra');
  // gõ thêm thì ô cao thêm; Enter kết thúc việc gõ chứ không chẻ đôi việc; dán nhiều dòng thì nối lại
  const before = (await long.boundingBox()).height;
  await long.fill('Gọi lại cho khách '.repeat(20).trim());
  assert((await long.boundingBox()).height > before && !(await cut()).length, 'gõ dài thì ô cao thêm');
  await long.press('Enter');
  assert(!/\n/.test(await long.inputValue()) && await long.evaluate((n) => document.activeElement !== n), 'Enter không xuống dòng, bàn phím được thu lại');
  await long.fill('Gửi hợp đồng\n  và hóa đơn\r\ncho khách');
  eq(await long.inputValue(), 'Gửi hợp đồng và hóa đơn cho khách', 'dán nhiều dòng');
  await page.click('#btn-save-analysis');
  await until(() => page.evaluate(() => document.querySelector('#save-analysis-msg').textContent.includes('Đã lưu')), 'lưu bảng việc');
  const saved = (await api('GET', `/api/meetings/${(await findMeeting('Bảng việc dễ đọc')).id}`)).data.analysis.action_items;
  eq(saved.map((a) => a.task), ['Gửi hợp đồng và hóa đơn cho khách', 'Gửi báo giá cho khách'], 'việc đã lưu');
});

step('mindmap-anh-lon: sơ đồ rất lớn thì ảnh PNG vẫn trong mức iPhone tạo được, sơ đồ thường giữ nguyên độ nét', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', DESKTOP);
  const sizes = await page.evaluate(async () => {
    const host = document.createElement('div');
    host.style.cssText = 'width:900px;height:500px';
    document.body.appendChild(host);
    const map = new window.MindMap(host);
    const tree = (branches, leaves) => ({ title: 'Sơ đồ', children: Array.from({ length: branches }, (_, i) => ({ title: `Nhánh ${i}`,
      children: Array.from({ length: leaves }, (__, j) => ({ title: `Ý con số ${j} của nhánh ${i}, viết dài cho giống lời nói thật`, children: [] })) })) });
    const out = [];
    for (const t of [tree(3, 3), tree(30, 12)]) {
      map.setTree(t);
      const b = map._bounds();
      const view = new DataView(await (await map.exportPNG(2)).arrayBuffer());
      out.push({ plain: Math.ceil(b.w + 48) * Math.ceil(b.h + 48), w: view.getUint32(16), h: view.getUint32(20) });
    }
    host.remove();
    return out;
  });
  eq(sizes[0].w * sizes[0].h, sizes[0].plain * 4, 'sơ đồ thường xuất ở độ nét gấp đôi');
  assert(sizes[1].plain * 4 > 16777216, `sơ đồ thử đủ lớn (${sizes[1].plain} điểm)`);
  const area = sizes[1].w * sizes[1].h;
  assert(area <= 16777216 && area > 15000000, `ảnh lớn được thu vừa mức: ${sizes[1].w}x${sizes[1].h}`);
});

step('mindmap-doi-cao: thanh địa chỉ hay bàn phím ảo chỉ đổi chiều cao thì sơ đồ giữ mức phóng to và ô đang sửa', async (ctx) => {
  await seedMeeting('Họp phóng to trên điện thoại');
  const page = ctx.page = await open(API + '/', PHONE);
  await page.tap('#meeting-list li:has-text("Họp phóng to trên điện thoại")');
  await waitResult(page, 'Họp phóng to trên điện thoại');
  const transform = () => page.evaluate(() => document.querySelector('#mindmap svg > g').getAttribute('transform'));
  const fitted = await transform();
  // chữ trên màn hẹp nhỏ: người dùng phóng to để đọc
  await page.tap('#mm-zoom-in');
  await page.tap('#mm-zoom-in');
  const zoomed = await transform();
  assert(zoomed !== fitted, 'đã phóng to');
  // cuộn trang làm thanh địa chỉ của trình duyệt ẩn/hiện: chỉ chiều cao cửa sổ đổi
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(150);
  eq(await transform(), zoomed, 'thanh địa chỉ ẩn đi không làm mất mức phóng to');
  // sửa chữ một nút: bàn phím ảo mở ra (WebView của app co chiều cao lại), ô sửa phải còn nằm đúng chỗ nút
  const seen = await page.evaluate(() => {      // phóng to rồi thì chỉ một phần sơ đồ còn trong khung: chọn nút đang thấy được
    const c = document.querySelector('#mindmap').getBoundingClientRect();
    return Array.from(document.querySelectorAll('#mindmap .mm-node:not(.root)')).findIndex((n) => {
      const r = n.querySelector(':scope > rect').getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
      return x > c.left && x < c.right && r.top > c.top && y < c.bottom;
    });
  });
  assert(seen >= 0, 'phóng to rồi vẫn còn nút trong khung');
  await page.locator('#mindmap .mm-node:not(.root)').nth(seen).dblclick();
  await page.waitForSelector('.mm-editor');
  const box = () => page.evaluate(() => { const r = document.querySelector('.mm-editor').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; });
  const before = await box();
  await page.setViewportSize({ width: 390, height: 520 });
  await page.waitForTimeout(150);
  eq(await transform(), zoomed, 'bàn phím mở ra không làm sơ đồ nhảy');
  eq(await box(), before, 'ô sửa vẫn nằm trên nút đang sửa');
  await page.fill('.mm-editor', 'Nhánh sửa khi bàn phím mở');
  await page.press('.mm-editor', 'Enter');
  assert((await page.textContent('#mindmap')).includes('Nhánh sửa khi bàn phím mở'), 'lưu được chữ vừa sửa');
  // xoay ngang: bề ngang đổi thì vẽ lại cho vừa khung như cũ
  await page.setViewportSize({ width: 844, height: 390 });
  await until(async () => (await transform()) !== zoomed, 'xoay máy thì sơ đồ vẽ lại cho vừa bề ngang mới');
});

// ===================================================== bản độc lập (mobile/www)
/* Đếm số lần trang xin micro: ứng dụng di động nhận dạng trực tiếp thì không được mở micro lần thứ hai. */
async function countMic(page) {
  await page.addInitScript(() => {
    window.__gum = 0;
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) => { window.__gum += 1; return orig(c); };
  });
}
const offOrigin = (page) => page.requests.filter((u) => !u.startsWith(WWW) && !u.startsWith('data:') && !u.startsWith('blob:'));
const nativeCalls = (page, name) => page.evaluate((n) => window.__native.calls.filter((c) => c[0] === n).map((c) => c[1] || null), name);
const nativeSay = (page, text) => page.evaluate((t) => window.__nativeSay(t), text);

step('doc-lap-khoi-dong: bản đóng gói tự chạy trên máy, không cần máy chủ, không gọi mạng', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', PHONE, { speech: 'native' });
  await until(() => page.evaluate(() => document.querySelector('#badge-memory').textContent === 'Lưu trên máy này'), 'huy hiệu lưu trữ');
  eq(await page.textContent('#badge-whisper'), 'Giọng nói: nhận dạng trực tiếp', 'huy hiệu giọng nói');
  eq(await page.textContent('#badge-ollama'), 'Tóm tắt: không cần AI', 'huy hiệu tóm tắt');
  assert((await page.textContent('#meeting-list')).includes('Chưa có cuộc họp nào'), 'danh sách rỗng, không còn bắt nhập địa chỉ máy chủ');
  assert(await page.isVisible('#server-box') && !(await page.evaluate(() => document.querySelector('#server-box').open)), 'mục máy chủ AI có sẵn nhưng đóng, không chắn đường');
  assert((await page.textContent('#server-summary')).includes('đang chạy độc lập'), 'cho biết đang chạy độc lập');
  assert(await page.isHidden('#live-captions-row'), 'ẩn lựa chọn chỉ có nghĩa khi có máy chủ');
  // nhập bản ghi âm có sẵn: điện thoại tự chuyển thành văn bản bằng bộ nhận dạng của máy
  await until(() => page.evaluate(() => /ngay trên điện thoại/.test(document.querySelector('#file-note').textContent)), 'giải thích cách nhập file');
  assert(await page.isVisible('#file-pick'), 'có nút nhập bản ghi âm có sẵn');
  assert(/ngay khi bạn nói.*không lưu kèm file âm thanh/.test(await page.textContent('#stt-line')), 'dòng giải thích cách nhận dạng trên điện thoại');
  assert(await noOverflow(page), 'tab ghi âm không tràn ngang');
  await page.tap('.tab[data-tab="learning"]');
  await until(() => page.evaluate(() => document.querySelectorAll('#stats .stat').length === 6), 'thống kê của chế độ độc lập');
  assert((await page.textContent('#ai-setup')).includes('Đang chạy độc lập trên máy này'), 'tab học hỏi nói rõ chế độ');
  assert(await page.isHidden('#link-export-jsonl') && await page.isHidden('#btn-reindex'), 'ẩn nút chỉ dành cho máy chủ AI');
  assert(await noOverflow(page), 'tab học hỏi không tràn ngang');
  eq(offOrigin(page), [], 'request ra ngoài gói ứng dụng');
  eq(page.apiCalls, [], 'lời gọi API qua mạng');
});

step('doc-lap-ghi-do-dang: app bị tắt hẳn giữa lúc ghi thì mở lại vẫn còn phần văn bản đã nhận dạng', async (ctx) => {
  const first = ctx.page = await open(WWW + '/', PHONE, { speech: 'native' });
  await first.fill('#meeting-title', 'Họp bị ngắt');
  await first.tap('#btn-record');
  await until(async () => (await recState(first)) === 'Đang ghi và chuyển thành văn bản…', 'bắt đầu ghi');
  for (const sentence of SPOKEN.slice(0, 4)) await nativeSay(first, sentence);
  const spoken = (await first.textContent('#live-transcript')).trim();
  // thẻ thứ hai mở trong lúc thẻ kia đang ghi: không được lấy bản đang ghi
  const other = await first.context().newPage();
  await other.goto(WWW + '/');
  await other.waitForSelector('#btn-new-meeting');
  await other.waitForTimeout(2600);
  assert(!(await other.isVisible('#preview')), 'thẻ thứ hai không lấy nhầm bản của thẻ đang ghi');
  await other.close();
  // tắt hẳn: trang mất ngay, không kịp chạy gì thêm
  await first.close();
  const page = ctx.page = await first.context().newPage();
  page.errors = [];
  page.on('pageerror', (err) => page.errors.push(`pageerror: ${err.message}`));
  await page.goto(WWW + '/');
  await page.waitForSelector('#preview:not([hidden])', { timeout: 5000 });
  assert((await recState(page)).includes('Lần ghi trước bị ngắt giữa chừng'), 'báo rõ đây là bản ghi dở');
  eq(await page.inputValue('#meeting-title'), 'Họp bị ngắt', 'còn cả tiêu đề đã đặt');
  await page.tap('#btn-process');
  await waitResult(page, 'Họp bị ngắt');
  eq((await page.inputValue('#edit-transcript')).replace(/\s+/g, ' ').trim(), spoken.replace(/\s+/g, ' '), 'đủ phần đã nói');
  // đã thành cuộc họp rồi thì lần mở sau không hiện lại
  await page.reload();
  await page.waitForSelector('#btn-new-meeting');
  await page.waitForTimeout(600);
  assert(!(await page.isVisible('#preview')), 'không khôi phục lại bản đã xử lý');
});
step('doc-lap-ghi-am: điện thoại nói → văn bản → tóm tắt → sơ đồ tư duy bằng nhận dạng của máy, không mở micro lần hai', async (ctx) => {
  const page = ctx.page = await open(null, PHONE, { speech: 'native' });
  await countMic(page);
  await page.goto(WWW + '/');
  await page.waitForSelector('#btn-new-meeting');
  await page.fill('#meeting-participants', 'An, Bình');
  await page.tap('#btn-record');
  await until(async () => (await recState(page)) === 'Đang ghi và chuyển thành văn bản…', 'bắt đầu ghi');
  eq(await nativeCalls(page, 'start'), [{ language: 'vi-VN' }], 'gọi plugin nhận dạng với tiếng Việt');
  eq(await nativeCalls(page, 'keepAwake'), [{ on: true }], 'giữ màn hình sáng khi ghi');
  eq(await page.evaluate(() => window.__gum), 0, 'số lần trang tự mở micro (plugin đã giữ micro)');
  await page.evaluate(() => { window.__nativeEmit('level', { value: 0.8 }); window.__nativeEmit('partial', { text: 'hôm nay chúng ta' }); });
  eq(await page.textContent('#live-transcript .interim'), 'hôm nay chúng ta', 'phần đang nói dở');
  for (const sentence of SPOKEN.slice(0, 5)) await nativeSay(page, sentence);
  eq(await page.textContent('#live-transcript .interim'), '', 'câu đã chốt thì hết phần nói dở');
  await until(() => page.evaluate(() => !document.querySelector('#live-preview').hidden && document.querySelectorAll('#live-mindmap .mm-node').length >= 5), 'xem trước sơ đồ tư duy trong lúc nói');
  assert(await noOverflow(page), 'xem trước không làm tràn ngang');
  ctx.shot = await page.screenshot({ path: path.join(OUT, 'doc-lap-ghi-am-dang-noi.png'), fullPage: true });
  // chuyển sang app khác: báo đang tạm ngừng; quay lại thì ghi tiếp
  await page.evaluate(() => window.__nativeEmit('state', { listening: false, reason: 'background' }));
  assert(/không ở phía trước/.test(await recState(page)), 'báo tạm ngừng khi ứng dụng chạy nền');
  await page.evaluate(() => window.__nativeEmit('state', { listening: true }));
  eq(await recState(page), 'Đang ghi và chuyển thành văn bản…', 'ghi tiếp khi quay lại');
  // tạm dừng / tiếp tục điều khiển plugin
  await page.tap('#btn-pause');
  await until(async () => (await nativeCalls(page, 'stop')).length === 1, 'tạm dừng thì dừng plugin');
  await page.tap('#btn-pause');
  await until(async () => (await nativeCalls(page, 'start')).length === 2, 'tiếp tục thì bật lại plugin');
  await nativeSay(page, SPOKEN[5]);
  await page.waitForTimeout(1100);
  // đang nói dở thì bấm dừng: plugin trả nốt câu cuối trước khi xong
  await page.evaluate(() => { window.__native.pending = 'bộ phận marketing cần chuẩn bị chiến dịch quảng cáo cho sản phẩm mới'; });
  await page.tap('#btn-stop');
  await until(() => page.evaluate(() => document.querySelector('#tab-result').classList.contains('active')
    && document.querySelector('#result-status').hidden && !document.querySelector('#result-body').hidden), 'tự mở kết quả sau khi dừng', 10000);
  eq((await nativeCalls(page, 'keepAwake')).pop(), { on: false }, 'thôi giữ màn hình sáng khi dừng');
  eq(await page.inputValue('#result-title'), 'Kế hoạch ra mắt sản phẩm mới', 'tiêu đề tự đặt theo nội dung');
  const transcript = await page.inputValue('#edit-transcript');
  assert(transcript.startsWith('Hôm nay chúng ta họp về') && transcript.endsWith('cho sản phẩm mới.'), `văn bản đủ tới câu cuối: ${transcript.slice(-60)}`);
  eq(await page.textContent('#transcript-source'), '(nhận dạng trực tiếp khi nói)', 'nguồn văn bản');
  const meta = await page.textContent('#result-meta');
  assert(/⏱ 00:0\d/.test(meta) && meta.includes('thuật toán không cần AI') && meta.includes('An, Bình'), `meta: ${meta}`);
  assert((await page.inputValue('#edit-summary')).split('\n').length >= 3 && (await page.inputValue('#edit-decisions')).includes('500 triệu'), 'ý chính và quyết định');
  const owners = await page.evaluate(() => Array.from(document.querySelectorAll('#actions-table .a-owner')).map((i) => i.value));
  assert(owners.includes('An') && owners.includes('Bình') && owners.includes('Bộ phận marketing'), `người phụ trách: ${owners.join(', ')}`);
  assert((await page.locator('#mindmap .mm-node').count()) >= 6, 'sơ đồ tư duy có nút');
  assert(await page.isHidden('#result-audio'), 'điện thoại không lưu kèm file âm thanh');
  assert(await noOverflow(page), 'kết quả không tràn ngang');
  eq(await page.evaluate(() => window.__gum), 0, 'cả phiên không mở micro từ trang');
  // dữ liệu nằm trên máy: tải lại trang vẫn còn
  await page.reload();
  await page.waitForSelector('#meeting-list li .title');
  eq(await page.textContent('#meeting-list li .title'), 'Kế hoạch ra mắt sản phẩm mới', 'cuộc họp còn sau khi tải lại');
  await page.tap('#meeting-list li');
  await waitResult(page, 'Kế hoạch ra mắt sản phẩm mới');
  assert((await page.inputValue('#edit-transcript')) === transcript, 'văn bản còn nguyên sau khi tải lại');
  eq(offOrigin(page), [], 'request ra ngoài gói ứng dụng');
});

step('doc-lap-loi: thiếu quyền hoặc dịch vụ nhận dạng dừng giữa chừng thì báo rõ và giữ phần đã có', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', PHONE, { speech: 'native' });
  // người dùng từ chối quyền micro
  await page.evaluate(() => { window.__native.startError = { code: 'permission', message: 'denied' }; });
  await page.tap('#btn-record');
  await until(() => page.evaluate(() => document.querySelector('#toast').classList.contains('error') && /Chưa được cấp quyền micro/.test(document.querySelector('#toast').textContent)), 'báo thiếu quyền bằng câu dễ hiểu');
  assert(await page.isDisabled('#btn-stop') && (await recState(page)) === 'Sẵn sàng. Nhấn nút đỏ để bắt đầu.', 'không vào trạng thái đang ghi');
  eq(await page.evaluate(() => Object.values(window.__native.listeners).reduce((n, l) => n + l.length, 0)), 0, 'không để lại bộ nghe sự kiện mồ côi');
  // cấp quyền rồi ghi lại; giữa chừng mất mạng (lỗi không chết thì chỉ nhắc, lỗi chết thì dừng và giữ chữ)
  await page.evaluate(() => { window.__native.startError = null; });
  await page.fill('#meeting-title', 'Nhận dạng dừng giữa chừng');
  await page.tap('#btn-record');
  await until(async () => (await recState(page)) === 'Đang ghi và chuyển thành văn bản…', 'ghi sau khi cấp quyền');
  for (const sentence of SPOKEN.slice(0, 4)) await nativeSay(page, sentence);
  await page.waitForTimeout(60);   // chờ plugin giả báo xong "đang nghe" (báo muộn sẽ ghi đè dòng nhắc lỗi, như lúc nhận dạng chạy lại)
  await page.evaluate(() => window.__nativeEmit('error', { code: 'network', fatal: false }));
  assert(/không kết nối được/.test(await recState(page)) && await page.isEnabled('#btn-stop'), `lỗi tạm thời: nhắc trên dòng trạng thái, vẫn ghi (${await recState(page)})`);
  await page.waitForTimeout(1100);
  await page.evaluate(() => { window.__native.running = false; window.__nativeEmit('error', { code: 'network', fatal: true }); });
  await page.waitForSelector('#preview:not([hidden])');
  assert(/Nhận dạng giọng nói dừng lúc 00:0\d\. Phần văn bản đã có được giữ lại\./.test(await recState(page)), `dòng trạng thái: ${await recState(page)}`);
  assert(/từ đã nhận dạng/.test(await page.textContent('#preview-info')), 'phần văn bản đã nhận dạng còn đó');
  eq(await activeTab(page), 'record', 'dừng ngoài ý muốn thì không tự gửi đi');
  await page.tap('#btn-process');
  await waitResult(page, 'Nhận dạng dừng giữa chừng');
  assert((await page.inputValue('#edit-transcript')).includes('An sẽ phụ trách liên hệ khách hàng lớn trước thứ sáu.'), 'tóm tắt từ phần đã nhận dạng được');
});

step('doc-lap-ket-qua: sửa, đánh giá, học thuật ngữ, xuất file, tìm, xóa đều chạy trên máy (kể cả âm thanh trên máy tính)', async (ctx) => {
  const page = ctx.page = await open(null, DESKTOP);
  await withFakeMic(page);
  await page.goto(WWW + '/');
  await page.waitForSelector('#btn-new-meeting');
  await page.fill('#meeting-title', 'Họp lưu trên máy');
  await page.click('#btn-record');
  await waitRecording(page);
  for (const sentence of SPOKEN) await say(page, sentence);
  await page.waitForTimeout(1200);
  await page.click('#btn-stop');
  await waitResult(page, 'Họp lưu trên máy');
  // máy tính ghi kèm âm thanh và lưu ngay trong trình duyệt
  await until(() => page.evaluate(() => !document.querySelector('#result-audio').hidden && document.querySelector('#result-audio').src.startsWith('blob:')), 'âm thanh nghe lại được từ kho trên máy');
  const size = await page.evaluate(async () => (await (await fetch(document.querySelector('#result-audio').src)).blob()).size);
  assert(size > 1000, `âm thanh đã lưu có dữ liệu (${size} byte)`);
  // sửa kết quả
  await page.fill('#edit-summary', '- Ý thứ nhất đã sửa\n- Ý thứ hai đã sửa');
  await page.click('#btn-add-action');
  await page.locator('#actions-table tbody tr').last().locator('.a-task').fill('Việc mới thêm');
  await page.click('#btn-save-analysis');
  await until(() => page.evaluate(() => document.querySelector('#save-analysis-msg').textContent.includes('cách trình bày bạn thích')), 'thông báo đã lưu');
  eq(await page.inputValue('#edit-summary'), '- Ý thứ nhất đã sửa\n- Ý thứ hai đã sửa', 'ý chính sau khi lưu');
  assert((await page.textContent('#result-meta')).includes('(đã sửa)'), 'meta ghi đã sửa');
  await page.click('#stars button[data-v="4"]');
  await page.fill('#rating-comment', 'ghi rõ con số');
  await page.click('#btn-rate');
  await until(() => page.evaluate(() => document.querySelector('#rating-msg').textContent === 'Đã ghi nhận đánh giá.'), 'thông báo đánh giá');
  // sửa văn bản: học cặp "nhận sai → đúng"
  const old = await page.inputValue('#edit-transcript');
  await page.fill('#edit-transcript', old.replace('bản thử nghiệm', 'bản beta'));
  await page.click('#btn-save-transcript');
  await until(() => page.evaluate(() => document.querySelector('#save-transcript-msg').textContent.includes('"thử nghiệm"→"beta"')), 'thông báo học thuật ngữ');
  await page.click('#btn-save-transcript-reanalyze');
  await until(() => page.evaluate(() => document.querySelector('#result-status').hidden && /không cần AI$/.test(document.querySelector('#result-meta').textContent.trim())), 'phân tích lại xong (kết quả mới, hết nhãn đã sửa)');
  eq(await page.textContent('#transcript-source'), '(nhận dạng trực tiếp khi nói, đã sửa)', 'nguồn văn bản sau khi sửa');
  // đổi tiêu đề; để trống thì giữ tên cũ
  await page.fill('#result-title', 'Họp đã đổi tên');
  await page.press('#result-title', 'Tab');
  await until(() => page.evaluate(() => document.querySelector('#meeting-list li .title').textContent === 'Họp đã đổi tên'), 'tiêu đề mới hiện trong danh sách');
  await page.fill('#result-title', '   ');
  await page.press('#result-title', 'Tab');
  eq(await page.inputValue('#result-title'), 'Họp đã đổi tên', 'tiêu đề trống được trả về giá trị cũ');
  // xuất file: Markdown do chính ứng dụng dựng, SVG và PNG của sơ đồ
  let [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export-md')]);
  eq(dl.suggestedFilename(), 'Họp đã đổi tên.md', 'tên file Markdown');
  const markdown = fs.readFileSync(await dl.path(), 'utf8');
  assert(markdown.startsWith('# Họp đã đổi tên\n') && markdown.includes('## Ý chính') && markdown.includes('## Sơ đồ tư duy') && markdown.includes('## Văn bản\n\nHôm nay'), `Markdown: ${markdown.slice(0, 80)}`);
  [dl] = await Promise.all([page.waitForEvent('download'), page.click('#mm-export-svg')]);
  assert(fs.readFileSync(await dl.path(), 'utf8').startsWith('<svg'), 'xuất SVG');
  [dl] = await Promise.all([page.waitForEvent('download'), page.click('#mm-export-png')]);
  eq(fs.readFileSync(await dl.path()).subarray(1, 4).toString(), 'PNG', 'xuất PNG');
  // dữ liệu chứa HTML không được chạy
  await analyzeText(page, XSS, `${VI} ${XSS} cần chuẩn bị ${XSS}.`);
  await waitResult(page, XSS);
  await page.click('.tab[data-tab="learning"]');
  await page.fill('#glossary-term', XSS);
  await page.press('#glossary-term', 'Enter');
  await until(() => page.evaluate(() => document.querySelector('#glossary-table').textContent.includes('<img src=x')), 'thuật ngữ hiện dưới dạng chữ');
  await page.waitForTimeout(200);
  eq(await page.evaluate(() => [window.__xss || 0, document.querySelectorAll('img[src="x"]').length]), [0, 0], 'script chèn vào được chạy / thẻ img bị chèn');
  // tìm kiếm và xóa
  await page.fill('#search-meetings', 'đổi tên');
  await until(() => page.evaluate(() => document.querySelectorAll('#meeting-list li .title').length === 1), 'lọc còn một cuộc họp');
  await page.fill('#search-meetings', 'chuỗi-không-tồn-tại');
  await until(() => page.evaluate(() => /Không tìm thấy/.test(document.querySelector('#meeting-list').textContent)), 'trạng thái rỗng của tìm kiếm');
  await page.fill('#search-meetings', '');
  await page.click('#meeting-list li:has-text("Họp đã đổi tên")');
  await waitResult(page, 'Họp đã đổi tên');
  page.once('dialog', (d) => d.accept());
  await page.click('#btn-delete');
  await until(() => page.isVisible('#result-empty'), 'về trạng thái rỗng sau khi xóa');
  await page.reload();
  await page.waitForSelector('#meeting-list li');
  assert(!(await page.textContent('#meeting-list')).includes('Họp đã đổi tên'), 'cuộc họp đã xóa không sống lại sau khi tải lại');
  eq(offOrigin(page), [], 'request ra ngoài gói ứng dụng');
}, { allow: /Failed to load resource.*\/x\b|ERR_FILE_NOT_FOUND/ });

step('doc-lap-xuat-file: app cài từ APK/IPA xuất file qua bảng lưu của máy, đúng nội dung; đóng bảng thì thôi, lỗi thì báo rõ', async (ctx) => {
  const page = ctx.page = await open(null, PHONE, { speech: 'native', timezoneId: 'Asia/Ho_Chi_Minh' });
  await page.context().addInitScript(fakeNativeFiles);
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  await page.goto(WWW + '/');
  await page.waitForSelector('#btn-new-meeting');
  const title = 'Họp 1/2/2027: giá "mới"?';
  await analyzeText(page, title, VI);
  await waitResult(page, title);
  const last = async (count) => {
    await until(() => page.evaluate((n) => window.__files.saved.length === n, count), `plugin nhận file thứ ${count}`);
    const file = await page.evaluate(() => window.__files.saved[window.__files.saved.length - 1]);
    return Object.assign(file, { bytes: Buffer.from(file.data, 'base64') });
  };
  const toastIs = (pattern) => until(() => page.evaluate((p) => { const t = document.querySelector('#toast'); return !t.hidden && new RegExp(p).test(t.textContent); }, pattern), `thông báo ${pattern}`);
  await page.tap('#btn-export-md');
  const md = await last(1);
  eq([md.name, md.type], ['Họp 1-2-2027- giá mới.md', 'text/markdown'], 'tên và kiểu file Markdown');
  const text = md.bytes.toString('utf8');
  assert(text.startsWith(`# ${title}\n`) && text.includes('## Sơ đồ tư duy') && text.includes('## Văn bản'), `nội dung Markdown: ${text.slice(0, 80)}`);
  await toastIs('Đã lưu Họp 1-2-2027- giá mới\\.md');
  const when = /^- Thời gian: (\d\d:\d\d \d\d\/\d\d\/\d{4})$/m.exec(text);
  assert(when && (await page.textContent('#result-meta')).includes(when[1]), `biên bản ghi giờ trên máy như ở trang kết quả: ${(/- Thời gian.*/.exec(text) || [''])[0]}`);
  await page.tap('#mm-export-svg');
  const svg = await last(2);
  eq([svg.name, svg.type], ['Họp 1-2-2027- giá mới-mindmap.svg', 'image/svg+xml'], 'tên và kiểu file SVG');
  assert(svg.bytes.toString('utf8').startsWith('<svg'), 'nội dung SVG');
  await page.tap('#mm-export-png');
  const png = await last(3);
  eq([png.name, png.type, png.bytes.subarray(1, 4).toString()], ['Họp 1-2-2027- giá mới-mindmap.png', 'image/png', 'PNG'], 'ảnh PNG');
  // người dùng đóng bảng lưu: không báo lỗi, không báo đã lưu
  await page.evaluate(() => { document.querySelector('#toast').hidden = true; window.__files.next = 'cancel'; });
  await page.tap('#btn-export-md');
  await last(4);
  await page.waitForTimeout(150);
  assert(await page.isHidden('#toast'), 'đóng bảng lưu thì im lặng');
  await page.evaluate(() => { window.__files.next = 'error'; });
  await page.tap('#mm-export-svg');
  await toastIs('Không ghi được file vào chỗ đã chọn');
  // bấm lặp khi bảng lưu còn mở: chỉ một yêu cầu, xong thì xuất tiếp được
  await page.evaluate(() => { window.__files.next = 'hold'; });
  await page.tap('#mm-export-png');
  await last(6);
  await page.tap('#mm-export-png');
  await page.waitForTimeout(150);
  eq(await page.evaluate(() => window.__files.saved.length), 6, 'bấm lặp không mở bảng lưu thứ hai');
  await page.evaluate(() => window.__files.release());
  await toastIs('Đã lưu .*png');
  // tiêu đề rất dài, nhiều dấu: tên file không quá mức 255 byte của máy, không cắt giữa một chữ
  await page.fill('#result-title', 'Họp tổng kết điều chỉnh '.repeat(8).trim());
  await page.press('#result-title', 'Tab');
  await until(() => page.evaluate(() => document.querySelector('#meeting-list li .title').textContent.startsWith('Họp tổng kết')), 'đổi tiêu đề');
  await page.tap('#mm-export-svg');
  const long = await last(7);
  assert(Buffer.byteLength(long.name) <= 200 && /^Họp tổng kết điều chỉnh .*-mindmap\.svg$/.test(long.name) && !long.name.includes('\ufffd'), `tên file dài: ${long.name}`);
  eq(downloads, 0, 'không dùng liên kết tải về (khung ứng dụng bỏ qua)');
});

step('doc-lap-hoc: thuật ngữ tự sửa, cỡ tóm tắt theo thói quen người dùng, tìm lại trong bản ghi cũ', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', DESKTOP);
  const count = async () => (await page.inputValue('#edit-summary')).split('\n').filter(Boolean).length;
  await analyzeText(page, 'Họp một');
  await waitResult(page, 'Họp một');
  eq(await count(), 4, 'số ý chính mặc định cho văn bản này');
  // hai lần sửa còn 3 ý: lần sau tự tóm tắt đúng cỡ đó
  for (const title of ['Họp một', 'Họp hai']) {
    if (title !== 'Họp một') { await analyzeText(page, title); await waitResult(page, title); }
    await page.fill('#edit-summary', '- ý một\n- ý hai\n- ý ba');
    await page.click('#btn-save-analysis');
    await until(() => page.evaluate(() => document.querySelector('#save-analysis-msg').textContent.includes('Đã lưu')), 'lưu chỉnh sửa');
  }
  // thuật ngữ: thêm dạng hay bị nhận sai, văn bản sau tự được sửa
  await page.click('.tab[data-tab="learning"]');
  await until(() => page.evaluate(() => /Bạn thường giữ khoảng 3 ý chính/.test(document.querySelector('#ai-setup').textContent)), 'hiện thói quen đã học');
  await page.fill('#glossary-term', 'Zalo');
  await page.fill('#glossary-variant', 'gia lô');
  await page.press('#glossary-variant', 'Enter');
  await until(() => page.evaluate(() => document.querySelector('#glossary-table').textContent.includes('Zalo')), 'thuật ngữ đã thêm');
  await analyzeText(page, 'Họp ba', `${VI} Mọi người gửi tài liệu qua gia lô nhé. Nhóm Gia Lô của công ty đã có đủ người.`);
  await waitResult(page, 'Họp ba');
  eq(await count(), 3, 'số ý chính theo thói quen đã học');
  const fixed = await page.inputValue('#edit-transcript');
  assert(fixed.includes('gửi tài liệu qua Zalo nhé') && fixed.includes('Nhóm Zalo của công ty') && !/gia lô/i.test(fixed), `văn bản đã tự sửa thuật ngữ: ${fixed.slice(-90)}`);
  // tìm lại trong các bản ghi
  await page.click('.tab[data-tab="learning"]');
  await until(() => page.evaluate(() => document.querySelector('#events').textContent.includes('Tự động sửa 2 chỗ')), 'nhật ký ghi việc tự sửa');
  await page.fill('#ask-input', 'ngân sách chiến dịch');
  await page.press('#ask-input', 'Enter');
  await until(() => page.evaluate(() => document.querySelectorAll('#ask-sources li').length >= 2), 'có đoạn liên quan');
  eq(await page.textContent('#ask-answer'), 'Các đoạn liên quan nhất trong những bản ghi đã lưu:', 'câu dẫn kết quả');
  await page.locator('#ask-sources .src-title').first().click();
  await until(() => page.evaluate(() => document.querySelector('#tab-result').classList.contains('active') && /^Họp /.test(document.querySelector('#result-title').value)), 'bấm vào nguồn mở đúng cuộc họp');
  await page.click('.tab[data-tab="learning"]');
  await page.fill('#ask-input', 'xyzkhôngcó');
  await page.press('#ask-input', 'Enter');
  await until(() => page.evaluate(() => document.querySelector('#ask-answer').textContent === 'Chưa có bản ghi nào liên quan.'), 'không có kết quả thì nói rõ');
  eq(offOrigin(page), [], 'request ra ngoài gói ứng dụng');
});

step('doc-lap-luu-tam: trình duyệt chặn bộ nhớ thì vẫn chạy được và báo dữ liệu chỉ lưu tạm', async (ctx) => {
  for (const mode of ['missing', 'denied']) {
    const page = ctx.page = await open(null, PHONE);
    await page.addInitScript((kind) => {
      if (kind === 'missing') { Object.defineProperty(window, 'indexedDB', { value: undefined }); return; }
      // chế độ riêng tư của vài trình duyệt: có indexedDB nhưng mở là lỗi
      window.indexedDB.open = () => { const request = {}; setTimeout(() => request.onerror && request.onerror(), 0); return request; };
    }, mode);
    await page.goto(WWW + '/');
    await until(() => page.evaluate(() => document.querySelector('#badge-memory').textContent === 'Lưu tạm (trình duyệt chặn bộ nhớ)'), `huy hiệu lưu tạm (${mode})`);
    await analyzeText(page, `Lưu tạm ${mode}`);
    await waitResult(page, `Lưu tạm ${mode}`);
    assert((await page.locator('#mindmap .mm-node').count()) >= 6, `vẫn tóm tắt và vẽ sơ đồ được (${mode})`);
    if (mode === 'missing') { eq(page.errors, [], 'lỗi console khi không có IndexedDB'); await page.context().close(); }
  }
});

step('doc-lap-nhap-file: điện thoại nhập bản ghi âm có sẵn → bộ nhận dạng của máy chuyển thành văn bản → tóm tắt, lưu cả file', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', PHONE, { speech: 'native' });
  await until(() => page.evaluate(() => /ngay trên điện thoại/.test(document.querySelector('#file-note').textContent)), 'giải thích cách chuyển file');
  const bytes = nodeCrypto.randomBytes(1300000);
  const sha = nodeCrypto.createHash('sha256').update(bytes).digest('hex');
  await page.setInputFiles('#audio-file', { name: 'Họp giao ban tuần 46.m4a', mimeType: 'audio/mp4', buffer: bytes });
  await until(async () => (await nativeCalls(page, 'fileTranscribe')).length === 1, 'gọi plugin nhận dạng file');
  eq(await nativeCalls(page, 'fileBegin'), [{ name: 'Họp giao ban tuần 46.m4a', size: 1300000 }], 'mở file tạm');
  eq((await nativeCalls(page, 'fileChunk')).length, 3, 'chuyển file thành 3 khúc 512 KB');
  const id = await page.evaluate(() => window.__native.job.id);
  eq(await page.evaluate((i) => window.__nativeFileBytes(i), id), { length: 1300000, sha }, 'plugin nhận đủ và đúng từng byte');
  eq(await nativeCalls(page, 'fileTranscribe'), [{ id, language: 'vi-VN' }], 'nhận dạng tiếng Việt');
  eq((await nativeCalls(page, 'keepAwake')).pop(), { on: true }, 'giữ màn hình sáng trong lúc chuyển');
  eq(await nativeCalls(page, 'start'), [], 'không bật nhận dạng micro');
  await page.evaluate((i) => window.__nativeEmit('fileProgress', { id: i, value: 0.4 }), id);
  await until(async () => /40%/.test(await page.textContent('#file-progress-text')), 'tiến trình 40%');
  await page.evaluate((i) => window.__nativeEmit('filePartial', { id: i, text: 'hôm nay chúng ta' }), id);
  eq(await page.textContent('#live-transcript .interim'), 'hôm nay chúng ta', 'đoạn đang dở');
  await page.evaluate((i) => window.__nativeEmit('fileSegment', { id: 'khác', text: 'không thuộc file này' }), id);
  for (const sentence of SPOKEN.slice(0, 6)) await page.evaluate(([i, t]) => window.__nativeEmit('fileSegment', { id: i, text: t }), [id, sentence]);
  const live = await page.textContent('#live-transcript');
  assert(live.startsWith('Hôm nay chúng ta họp về kế hoạch ra mắt sản phẩm mới.') && !live.includes('không thuộc file này'), `văn bản hiện dần: ${live.slice(0, 80)}`);
  await until(() => page.evaluate(() => !document.querySelector('#live-preview').hidden), 'xem trước tóm tắt trong lúc chuyển');
  await page.evaluate(() => window.__nativeFileDone(''));
  await waitResult(page, 'Họp giao ban tuần 46');
  const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#actions-table tbody tr')).map((tr) => tr.querySelector('.a-owner').value));
  assert(rows.includes('An'), `việc cần làm có người phụ trách: ${JSON.stringify(rows)}`);
  eq(await page.textContent('#transcript-source'), '(nhận dạng từ file ghi âm)', 'ghi rõ văn bản lấy từ file');
  await until(() => page.evaluate(() => !document.querySelector('#result-audio').hidden && document.querySelector('#result-audio').src.startsWith('blob:')), 'nghe lại được file đã nhập');
  eq((await nativeCalls(page, 'keepAwake')).pop(), { on: false }, 'thôi giữ màn hình sáng');
  eq(await nativeCalls(page, 'fileCancel'), [{ id }], 'dọn file tạm của plugin');
  assert(/754|12:34/.test(await page.textContent('#result-meta')), 'thời lượng của file');
  eq(offOrigin(page), [], 'không gọi mạng');
});

/* Ba chuyện nói liền nhau, không một câu dẫn: chỉ có quãng nghỉ dài hơn báo hiệu sang ý mới. */
const TALK = {
  'Máy pha cà phê': ['máy pha cà phê phải vệ sinh mỗi tối', 'máy pha cà phê cũ hay bị rò nước ở vòi hơi',
    'vòi hơi của máy pha cà phê cần thay gioăng sáu tháng một lần', 'nước cứng làm máy pha cà phê đóng cặn rất nhanh'],
  'Nhân viên thu ngân': ['nhân viên thu ngân hay nhầm tiền thừa cho khách', 'mỗi ca làm việc có hai nhân viên thu ngân',
    'khách phàn nàn khi nhân viên thu ngân tính nhầm hóa đơn', 'hóa đơn in ra phải được nhân viên thu ngân kiểm tra lại'],
  'Thẻ tích điểm': ['thẻ tích điểm giúp khách quen quay lại thường xuyên', 'khách quen mua mười ly thì thẻ tích điểm tặng một ly',
    'thẻ tích điểm làm bằng giấy cứng cho rẻ', 'khách quen quên mang thẻ tích điểm thì đọc số điện thoại'],
};
/* Sơ đồ đang hiện trên màn hình: các nhánh từ trên xuống, ý con cùng màu viền với nhánh của nó. */
const drawnMap = (page) => page.evaluate(() => {
  const nodes = Array.from(document.querySelectorAll('#mindmap .mm-node:not(.root)')).map((n) => {
    const rect = n.querySelector(':scope > rect');
    return { y: rect.getBoundingClientRect().top, color: rect.getAttribute('stroke'), leaf: rect.getAttribute('fill') === '#ffffff', text: n.querySelector(':scope > text').textContent };
  }).sort((a, b) => a.y - b.y);
  return { root: document.querySelector('#mindmap .mm-node.root > text').textContent,
    branches: nodes.filter((n) => !n.leaf).map((b) => ({ name: b.text, leaves: nodes.filter((n) => n.leaf && n.color === b.color).map((n) => n.text) })) };
});
const paragraphs = (text) => text.trim().split(/\n\n+/).map((p) => p.trim());
async function checkTalkMap(page) {
  const kept = paragraphs(await page.inputValue('#edit-transcript'));
  eq(kept.map((p) => (p.match(/\./g) || []).length), [4, 4, 4], `văn bản lưu lại chia ba đoạn, mỗi đoạn bốn câu: ${JSON.stringify(kept)}`);
  const map = await drawnMap(page);
  const topics = map.branches.filter((b) => b.name !== 'Việc cần làm');
  eq(topics.map((b) => b.name), Object.keys(TALK), `mỗi chuyện một nhánh, đúng thứ tự nói: ${JSON.stringify(map)}`);
  for (const branch of topics) {
    const said = TALK[branch.name].join(' ');
    const strange = branch.leaves.filter((leaf) => !said.includes(leaf.toLowerCase().replace(/…$/, '').split(':')[0].trim()));
    assert(branch.leaves.length >= 2 && !strange.length, `nhánh "${branch.name}" chỉ có ý của chuyện đó: ${JSON.stringify(branch.leaves)}`);
  }
  assert(await noOverflow(page), 'trang kết quả không tràn ngang');
  return map;
}
step('doc-lap-mach-y-noi: đang nói mà nghỉ lâu hơn bình thường → xuống đoạn → mỗi ý một nhánh, đúng thứ tự nói; không đặt tên thì tên bài gồm tên các ý', async (ctx) => {
  const page = ctx.page = await open(null, PHONE, { speech: 'native' });
  // đồng hồ chạy nhanh để khỏi chờ thật: __pass(giây)
  await page.addInitScript(() => { const now = Date.now; let ahead = 0; Date.now = () => now() + ahead; window.__pass = (seconds) => { ahead += seconds * 1000; }; });
  await page.goto(WWW + '/');
  await page.waitForSelector('#btn-new-meeting');
  await page.tap('#btn-record');
  await until(async () => (await recState(page)) === 'Đang ghi và chuyển thành văn bản…', 'bắt đầu ghi');
  for (const lines of Object.values(TALK)) {
    for (const text of lines) {
      // chữ hiện dần 0,3 giây một từ, ngừng 0,8 giây thì máy chốt câu; câu sau bắt đầu sau 0,4 giây nữa
      await page.evaluate((said) => {
        const words = said.split(' ');
        for (let i = 1; i <= words.length; i++) { window.__pass(0.3); window.__nativeEmit('partial', { text: words.slice(0, i).join(' ') }); }
        window.__pass(0.8);
        window.__nativeSay(said);
        window.__pass(0.4);
      }, text);
    }
    await page.evaluate(() => window.__pass(3));
  }
  const live = paragraphs(await page.textContent('#live-transcript'));
  eq(live.map((p) => p.split(' ').slice(0, 3).join(' ')), ['Máy pha cà', 'Nhân viên thu', 'Thẻ tích điểm'], `đang nói đã xuống đoạn ở chỗ nghỉ lâu: ${JSON.stringify(live)}`);
  await page.waitForTimeout(1100);
  await page.tap('#btn-stop');
  await until(() => page.evaluate(() => document.querySelector('#tab-result').classList.contains('active')
    && document.querySelector('#result-status').hidden && !document.querySelector('#result-body').hidden), 'tự mở kết quả sau khi dừng', 10000);
  const map = await checkTalkMap(page);
  eq(map.root, 'Máy pha cà phê, nhân viên thu ngân, thẻ tích điểm', 'không ai nêu chủ đề chung thì tên bài gồm tên các ý');
  eq(await page.inputValue('#result-title'), map.root, 'tiêu đề cuộc họp giống gốc sơ đồ');
});

step('doc-lap-mach-y-file: quãng nghỉ dài trong bản ghi âm có sẵn → xuống đoạn trong văn bản → mỗi ý một nhánh, đúng thứ tự nói', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', PHONE, { speech: 'native' });
  await until(() => page.evaluate(() => /ngay trên điện thoại/.test(document.querySelector('#file-note').textContent)), 'sẵn sàng');
  await page.setInputFiles('#audio-file', { name: 'Chuyện ở quán.m4a', mimeType: 'audio/mp4', buffer: nodeCrypto.randomBytes(5000) });
  await until(async () => (await nativeCalls(page, 'fileTranscribe')).length === 1, 'gọi plugin nhận dạng file');
  const id = await page.evaluate(() => window.__native.job.id);
  // như plugin iOS/Android gửi: từng đoạn kèm vị trí và thời điểm của mỗi từ; nghỉ 1,2 giây giữa hai câu, 4 giây khi sang chuyện khác
  let at = 1;
  for (const lines of Object.values(TALK)) {
    for (const text of lines) {
      const words = [];
      let from = 0;
      for (const word of text.split(' ')) { words.push({ at: from, start: Math.round(at * 100) / 100 }); from += word.length + 1; at += 0.3; }
      at += 1.2;
      await page.evaluate((segment) => window.__nativeEmit('fileSegment', segment), { id, text, words, until: at });
    }
    at += 2.8;
  }
  await until(async () => /làm bằng giấy cứng/.test(await page.textContent('#live-transcript')), 'văn bản hiện dần');
  const live = paragraphs(await page.textContent('#live-transcript'));
  eq(live.map((p) => p.split(' ').slice(0, 3).join(' ')), ['Máy pha cà', 'Nhân viên thu', 'Thẻ tích điểm'], `xuống đoạn đúng chỗ nghỉ dài: ${JSON.stringify(live)}`);
  assert(await noOverflow(page), 'màn hình đang chuyển không tràn ngang');
  await page.screenshot({ path: path.join(OUT, 'mach-y-dang-chuyen.png'), fullPage: true });
  await page.evaluate(() => window.__nativeFileDone(''));
  await waitResult(page, 'Chuyện ở quán');
  eq((await checkTalkMap(page)).root, 'Chuyện ở quán', 'gốc sơ đồ là tên file');
});

step('doc-lap-nhap-file-loi: máy không hỗ trợ, plugin báo lỗi, lỗi giữa chừng, hủy: báo rõ và không mất phần đã có', async (ctx) => {
  // Android 12 trở xuống: không có cách chuyển file thành văn bản trên máy
  const old = ctx.page = await open(null, PHONE, { speech: 'native' });
  await old.addInitScript(() => { window.__native.fileSupport = { available: false, reason: 'android-version' }; });
  await old.goto(WWW + '/');
  await until(() => old.evaluate(() => /Android 13/.test(document.querySelector('#file-note').textContent)), 'nói rõ cần Android 13');
  assert(await old.isHidden('#file-pick'), 'ẩn nút nhập file');
  await old.close();

  const page = ctx.page = await open(WWW + '/', PHONE, { speech: 'native' });
  await until(() => page.evaluate(() => /ngay trên điện thoại/.test(document.querySelector('#file-note').textContent)), 'sẵn sàng');
  // dịch vụ của máy không đọc âm thanh từ file
  await page.evaluate(() => { window.__native.fileError = { code: 'unsupported', message: 'không đọc file' }; });
  await page.setInputFiles('#audio-file', { name: 'a.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(1000, 1) });
  await until(async () => /chưa chuyển được file ghi âm/.test(await page.textContent('#toast')), 'báo máy không hỗ trợ');
  assert(await page.isHidden('#preview') && await page.isHidden('#live-transcript'), 'không giữ gì khi không có văn bản');
  assert(await page.isEnabled('#btn-record'), 'bật lại nút ghi');
  eq(await nativeCalls(page, 'fileCancel'), [{ id: 'f1' }], 'dọn file tạm khi lỗi');
  // lỗi giữa chừng: giữ phần đã chuyển được
  await page.evaluate(() => { window.__native.fileError = null; });
  await page.setInputFiles('#audio-file', { name: 'b.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(2000, 2) });
  await until(async () => (await nativeCalls(page, 'fileTranscribe')).length === 2, 'lần hai');
  for (const sentence of SPOKEN.slice(0, 4)) await page.evaluate((t) => window.__nativeEmit('fileSegment', { id: 'f2', text: t }), sentence);
  await page.evaluate(() => window.__nativeFileFail('network', 'mất mạng'));
  await until(async () => /Mới chuyển được một phần/.test(await recState(page)), 'giữ phần đã có');
  assert(await page.isVisible('#preview') && /4 câu|từ đã nhận dạng/.test(await page.textContent('#preview-info')), 'phần đã có chờ tóm tắt');
  assert(/không kết nối được/.test(await page.textContent('#toast')), 'nói rõ lỗi mạng');
  // hủy
  await page.setInputFiles('#audio-file', { name: 'c.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(3000, 3) });
  await until(async () => (await nativeCalls(page, 'fileTranscribe')).length === 3, 'lần ba');
  await page.click('#btn-file-cancel');
  await until(async () => /Đã hủy/.test(await recState(page)), 'báo đã hủy');
  assert((await nativeCalls(page, 'fileCancel')).some((c) => c.id === 'f3'), 'báo plugin hủy');
  assert(await page.isHidden('#file-progress') && await page.isEnabled('#btn-record'), 'giao diện trở lại');
  eq((await nativeCalls(page, 'keepAwake')).pop(), { on: false }, 'thôi giữ màn hình sáng');
});

step('so-do-chiu-loi: link dài, nhánh rất sâu, xóa nhánh, đang sửa mà bấm nút khác hoặc xoay máy, xuất ảnh', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', PHONE);
  await page.evaluate(() => {
    const box = document.createElement('div');
    box.id = 'so-do-thu';
    box.className = document.querySelector('#mindmap').className;
    box.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:360px;background:#fff;z-index:9999';
    document.body.appendChild(box);
    window.__map = new MindMap(box, { onChange: (tree) => { window.__saved = tree; } });
    // Safari không báo blur khi ô đang gõ bị gỡ khỏi trang; chặn lại để Chromium cư xử giống vậy
    window.addEventListener('blur', (e) => { if (e.target && e.target.className === 'mm-editor' && window.__safari) e.stopImmediatePropagation(); }, true);
  });
  const draw = (tree) => page.evaluate((t) => { window.__map.setTree(t); }, tree);
  const leaf = (title, children = []) => ({ title, children });
  const edges = () => page.evaluate(() => Array.from(document.querySelectorAll('#so-do-thu .mm-node')).map((n) => n.getBoundingClientRect()).map((r) => [Math.round(r.left), Math.round(r.right)]));

  // link dán vào là một "từ" dài vài trăm ký tự: phải xuống dòng, không kéo sơ đồ tràn khỏi màn hình
  await draw(leaf('Họp', [leaf('Tài liệu', [leaf('https://docs.example.com/' + 'thu-muc-'.repeat(24) + 'cuoi')])]));
  const wide = await edges();
  assert(wide.every(([left, right]) => left >= 0 && right <= PHONE.width), `mọi nút nằm trong bề ngang màn hình: ${JSON.stringify(wide)}`);

  // bấm "＋ nhánh" liên tục thì mỗi lần sâu thêm một cấp: sơ đồ vẫn phải vẽ được
  let deep = leaf('cấp 16');
  for (let i = 15; i > 0; i--) deep = leaf(`cấp ${i}`, [deep]);
  await draw(leaf('Gốc', [deep]));
  const places = await page.evaluate(() => [document.querySelector('#so-do-thu svg > g').getAttribute('transform')]
    .concat(Array.from(document.querySelectorAll('#so-do-thu .mm-node rect')).map((r) => r.getAttribute('x') + ',' + r.getAttribute('y') + ',' + r.getAttribute('transform'))).filter((t) => /NaN|undefined/.test(t)));
  eq(places, [], 'vị trí các nút là số thật dù sâu 16 cấp');

  // xóa nhánh đầu: các nhánh còn lại giữ nguyên màu, ý con cùng màu với nhánh của nó
  await draw(leaf('Họp', ['một', 'hai', 'ba'].map((t) => leaf(`nhánh ${t}`, [leaf(`ý ${t}`)]))));
  const colors = () => page.evaluate(() => Object.fromEntries(window.__map.nodes.filter((n) => n.depth).map((n) => [n.title, n.color])));
  const before = await colors();
  await page.evaluate(() => { window.__map.select(window.__map.tree.children[0]); window.__map.deleteSelected(); });
  const after = await colors();
  eq(after['ý hai'], after['nhánh hai'], 'ý con cùng màu với nhánh');
  eq(after, { 'nhánh hai': before['nhánh hai'], 'ý hai': before['ý hai'], 'nhánh ba': before['nhánh ba'], 'ý ba': before['ý ba'] }, 'xóa một nhánh không đổi màu nhánh khác');
  await page.evaluate(() => { window.__map.select(window.__map.tree); window.__map.addChild('nhánh mới'); });
  await page.keyboard.press('Escape');
  const added = await colors();
  assert(![added['nhánh hai'], added['nhánh ba']].includes(added['nhánh mới']), 'nhánh mới không trùng màu nhánh đang có');

  // đang gõ dở trong một nút mà bấm "＋ nhánh": chữ đang gõ phải được giữ, ô sửa của nhánh mới mở ra
  await page.evaluate(() => { window.__safari = true; window.__map.select(window.__map.tree.children[0]); window.__map.edit(window.__map.tree.children[0]); });
  await page.fill('#so-do-thu .mm-editor', 'chữ đang gõ dở');
  await page.evaluate(() => { window.__map.addChild(); });
  eq(await page.locator('#so-do-thu .mm-editor').count(), 1, 'chỉ một ô sửa');
  const titles = () => page.evaluate(() => JSON.stringify(window.__saved));
  assert((await titles()).includes('chữ đang gõ dở'), `giữ chữ đang gõ: ${await titles()}`);

  // đang gõ mà xoay máy: ô sửa nằm đúng trên nút của nó, chữ còn nguyên
  await page.fill('#so-do-thu .mm-editor', 'ý thêm lúc xoay máy');
  const placed = () => page.evaluate(() => {
    const frame = document.querySelector('#so-do-thu').getBoundingClientRect(), box = document.querySelector('#so-do-thu .mm-editor').getBoundingClientRect();
    const node = document.querySelector('#so-do-thu .mm-node.selected rect').getBoundingClientRect();
    return { 'đè lên nút': box.left <= node.right && node.left <= box.right && Math.abs(box.top - node.top) < 8,
      'nằm trong khung': box.left >= frame.left && box.right <= frame.right + 1 && box.top >= frame.top && box.bottom <= frame.bottom + 1 };
  });
  const good = { 'đè lên nút': true, 'nằm trong khung': true };
  eq(await placed(), good, 'ô sửa trên màn hình dọc');
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(200);
  eq(await placed(), good, 'ô sửa đi theo nút khi xoay máy');
  await page.evaluate(() => { window.__map.zoom(1.2); });
  eq(await placed(), good, 'ô sửa đi theo nút khi phóng to');
  await page.press('#so-do-thu .mm-editor', 'Enter');
  assert((await titles()).includes('ý thêm lúc xoay máy'), 'chữ gõ trước khi xoay máy được lưu');
  // đang gõ mà bấm "－ nút": nút bị xóa, không còn ô sửa mồ côi
  await page.evaluate(() => { window.__map.edit(window.__map.selected); window.__map.deleteSelected(); });
  eq(await page.locator('#so-do-thu .mm-editor').count(), 0, 'xóa nút đang sửa thì ô sửa đóng theo');

  // xuất ảnh: không lẫn viền đen của nút đang chọn; ký tự điều khiển dán từ PDF không làm hỏng file; ảnh không vượt giới hạn của iPhone
  const out = await page.evaluate(async () => {
    window.__map.setTree({ title: 'Họp', children: Array.from({ length: 30 }, (_, i) => ({ title: `nhánh ${i}`, children: Array.from({ length: 12 }, (_, k) => ({ title: `ý ${i}.${k} nói về một việc khá dài\u000b dán từ PDF\u0001`, children: [] })) })) });
    window.__map.select(window.__map.tree.children[1]);
    const source = window.__map.exportSVG();
    const broken = !!new DOMParser().parseFromString(source, 'image/svg+xml').querySelector('parsererror');
    const blob = broken ? null : await window.__map.exportPNG(4);
    const image = blob && await createImageBitmap(blob);
    return { broken, dark: source.includes('stroke="#111827"'), area: image ? image.width * image.height : 0 };
  });
  eq(out.broken, false, 'SVG đọc được');
  eq(out.dark, false, 'nút đang chọn không để lại viền đen trong ảnh');
  assert(out.area > 1e6 && out.area <= 16777216, `ảnh PNG có ${out.area} điểm ảnh, iPhone chỉ cho tới 16.777.216`);
});

step('doc-lap-nhap-file-som: vừa mở app đã chọn file, plugin chưa kịp trả lời: chờ rồi chuyển thành văn bản, không báo nhầm máy chưa hỗ trợ', async (ctx) => {
  const page = ctx.page = await open(null, PHONE, { speech: 'native' });
  await page.addInitScript(() => { window.__native.fileSupportDelay = 1500; });
  await page.goto(WWW + '/');
  await page.setInputFiles('#audio-file', { name: 'chon-som.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(3000, 5) });
  await until(async () => (await nativeCalls(page, 'fileTranscribe')).length === 1, 'bắt đầu nhận dạng file');
  assert(!/chưa|không/.test(await page.textContent('#toast')), 'không báo lỗi: ' + await page.textContent('#toast'));
  await page.close();
  // máy thật sự không hỗ trợ: vẫn phải nói rõ, không im lặng
  const old = ctx.page = await open(null, PHONE, { speech: 'native' });
  await old.addInitScript(() => { window.__native.fileSupportDelay = 1500; window.__native.fileSupport = { available: false, reason: 'android-version' }; });
  await old.goto(WWW + '/');
  await old.setInputFiles('#audio-file', { name: 'chon-som.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(3000, 5) });
  await until(async () => /Android 13/.test(await old.textContent('#toast')), 'nói rõ cần Android 13');
  eq((await nativeCalls(old, 'fileTranscribe')).length, 0, 'không gọi nhận dạng');
});

step('loi-du-lieu: máy chủ từ chối dữ liệu thì báo bằng lời, không đưa nguyên JSON ra màn hình', async (ctx) => {
  const page = ctx.page = await open(API + '/', PHONE);
  await page.evaluate(() => { const box = document.querySelector('#meeting-title'); box.removeAttribute('maxlength'); box.value = 'x'.repeat(300); });
  await page.fill('#manual-transcript', 'Chúng ta thống nhất chọn phương án giao hàng nhanh.');
  await page.click('#btn-analyze-text');
  await until(async () => (await page.textContent('#toast')).startsWith('Dữ liệu chưa hợp lệ: title: '), 'câu báo đọc được');
  assert(!/[{}\[\]]/.test(await page.textContent('#toast')), `không lộ JSON: ${await page.textContent('#toast')}`);
}, { allow: /422/ });

step('doc-lap-day-bo-nho: máy hết chỗ trống thì báo bằng tiếng Việt, chữ vẫn còn trên màn hình, có chỗ lại thì lưu được', async (ctx) => {
  const page = ctx.page = await open(WWW, PHONE);
  const cdp = await page.context().newCDPSession(page);
  // hạn mức thật của trình duyệt, không phải lỗi giả
  const quota = (size) => cdp.send('Storage.overrideQuotaForOrigin', Object.assign({ origin: new URL(WWW).origin }, size ? { quotaSize: size } : {}));
  const toast = () => page.textContent('#toast');
  const text = 'Chúng ta thống nhất chọn phương án giao hàng nhanh. Anh Bình phụ trách viết tài liệu hướng dẫn trước thứ sáu.';
  await page.click('.tab[data-tab="record"]');
  await page.fill('#meeting-title', 'Máy hết chỗ');
  await page.fill('#manual-transcript', text);
  await quota(1);
  await page.click('#btn-analyze-text');
  await until(async () => /hết chỗ trống/.test(await toast()), 'báo máy hết chỗ bằng tiếng Việt');
  eq(await page.inputValue('#manual-transcript'), text, 'văn bản chưa lưu vẫn còn để bấm lại');
  await quota(0);
  await page.click('#btn-analyze-text');
  await waitResult(page, 'Máy hết chỗ');
});

step('doc-lap-mat-ket-noi-kho: iPhone cắt kết nối kho dữ liệu khi app nằm nền, quay lại vẫn lưu và mở được', async (ctx) => {
  const page = ctx.page = await open(null, PHONE, { speech: 'native' });
  await page.addInitScript(() => {
    window.__links = [];
    const real = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      if (window.__refuse > 0) { window.__refuse -= 1; throw new DOMException('Connection to Indexed Database server lost. Refresh the page to try again', 'UnknownError'); }
      const request = real.apply(this, args);
      request.addEventListener('success', () => window.__links.push(request.result));
      return request;
    };
  });
  await page.goto(WWW + '/');
  await analyzeText(page, 'Họp trước khi khóa máy');
  await waitResult(page, 'Họp trước khi khóa máy');
  const cut = () => page.evaluate(() => { for (const link of window.__links.splice(0)) link.close(); });
  await cut();
  await page.fill('#edit-summary', '- Sửa sau khi mở khóa máy');
  await page.tap('#btn-save-analysis');
  await until(async () => (await page.textContent('#save-analysis-msg')).trim() !== '', 'có trả lời sau khi bấm lưu');
  assert(/^Đã lưu/.test(await page.textContent('#save-analysis-msg')), `lưu được sau khi mất kết nối: ${await page.textContent('#save-analysis-msg')} ${await page.textContent('#toast')}`);
  // vừa mất kết nối vừa chưa mở lại được ngay: báo lỗi, không lặng lẽ chuyển sang kho tạm rồi mất hết khi tải lại trang
  await cut();
  await page.evaluate(() => { window.__refuse = 2; });
  eq(await page.evaluate(() => window.M2MLocal.request('GET', '/api/meetings').then((list) => list.length, () => 'báo lỗi')), 'báo lỗi', 'không trả về kho trống');
  eq(await page.evaluate(() => window.M2MLocal.storageKind()), 'indexeddb', 'vẫn dùng kho thật');
  await page.evaluate(() => { window.__refuse = 0; });
  await page.tap('.tab[data-tab="record"]');
  await page.fill('#meeting-title', '');
  await analyzeText(page, 'Họp sau khi mở khóa');
  await waitResult(page, 'Họp sau khi mở khóa');
  await page.reload();
  await page.waitForSelector('#meeting-list li:has-text("Họp sau khi mở khóa")');
  await page.tap('#meeting-list li:has-text("Họp trước khi khóa máy")');
  await waitResult(page, 'Họp trước khi khóa máy');
  eq(await page.inputValue('#edit-summary'), '- Sửa sau khi mở khóa máy', 'bản sửa còn đó');
});

step('doc-lap-sua-chua-luu: lưu tóm tắt không làm mất bản ghi đang sửa; xóa xong không đóng nhầm cuộc họp vừa mở', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', PHONE, { speech: 'native' });
  page.on('dialog', (d) => d.accept());
  await analyzeText(page, 'Họp một');
  await waitResult(page, 'Họp một');
  await page.tap('.tab[data-tab="record"]');
  await page.fill('#meeting-title', '');
  await analyzeText(page, 'Họp hai');
  await waitResult(page, 'Họp hai');
  const typed = 'Bản ghi tôi đang sửa dở.\nDòng hai chưa lưu.';
  await page.fill('#edit-transcript', typed);
  await page.fill('#edit-summary', '- Tóm tắt tôi tự viết');
  await page.tap('#btn-save-analysis');
  await until(async () => /^Đã lưu/.test(await page.textContent('#save-analysis-msg')), 'đã lưu tóm tắt');
  eq(await page.inputValue('#edit-transcript'), typed, 'giữ bản ghi đang sửa');
  await page.tap('#btn-save-transcript');
  await until(async () => /^Đã lưu/.test(await page.textContent('#save-transcript-msg')), 'đã lưu bản ghi');
  await page.reload();
  await page.tap('#meeting-list li:has-text("Họp hai")');
  await waitResult(page, 'Họp hai');
  eq(await page.inputValue('#edit-transcript'), typed, 'mở lại còn đúng từng dòng');
  // máy chậm: bấm xóa rồi mở cuộc họp khác trước khi xóa xong
  await page.evaluate(() => {
    const request = window.M2MLocal.request;
    window.M2MLocal.request = async (method, ...rest) => { if (method === 'DELETE') await new Promise((done) => setTimeout(done, 1200)); return request.call(window.M2MLocal, method, ...rest); };
  });
  await page.tap('#btn-delete');
  await page.tap('#meeting-list li:has-text("Họp một")');
  await waitResult(page, 'Họp một');
  await until(async () => !/Họp hai/.test(await page.textContent('#meeting-list')), 'đã xóa');
  assert(await page.isVisible('#result-body'), 'vẫn đang xem cuộc họp một');
  eq(await page.inputValue('#result-title'), 'Họp một', 'đúng cuộc họp đang xem');
  await page.tap('#btn-save-analysis');
  await until(async () => /^Đã lưu/.test(await page.textContent('#save-analysis-msg')), 'cuộc họp một vẫn lưu được');
});

step('doc-lap-nhap-file-roi-di: đang chuyển file mà mở cuộc họp khác, đóng trang hay bấm cuộc họp mới: không kéo đi, hỏi lại, không ra cuộc họp thiếu đầu', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', PHONE, { speech: 'native' });
  let asked = 0;
  page.on('dialog', async (d) => { if (d.type() === 'beforeunload') { asked += 1; await d.dismiss(); } else await d.accept(); });
  await until(() => page.evaluate(() => /ngay trên điện thoại/.test(document.querySelector('#file-note').textContent)), 'sẵn sàng');
  await analyzeText(page, 'Họp đang xem');
  await waitResult(page, 'Họp đang xem');
  // Chuyển một file dài (trên máy thật mất nhiều phút): trong lúc đó người dùng mở cuộc họp cũ ra xem và sửa
  await page.tap('.tab[data-tab="record"]');
  await page.fill('#meeting-title', '');
  await page.setInputFiles('#audio-file', { name: 'Họp chuyển file dài.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(4000, 7) });
  await until(async () => (await nativeCalls(page, 'fileTranscribe')).length === 1, 'bắt đầu nhận dạng file');
  for (const sentence of SPOKEN.slice(0, 3)) await page.evaluate((t) => window.__nativeEmit('fileSegment', { id: 'f1', text: t }), sentence);
  await page.tap('#meeting-list li:has-text("Họp đang xem")');
  await waitResult(page, 'Họp đang xem');
  await page.fill('#edit-summary', '- đang sửa dở, đừng kéo tôi đi');
  // đóng hay tải lại trang lúc này là mất hết phần đã nhận dạng: phải hỏi lại
  await page.close({ runBeforeUnload: true });
  await until(() => asked === 1, 'hỏi lại trước khi rời trang khi đang chuyển file');
  assert(!page.isClosed(), 'trang còn mở sau khi người dùng chọn ở lại');
  for (const sentence of SPOKEN.slice(3, 6)) await page.evaluate((t) => window.__nativeEmit('fileSegment', { id: 'f1', text: t }), sentence);
  await page.evaluate(() => window.__nativeFileDone(''));
  await until(() => page.evaluate(() => /Họp chuyển file dài.*xử lý xong/.test(document.querySelector('#toast').textContent)), 'báo cuộc họp từ file đã xong');
  await page.waitForTimeout(300);
  eq(await page.inputValue('#result-title'), 'Họp đang xem', 'vẫn ở cuộc họp đang xem');
  eq(await page.inputValue('#edit-summary'), '- đang sửa dở, đừng kéo tôi đi', 'nội dung đang sửa còn nguyên');
  await page.tap('#meeting-list li:has-text("Họp chuyển file dài")');
  await waitResult(page, 'Họp chuyển file dài');
  const full = await page.inputValue('#edit-transcript');
  assert(full.startsWith('Hôm nay chúng ta họp về kế hoạch ra mắt sản phẩm mới.') && full.split('.').length > 6, `đủ cả file: ${full.slice(0, 80)}`);

  // Bấm "Cuộc họp mới" giữa lúc chuyển file: dừng hẳn việc chuyển, không để phần sau tự thành cuộc họp thiếu đoạn đầu
  await page.tap('.tab[data-tab="record"]');
  await page.setInputFiles('#audio-file', { name: 'Họp bị bỏ dở.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(3000, 8) });
  await until(async () => (await nativeCalls(page, 'fileTranscribe')).length === 2, 'lần hai');
  for (const sentence of SPOKEN.slice(0, 3)) await page.evaluate((t) => window.__nativeEmit('fileSegment', { id: 'f2', text: t }), sentence);
  const before = await page.evaluate(() => document.querySelectorAll('#meeting-list li .title').length);
  await page.tap('#btn-new-meeting');
  await until(async () => (await nativeCalls(page, 'fileCancel')).some((c) => c.id === 'f2'), 'báo plugin dừng nhận dạng file');
  await until(() => page.evaluate(() => document.querySelector('#file-progress').hidden), 'ẩn tiến trình chuyển file');
  assert(await page.isEnabled('#btn-record'), 'ghi âm lại được');
  eq((await nativeCalls(page, 'keepAwake')).pop(), { on: false }, 'thôi giữ màn hình sáng');
  await page.evaluate(() => window.__nativeEmit('fileSegment', { id: 'f2', text: 'câu về muộn của file đã bỏ' }));
  await page.waitForTimeout(500);
  assert(await page.isHidden('#live-transcript') && await page.isHidden('#preview'), 'không còn văn bản của file đã bỏ');
  eq(await page.evaluate(() => document.querySelectorAll('#meeting-list li .title').length), before, 'không tự tạo cuộc họp từ phần còn lại');
  // không còn gì để mất: đóng trang không bị hỏi
  await page.close({ runBeforeUnload: true });
  await until(() => page.isClosed(), 'đóng trang ngay');
  eq(asked, 1, 'số lần bị hỏi');
});

step('doc-lap-xoa-khi-dang-luu: xóa cuộc họp đúng lúc đang lưu âm thanh, đang tóm tắt hay đang lưu văn bản thì cuộc họp không sống lại', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', PHONE, { speech: 'native' });
  const out = await page.evaluate(async () => {
    const L = window.M2MLocal;
    const titles = async () => (await L.request('GET', '/api/meetings')).map((x) => x.title);
    const settle = (p) => p.then(() => 'ok', (e) => e.status || e.message);
    const res = {};
    const a = await L.request('POST', '/api/meetings', { title: 'Xóa khi đang lưu âm thanh' });
    const form = new FormData();
    form.append('audio', new Blob([new Uint8Array(3 * 1024 * 1024)], { type: 'audio/mp4' }), 'a.m4a');
    form.append('live_transcript', 'hôm nay chúng ta họp về kế hoạch quý bốn và ngân sách quảng cáo');
    form.append('transcript_source', 'file');
    const upload = settle(L.request('POST', `/api/meetings/${a.id}/audio`, form, true));
    await L.request('DELETE', `/api/meetings/${a.id}`);
    res.upload = await upload;
    res.audioUrl = await L.audioUrl(a.id);
    const b = await L.request('POST', '/api/meetings', { title: 'Xóa khi đang tóm tắt' });
    await L.request('PUT', `/api/meetings/${b.id}/transcript`, { transcript: 'hôm nay chúng ta họp về kế hoạch quý bốn. an sẽ gửi báo cáo trước thứ sáu.' });
    const proc = settle(L.request('POST', `/api/meetings/${b.id}/process`));
    await L.request('DELETE', `/api/meetings/${b.id}`);
    res.process = await proc;
    const c = await L.request('POST', '/api/meetings', { title: 'Xóa khi đang lưu văn bản' });
    const put = settle(L.request('PUT', `/api/meetings/${c.id}/transcript`, { transcript: 'văn bản mới' }));
    await L.request('DELETE', `/api/meetings/${c.id}`);
    res.put = await put;
    res.titles = await titles();
    return res;
  });
  eq(out.titles, [], 'cuộc họp đã xóa không sống lại');
  eq(out.audioUrl, '', 'không còn file âm thanh mồ côi của cuộc họp đã xóa');
  for (const key of ['upload', 'process', 'put']) assert(out[key] === 'ok' || out[key] === 404, `${key}: xong trước khi xóa hoặc báo 404 (${out[key]})`);
});

step('pwa: bản cài PWA cài được, mở và tóm tắt được khi mất mạng, có nút cài và hướng dẫn cho iPhone', async (ctx) => {
  const page = ctx.page = await open(PWA, PHONE);
  await until(() => page.evaluate(() => document.querySelector('#badge-memory').textContent === 'Lưu trên máy này'), 'chạy độc lập');
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  eq(scope, PWA, 'service worker phủ đúng thư mục của ứng dụng');
  await page.reload();
  await page.waitForSelector('#btn-new-meeting');
  assert(await page.evaluate(() => !!navigator.serviceWorker.controller), 'trang do service worker phục vụ');
  // Chrome xác nhận cài được (manifest, biểu tượng, phạm vi đều hợp lệ)
  const cdp = await page.context().newCDPSession(page);
  const installable = await cdp.send('Page.getInstallabilityErrors');
  eq(installable.installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito'), [], 'không có lỗi cài đặt');
  const manifest = await cdp.send('Page.getAppManifest');
  eq([manifest.url, manifest.errors], [`${PWA}manifest.json`, []], 'manifest đọc được, không lỗi');
  // nút "Cài ứng dụng" hiện khi trình duyệt báo cài được, bấm là mở hộp thoại cài của trình duyệt
  assert(await page.isHidden('#install-row'), 'chưa cài được thì không hiện gì');
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    event.prompt = () => { window.__prompted = (window.__prompted || 0) + 1; return Promise.resolve(); };
    window.dispatchEvent(event);
  });
  assert(await page.isVisible('#btn-install'), 'hiện nút cài ứng dụng');
  await page.click('#btn-install');
  eq(await page.evaluate(() => window.__prompted), 1, 'mở hộp thoại cài của trình duyệt');
  assert(await page.isHidden('#install-row'), 'bấm xong thì ẩn nút');
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  assert(/Đã cài ứng dụng/.test(await page.textContent('#toast')), 'báo đã cài');
  // mất mạng: vẫn mở được và tóm tắt, vẽ sơ đồ tư duy ngay trên máy
  await page.context().setOffline(true);
  await page.reload();
  await page.waitForSelector('#btn-new-meeting');
  await page.fill('#manual-transcript', VI);
  await page.click('#btn-analyze-text');
  await waitResult(page, 'Kế hoạch ra mắt sản phẩm mới');
  assert((await page.locator('#mindmap .mm-node').count()) >= 4, 'có sơ đồ tư duy khi không có mạng');
  await page.context().setOffline(false);
  eq(page.requests.filter((u) => !u.startsWith(PWA) && !u.startsWith('data:') && !u.startsWith('blob:')), [], 'không gọi ra ngoài');
  // iPhone: Safari không có nút cài tự động, chỉ cách thêm vào màn hình chính; tắt gợi ý thì không hiện lại
  const iphone = await open(null, PHONE, { userAgent: IPHONE_UA });
  await iphone.goto(PWA);
  await iphone.waitForSelector('#btn-new-meeting');
  assert(/Chia sẻ.*Thêm vào MH chính/.test(await iphone.textContent('#install-hint')) && await iphone.isVisible('#install-row'), 'hướng dẫn cài trên iPhone');
  // iPad: đầu trang có thêm dòng gợi ý cài, ô "Máy chủ AI" từng bị ép còn một chữ mỗi dòng
  for (const width of [390, 768, 820, 1024, 1180, 1366]) {
    await iphone.setViewportSize({ width, height: 1000 });
    const box = await iphone.evaluate(() => ({ summary: document.querySelector('#server-summary').offsetHeight, header: document.querySelector('.topbar').offsetHeight }));
    assert(box.summary < 60 && box.header < (width < 760 ? 330 : 170), `đầu trang gọn ở bề ngang ${width}px: ${JSON.stringify(box)}`);
    assert(await noOverflow(iphone), `không tràn ngang ở ${width}px`);
  }
  await iphone.setViewportSize(PHONE);
  await iphone.click('#btn-install-close');
  assert(await iphone.isHidden('#install-row'), 'tắt được gợi ý');
  await iphone.reload();
  await iphone.waitForSelector('#btn-new-meeting');
  assert(await iphone.isHidden('#install-row'), 'đã tắt thì không hiện lại');
  eq(iphone.errors, [], 'không lỗi trên iPhone');
  await iphone.context().close();
});

// ------------------------------------------- bộ nhận dạng chạy ngay trong trang (bản PWA; iPhone luôn dùng nó)
const TONES = ['Họp kế hoạch ra mắt sản phẩm mới.', 'Mục tiêu là hoàn thành trong quý bốn.',
  'Anh bình phụ trách thiết kế giao diện trước ngày mười lăm tháng mười.', 'Chị lan chuẩn bị nội dung truyền thông trong tuần này.',
  'Quyết định chọn phương án hai.'];       // các câu trong speech.mp3, speech-*.m4a (SPEECH ở make_asr_fixture.py)
const TONES_TITLE = 'Kế hoạch, ra mắt';    // tiêu đề tự đặt cho các câu trên
const recording = (name) => fs.readFileSync(path.join(ASR_FIXTURE, name));
const flat = (text) => text.split(/\s+/).join(' ').trim();
/* iPhone, ứng dụng ở màn hình chính: webkitSpeechRecognition có đó nhưng gọi là bị từ chối. Mở bản PWA mới tinh. */
async function openIphone(extra) {
  served.offline = false;
  served.real = false;
  served.log.length = 0;
  const page = await open(null, PHONE, Object.assign({ userAgent: IPHONE_UA }, extra || {}));
  await page.addInitScript(() => { if (window.__sr) window.__sr.failStart = true; });
  return page;
}
async function loadIphone(page) {
  await page.goto(PWA);
  await page.waitForSelector('#btn-new-meeting');
  await until(() => page.evaluate(() => document.querySelector('#badge-whisper').textContent === 'Giọng nói: nhận dạng trên máy'), 'dùng bộ nhận dạng trong trang');
}
/* Micro giả phát một bản ghi âm mẫu, đúng nhịp thật. */
async function micPlays(page, name) {
  await page.addInitScript((base64) => {
    window.__mic = { constraints: [], tracks: [] };
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      window.__mic.constraints.push(constraints);
      const ctx = new AudioContext();
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const source = ctx.createBufferSource();
      source.buffer = await ctx.decodeAudioData(bytes.buffer);
      const out = ctx.createMediaStreamDestination();
      source.connect(out);
      source.start();
      source.onended = () => { window.__mic.ended = true; };
      window.__mic.tracks.push(...out.stream.getTracks());
      return out.stream;
    };
  }, recording(name).toString('base64'));
}
const outside = (page) => page.requests.filter((u) => !u.startsWith(PWA) && !u.startsWith('data:') && !u.startsWith('blob:'));

step('iphone-nhap-file: iPhone nhập bản ghi âm có sẵn → nhận dạng ngay trong trang → tự tóm tắt; tải một lần, sau đó không cần mạng', async (ctx) => {
  const page = ctx.page = await openIphone();
  await loadIphone(page);
  await until(async () => /Lần đầu cần tải bộ nhận dạng tiếng Việt \(15 MB/.test(await page.textContent('#stt-line')), 'báo trước dung lượng cần tải');
  eq(await page.textContent('#btn-asr-download'), '⬇ Tải bộ nhận dạng tiếng Việt (15 MB)', 'nút tải sẵn');
  assert(await page.isVisible('#file-pick'), 'iPhone có nút nhập bản ghi âm');
  assert(/ứng dụng Ghi âm của iPhone.*Lưu vào Tệp/.test(await page.textContent('#file-note')), 'chỉ cách lấy bản ghi từ ứng dụng Ghi âm');
  eq(served.log, [], 'chưa dùng tới thì chưa tải gì');
  assert(await noOverflow(page), 'không tràn ngang');
  await page.screenshot({ path: path.join(OUT, 'iphone-truoc-khi-tai.png'), fullPage: true });
  await page.setInputFiles('#audio-file', { name: 'Bản ghi mới 5.m4a', mimeType: 'audio/x-m4a', buffer: recording('speech-opus.m4a') });
  await until(() => page.evaluate(() => !document.querySelector('#file-progress').hidden || document.querySelector('#tab-result').classList.contains('active')), 'hiện tiến trình');
  await waitResult(page, TONES_TITLE);
  eq(flat(await page.inputValue('#edit-transcript')), TONES.join(' '), 'văn bản đúng từng câu');
  eq(await page.textContent('#transcript-source'), '(nhận dạng từ file ghi âm)', 'nguồn văn bản');
  assert(await page.isVisible('#result-audio'), 'lưu cả file để nghe lại');
  assert(/⏱ 00:15/.test(await page.textContent('#result-meta')), `thời lượng: ${await page.textContent('#result-meta')}`);
  assert((await page.locator('#mindmap .mm-node').count()) >= 4, 'có sơ đồ tư duy');
  assert((await page.inputValue('#edit-decisions')).includes('phương án hai'), 'có quyết định');
  eq(await page.evaluate(() => window.__sr.starts), 0, 'không đụng tới dịch vụ nhận dạng của Safari');
  // bộ chạy tải theo từng khúc 8 MB
  eq(served.log.filter((r) => r.rel.endsWith('.wasm')).map((r) => r.range), ['bytes=0-8388607', 'bytes=8388608-14848851'], 'tải theo khúc');
  eq(new Set(served.log.map((r) => r.rel)).size, 5, 'tải đủ bộ chạy và mô hình');
  await page.click('.tab[data-tab="record"]');
  assert(await page.isHidden('#asr-box') && !/Lần đầu/.test(await page.textContent('#stt-line')), 'tải xong thì thôi nhắc tải');
  // lần sau: tắt mạng, mở lại ứng dụng, nhập file mp3 vẫn chạy và không tải gì
  served.log.length = 0;
  served.offline = true;
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.context().setOffline(true);
  await page.reload();
  await page.waitForSelector('#btn-new-meeting');
  await until(async () => !/Lần đầu/.test(await page.textContent('#stt-line')) && await page.isHidden('#asr-box'), 'biết là đã tải rồi');
  await page.fill('#meeting-title', 'Không có mạng');
  await page.setInputFiles('#audio-file', { name: 'hop.mp3', mimeType: 'audio/mpeg', buffer: recording('speech.mp3') });
  await waitResult(page, 'Không có mạng');
  eq(flat(await page.inputValue('#edit-transcript')), TONES.join(' '), 'văn bản đúng khi không có mạng');
  eq(served.log, [], 'không tải lại gì');
  await page.context().setOffline(false);
  // file không phải âm thanh: báo rõ, không tạo cuộc họp
  const before = await page.locator('#meeting-list li').count();
  await page.click('.tab[data-tab="record"]');
  await page.setInputFiles('#audio-file', { name: 'anh.m4a', mimeType: 'audio/x-m4a', buffer: Buffer.from('không phải âm thanh'.repeat(50)) });
  await until(async () => /Không đọc được/.test(await recState(page)), 'báo file không đọc được');
  assert(await page.isHidden('#file-progress') && await page.isEnabled('#btn-record'), 'giao diện trở lại như cũ');
  eq(await page.locator('#meeting-list li').count(), before, 'không tạo cuộc họp rỗng');
  eq(outside(page), [], 'không gọi ra ngoài');
}, { allow: /ERR_INTERNET_DISCONNECTED|ERR_EMPTY_RESPONSE/ });

step('iphone-ghi-am: iPhone nói → chữ hiện dần → dừng là nhận dạng nốt câu cuối, tự tóm tắt, lưu âm thanh; giữ nguyên tiếng micro', async (ctx) => {
  const page = ctx.page = await openIphone();
  await micPlays(page, 'speech.mp3');
  await loadIphone(page);
  await page.fill('#meeting-participants', 'Bình, Lan');
  await page.tap('#btn-record');
  await until(() => page.evaluate(() => window.__mic.tracks.length === 1), 'mở micro');
  eq(await page.evaluate(() => window.__mic.constraints), [{ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } }], 'không bật khử vọng cho bộ nhận dạng');
  await until(async () => (await recState(page)) === 'Đang ghi và chuyển thành văn bản…', 'mô hình sẵn sàng', 15000);
  await until(() => page.evaluate(() => !!document.querySelector('#live-transcript .interim') && document.querySelector('#live-transcript .interim').textContent.length > 5), 'có chữ tạm khi đang nói', 15000);
  await until(async () => (await page.textContent('#live-transcript')).includes(TONES[1]), 'câu nói xong được chốt', 20000);
  assert(await noOverflow(page), 'không tràn ngang khi đang ghi');
  await page.screenshot({ path: path.join(OUT, 'iphone-dang-ghi.png'), fullPage: true });
  // bấm dừng ngay khi câu cuối vừa phát hết: phần chưa kịp nhận dạng không được mất
  await until(() => page.evaluate(() => window.__mic.ended), 'nói hết', 20000);
  await page.tap('#btn-stop');
  await waitResult(page, TONES_TITLE);
  eq(flat(await page.inputValue('#edit-transcript')), TONES.join(' '), 'văn bản đủ, đúng');
  eq(await page.textContent('#transcript-source'), '(nhận dạng trực tiếp khi nói)', 'nguồn văn bản');
  eq(await page.evaluate(() => window.__mic.tracks.map((t) => t.readyState)), ['ended'], 'tắt micro khi dừng');
  assert(await page.isVisible('#result-audio'), 'có âm thanh để nghe lại');
  eq(await page.evaluate(() => window.__sr.starts), 0, 'không đụng tới dịch vụ nhận dạng của Safari');
  eq(outside(page), [], 'không gọi ra ngoài');
});

step('iphone-tab-rieng-tu: Safari không cho cất Blob và khai sai thời lượng file vừa ghi: vẫn nghe lại được, thời lượng đúng', async (ctx) => {
  const page = ctx.page = await openIphone();
  await micPlays(page, 'speech.mp3');
  await page.addInitScript(() => {
    window.__refused = 0;
    // tab riêng tư: "Error preparing Blob/File data to be stored in object store", giao dịch bị hủy
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...rest) {
      const request = put.call(this, value, ...rest);
      if (value && value.blob instanceof Blob) { window.__refused++; this.transaction.abort(); }
      return request;
    };
    // file mp4 do Safari ghi ra chỉ khai thời lượng của khúc đầu
    Object.defineProperty(HTMLMediaElement.prototype, 'duration', { get: () => 0.998 });
  });
  await loadIphone(page);
  await page.uncheck('#auto-process');
  await page.tap('#btn-record');
  await until(() => page.evaluate(() => window.__mic.ended), 'nói hết', 30000);
  await page.tap('#btn-stop');
  await until(() => page.evaluate(() => !document.querySelector('#preview').hidden && document.querySelector('#audio-preview').readyState >= 1), 'xem trước bản ghi', 20000);
  await page.tap('#btn-process');
  await waitResult(page, TONES_TITLE);
  eq(flat(await page.inputValue('#edit-transcript')), TONES.join(' '), 'văn bản đủ, đúng');
  assert(/⏱ 00:1[5-9]/.test(await page.textContent('#result-meta')), `thời lượng: ${await page.textContent('#result-meta')}`);
  eq(await page.evaluate(() => window.__refused), 1, 'trình duyệt đã từ chối cất Blob');
  await until(() => page.evaluate(() => !document.querySelector('#result-audio').hidden && document.querySelector('#result-audio').src.startsWith('blob:')), 'vẫn nghe lại được');
  const saved = await page.evaluate(async () => { const b = await (await fetch(document.querySelector('#result-audio').src)).blob(); return { size: b.size, type: b.type }; });
  assert(saved.size > 20000 && /^audio\//.test(saved.type), `file nghe lại: ${JSON.stringify(saved)}`);
  assert(!/Không lưu được/.test(await page.textContent('#toast')), 'không báo lỗi lưu');
});

step('iphone-xuat-file: bản ở màn hình chính iPhone xuất file qua bảng Chia sẻ; mở bằng Safari thì tải về như thường', async (ctx) => {
  const page = ctx.page = await openIphone();
  await page.addInitScript(fakeShareSheet, true);
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  await loadIphone(page);
  await page.evaluate(() => {
    const draw = window.MindMap.prototype.exportPNG;
    window.__drawn = 0;
    window.MindMap.prototype.exportPNG = function exportPNG(scale) { window.__drawn += 1; return draw.call(this, scale); };
  });
  await analyzeText(page, 'Họp trên iPhone', VI);
  await waitResult(page, 'Họp trên iPhone');
  const share = (patch) => page.evaluate((p) => Object.assign(window.__share, p).asked, patch || {});
  const shared = (count) => until(() => page.evaluate((n) => window.__share.files.length === n, count), `bảng Chia sẻ nhận file thứ ${count}`);
  const file = () => page.evaluate(async () => { const f = window.__share.files[window.__share.files.length - 1]; return { name: f.name, type: f.type, head: (await f.slice(0, 40).text()) }; });
  await page.tap('#btn-export-md');
  await shared(1);
  const md = await file();
  eq([md.name, md.type], ['Họp trên iPhone.md', 'text/markdown'], 'tên và kiểu file');
  assert(md.head.startsWith('# Họp trên iPhone'), 'nội dung Markdown');
  eq(await page.evaluate(() => window.__share.keys), ['files'], 'chỉ gửi file: kèm tiêu đề là iOS lưu thêm một file chữ');
  // người dùng đóng bảng Chia sẻ
  await share({ next: 'AbortError' });
  await page.evaluate(() => { document.querySelector('#toast').hidden = true; });
  await page.tap('#mm-export-svg');
  await until(async () => (await share()) === 2, 'đã mở bảng Chia sẻ');
  await page.waitForTimeout(150);
  assert(await page.isHidden('#toast'), 'đóng bảng Chia sẻ thì im lặng');
  // vẽ ảnh lâu quá, iOS đòi cú chạm mới: nhắc bấm lại, lần sau đưa luôn ảnh đã vẽ
  await share({ next: 'NotAllowedError' });
  await page.tap('#mm-export-png');
  await until(() => page.evaluate(() => /Bấm nút xuất thêm một lần nữa/.test(document.querySelector('#toast').textContent)), 'nhắc bấm lại');
  await page.tap('#mm-export-png');
  await shared(2);
  eq([(await file()).name, await page.evaluate(() => window.__drawn)], ['Họp trên iPhone-mindmap.png', 1], 'ảnh đưa ra ở lần chạm sau, không vẽ lại');
  eq(downloads, 0, 'không dùng liên kết tải về');
  // vẫn bị từ chối, hoặc iOS không nhận file: quay về cách tải thường
  await share({ refuse: true });
  await page.tap('#mm-export-png');
  await until(async () => (await share()) === 5, 'bị từ chối lần đầu');
  await page.waitForTimeout(100);
  let [dl] = await Promise.all([page.waitForEvent('download'), page.tap('#mm-export-png')]);
  eq(dl.suggestedFilename(), 'Họp trên iPhone-mindmap.png', 'bị từ chối hai lần liền thì tải thường');
  await share({ refuse: false, can: false });
  [dl] = await Promise.all([page.waitForEvent('download'), page.tap('#mm-export-svg')]);
  eq(dl.suggestedFilename(), 'Họp trên iPhone-mindmap.svg', 'không chia sẻ được file thì tải thường');
  // mở bằng Safari (chưa thêm vào màn hình chính): liên kết tải về chạy tốt, không đổi
  const tab = await openIphone();
  await tab.addInitScript(fakeShareSheet, false);
  await loadIphone(tab);
  await analyzeText(tab, 'Họp trong Safari', VI);
  await waitResult(tab, 'Họp trong Safari');
  [dl] = await Promise.all([tab.waitForEvent('download'), tab.tap('#btn-export-md')]);
  eq([dl.suggestedFilename(), await tab.evaluate(() => window.__share.asked)], ['Họp trong Safari.md', 0], 'trong Safari thì tải về');
  eq(tab.errors, [], 'không lỗi trong Safari');
  await tab.context().close();
});

step('iphone-mat-mang: chưa tải được bộ nhận dạng thì vẫn ghi, báo rõ, có mạng lại thì chuyển bản ghi thành văn bản', async (ctx) => {
  const page = ctx.page = await openIphone();
  await micPlays(page, 'speech.mp3');
  await loadIphone(page);
  await until(() => page.isVisible('#btn-asr-download'), 'có nút tải');
  served.offline = true;
  await page.tap('#btn-record');
  await until(async () => /Chưa tải được bộ nhận dạng/.test(await page.textContent('#asr-text')) && (await page.textContent('#btn-asr-download')) === '↻ Thử lại', 'báo chưa tải được', 30000);
  assert(await page.evaluate(() => !document.querySelector('#btn-stop').disabled), 'vẫn đang ghi');
  eq(await recState(page), 'Đang ghi âm (đã ngừng chuyển thành văn bản)…', 'báo vẫn ghi âm');
  await until(() => page.evaluate(() => window.__mic.ended), 'nói hết', 25000);
  await page.tap('#btn-stop');
  await until(async () => /chưa có văn bản/.test(await recState(page)), 'dừng thì báo chưa có văn bản');
  assert(await page.isVisible('#audio-preview') && await page.isEnabled('#btn-process'), 'bản ghi còn đó');
  // vẫn mất mạng: thử lại thì báo lỗi, bản ghi không mất
  await page.tap('#btn-process');
  await until(async () => await page.isHidden('#file-progress') && await page.isVisible('#preview'), 'thử lại khi chưa có mạng', 30000);
  assert(await page.isVisible('#audio-preview'), 'bản ghi vẫn còn');
  served.offline = false;
  await page.tap('#btn-asr-download');
  await until(() => page.isHidden('#asr-box'), 'tải lại được', 15000);
  await page.tap('#btn-process');
  await waitResult(page, TONES_TITLE);
  eq(flat(await page.inputValue('#edit-transcript')), TONES.join(' '), 'văn bản từ bản ghi');
  assert(await page.isVisible('#result-audio'), 'lưu âm thanh');
}, { allow: /ERR_EMPTY_RESPONSE|ERR_CONNECTION|Failed to load resource/ });

step('iphone-huy: hủy khi đang tải hoặc đang nhận dạng, bấm "Cuộc họp mới" khi đang nhận dạng nốt: dừng hẳn, không sinh cuộc họp', async (ctx) => {
  const page = ctx.page = await openIphone();
  await micPlays(page, 'speech.mp3');
  await loadIphone(page);
  // giữ mô hình ở trạng thái đang tải
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.context().route('**/asr/model/encoder.onnx*', async (route) => { await gate; await route.continue(); });
  await page.setInputFiles('#audio-file', { name: 'Recording 3.mp3', mimeType: 'audio/mpeg', buffer: recording('speech.mp3') });
  await until(async () => /Đang tải bộ nhận dạng tiếng Việt \(chỉ lần đầu\)… \d+%/.test(await page.textContent('#file-progress-text')), 'tiến trình tải');
  await page.tap('#btn-file-cancel');
  await until(async () => /Đã hủy/.test(await recState(page)), 'hủy được khi đang tải');
  assert(await page.isHidden('#file-progress') && await page.isEnabled('#btn-record'), 'giao diện trở lại như cũ');
  eq(await page.textContent('#btn-asr-download'), '⬇ Tải bộ nhận dạng tiếng Việt (15 MB)', 'hủy thì cũng thôi tải');
  // ghi khi mô hình chưa tải xong: báo đang tải; dừng thì chờ; bấm "Cuộc họp mới" thì bỏ
  await page.tap('#btn-record');
  await until(async () => /Đang ghi\. Bộ nhận dạng đang được tải/.test(await recState(page)), 'báo đang tải khi ghi');
  await page.waitForTimeout(1500);
  await page.tap('#btn-stop');
  await until(async () => /Đang nhận dạng nốt/.test(await recState(page)), 'chờ nhận dạng nốt');
  await page.tap('#btn-record');
  assert(/nhận dạng nốt bản ghi vừa dừng/.test(await page.textContent('#toast')), 'bấm ghi lúc đang chờ thì nói rõ');
  await page.tap('#btn-new-meeting');
  release();
  await until(async () => (await recState(page)) !== '' && !/Đang nhận dạng nốt/.test(await recState(page)), 'thôi chờ');
  await page.waitForTimeout(1200);
  assert(await page.isHidden('#preview') && await page.isHidden('#live-transcript'), 'bỏ hẳn bản ghi');
  eq(await page.locator('#meeting-list li .title').count(), 0, 'không sinh cuộc họp nào');
  // sau đó dùng lại bình thường
  await page.setInputFiles('#audio-file', { name: 'Recording 3.mp3', mimeType: 'audio/mpeg', buffer: recording('speech.mp3') });
  await waitResult(page, TONES_TITLE);
  eq(flat(await page.inputValue('#edit-transcript')), TONES.join(' '), 'dùng lại được sau khi hủy');
});

step('pwa-chuyen-sang-may: máy khác: dịch vụ nhận dạng của trình duyệt bị từ chối thì tự chuyển sang bộ nhận dạng trong trang', async (ctx) => {
  served.offline = false;
  const page = ctx.page = await open(null, PHONE, { userAgent: ANDROID_UA });       // Chrome trên Android: nói bằng Web Speech
  await micPlays(page, 'speech.mp3');
  await page.goto(PWA);
  await page.waitForSelector('#btn-new-meeting');
  await until(() => page.evaluate(() => document.querySelector('#badge-whisper').textContent === 'Giọng nói: nhận dạng trực tiếp'), 'mặc định dùng dịch vụ của trình duyệt');
  assert(await page.isVisible('#file-pick'), 'nhập được file ghi âm có sẵn trên Android');
  await page.tap('#btn-record');
  await until(() => page.evaluate(() => !!window.__sr.active), 'Web Speech chạy');
  eq(await page.evaluate(() => window.__mic.tracks.length), 0, 'chưa mở micro lần hai');
  await page.evaluate(() => window.__srError('service-not-allowed'));
  await until(async () => (await page.evaluate(() => window.__mic.tracks.length)) === 1, 'tự mở micro cho bộ nhận dạng trong trang');
  await until(async () => (await page.textContent('#live-transcript')).includes(TONES[0]), 'có chữ mà không phải bấm lại', 25000);
  await page.tap('#btn-stop');
  await until(() => page.evaluate(() => document.querySelector('#tab-result').classList.contains('active') && !document.querySelector('#result-body').hidden), 'ra kết quả', 15000);
  assert(flat(await page.inputValue('#edit-transcript')).startsWith(TONES[0]), 'văn bản đúng');
  eq(await page.evaluate(() => window.__mic.tracks.map((t) => t.readyState)), ['ended'], 'tắt micro');
  await page.click('.tab[data-tab="record"]');
  assert(/ngay trên máy này/.test(await page.textContent('#stt-line')), 'từ giờ dùng luôn bộ nhận dạng trong trang');
});

step('pwa-chuyen-sang-may-huy: bỏ bản ghi lúc còn chờ quyền micro để chuyển sang bộ nhận dạng trong trang thì micro không bật ngầm', async (ctx) => {
  served.offline = false;
  const page = ctx.page = await open(null, PHONE, { userAgent: ANDROID_UA });
  await micPlays(page, 'speech.mp3');
  await page.addInitScript(() => {       // hộp xin quyền micro còn mở: chỉ trả lời khi bài test cho phép
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.__asked = 0;
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      window.__asked += 1;
      if (window.__asked === 1) await new Promise((resolve) => { window.__allow = resolve; });
      return orig(constraints);
    };
  });
  await page.goto(PWA);
  await page.waitForSelector('#btn-new-meeting');
  await until(() => page.evaluate(() => document.querySelector('#badge-whisper').textContent === 'Giọng nói: nhận dạng trực tiếp'), 'mặc định dùng dịch vụ của trình duyệt');
  await page.tap('#btn-record');
  await until(() => page.evaluate(() => !!window.__sr.active), 'Web Speech chạy');
  await page.evaluate(() => window.__srError('service-not-allowed'));
  await until(() => page.evaluate(() => window.__asked === 1), 'đang chờ quyền micro cho bộ nhận dạng trong trang');
  await page.tap('#btn-new-meeting');
  await page.evaluate(() => window.__allow());
  await until(() => page.evaluate(() => window.__mic.tracks.length === 1), 'micro được cấp sau khi đã bỏ bản ghi');
  await page.waitForTimeout(500);
  eq(await page.evaluate(() => window.__mic.tracks.map((t) => t.readyState)), ['ended'], 'bỏ bản ghi rồi thì micro phải tắt');
  await page.tap('#btn-record');
  await until(async () => (await page.textContent('#live-transcript')).includes(TONES[0]), 'ghi lại vẫn ra chữ', 25000);
  await page.tap('#btn-stop');
  await until(() => page.evaluate(() => document.querySelector('#tab-result').classList.contains('active') && !document.querySelector('#result-body').hidden), 'ra kết quả', 15000);
  eq(await page.evaluate(() => window.__mic.tracks.every((t) => t.readyState === 'ended')), true, 'tắt micro sau khi dừng');
});

step('iphone-mo-hinh-that: mô hình đi kèm ứng dụng nghe đúng giọng người thật, chia đúng câu', async (ctx) => {
  const page = ctx.page = await openIphone();
  served.real = true;
  try {
    await loadIphone(page);
    await until(async () => /tiếng Việt \(88 MB/.test(await page.textContent('#stt-line')), 'báo trước dung lượng cần tải');
    await page.setInputFiles('#audio-file', { name: 'vi-doc.mp3', mimeType: 'audio/mpeg', buffer: fs.readFileSync(path.join(__dirname, '..', 'audio', 'vi-doc.mp3')) });
    await waitResult(page, 'vi-doc');
    eq(flat(await page.inputValue('#edit-transcript')), 'Những trường hợp mắc bệnh đầu tiên mùa này được cho là xuất hiện vào cuối tháng bảy. '
      + 'Kết quả phân tích đồ thị sẽ được đăng lên một trang web công cộng.', 'văn bản (nội dung ghi ở tests/audio/README.md)');
  } finally { served.real = false; }
});

step('iphone-cu: iOS cũ không chạy được bộ nhận dạng thì nói rõ cần cập nhật, vẫn tóm tắt được văn bản dán vào', async (ctx) => {
  const page = ctx.page = await openIphone();
  await page.addInitScript(() => { WebAssembly.validate = () => false; });
  await page.goto(PWA);
  await page.waitForSelector('#btn-new-meeting');
  await until(() => page.evaluate(() => document.querySelector('#badge-whisper').textContent === 'Giọng nói: cần iOS 16.4 trở lên'), 'huy hiệu');
  assert(/cập nhật lên iOS 16\.4/.test(await page.textContent('#stt-line')), 'chỉ cách khắc phục');
  await until(() => page.isHidden('#file-pick'), 'không mời nhập file khi không đọc được');
  assert(await page.isHidden('#asr-box'), 'không mời tải');
  await analyzeText(page, 'Dán văn bản');
  await waitResult(page, 'Dán văn bản');
});

step('di-dong-www: máy chủ AI là tùy chọn, nhập địa chỉ thì chạy chéo origin, bỏ đi thì về độc lập', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', PHONE, { speech: 'native' });
  await analyzeText(page, 'Ghi chú trên máy');
  await waitResult(page, 'Ghi chú trên máy');
  eq(page.apiCalls, [], 'các lời gọi API khi chạy độc lập');
  // nhập địa chỉ không kèm http://
  await page.tap('#server-summary');
  await page.fill('#server-url', `${new URL(API).host}/`);
  await Promise.all([page.waitForNavigation(), page.tap('#btn-server-save')]);
  await until(() => page.evaluate(() => /hash-512/.test(document.querySelector('#badge-memory').textContent)), 'kết nối được máy chủ chéo origin');
  eq(await page.textContent('#server-summary'), `⚙ Máy chủ AI: ${API}`, 'địa chỉ đã chuẩn hóa');
  assert(!(await page.textContent('#meeting-list')).includes('Ghi chú trên máy'), 'dữ liệu của máy chủ tách riêng với dữ liệu trên máy');
  await analyzeText(page, 'Họp từ app di động');
  await waitResult(page, 'Họp từ app di động');
  assert((await page.getAttribute('#btn-export-md', 'href')).startsWith(`${API}/api/meetings/`), 'link xuất Markdown trỏ về máy chủ');
  assert((await page.getAttribute('#link-export-jsonl', 'href')).startsWith(`${API}/api/learning/export`), 'link xuất JSONL trỏ về máy chủ');
  assert(await noOverflow(page), 'kết quả không tràn ngang');
  eq(page.apiCalls.filter((c) => c.includes(new URL(WWW).host)), [], 'request API gửi nhầm tới origin của app');
  // ghi trong app khi máy chủ chưa có Whisper: plugin nhận dạng, chỉ gửi văn bản (không có file âm thanh)
  await page.tap('.tab[data-tab="record"]');
  await page.fill('#meeting-title', 'Ghi âm từ app di động');
  await page.tap('#btn-record');
  await until(async () => (await recState(page)) === 'Đang ghi và chuyển thành văn bản…', 'ghi trên bản di động');
  for (const sentence of SPOKEN.slice(0, 5)) await nativeSay(page, sentence);
  await page.waitForTimeout(1100);
  await page.tap('#btn-stop');
  await waitResult(page, 'Ghi âm từ app di động');
  const m = (await api('GET', `/api/meetings/${(await findMeeting('Ghi âm từ app di động')).id}`)).data;
  eq([m.status, m.has_audio, m.transcript_source], ['done', false, 'device'], 'cuộc họp trên máy chủ');
  assert(m.duration_sec > 1 && m.duration_sec < 30, `thời lượng gửi kèm dù không có file âm thanh (${m.duration_sec})`);
  // máy chủ sai địa chỉ: báo rõ, mở sẵn mục cài đặt, có lối về chế độ độc lập
  await page.tap('#server-summary');
  await page.fill('#server-url', 'http://127.0.0.1:9');
  await Promise.all([page.waitForNavigation(), page.tap('#btn-server-save')]);
  await until(() => page.evaluate(() => document.querySelector('#badge-ollama').textContent === 'Chưa kết nối máy chủ'), 'báo chưa kết nối khi sai địa chỉ');
  assert(await page.evaluate(() => document.querySelector('#server-box').classList.contains('warn') && document.querySelector('#server-box').open), 'mục máy chủ được đánh dấu cảnh báo và mở sẵn');
  await Promise.all([page.waitForNavigation(), page.tap('#btn-server-clear')]);
  await until(() => page.evaluate(() => document.querySelector('#badge-memory').textContent === 'Lưu trên máy này'), 'về chế độ độc lập');
  assert((await page.textContent('#meeting-list')).includes('Ghi chú trên máy'), 'dữ liệu trên máy còn nguyên');
}, { allow: /ERR_CONNECTION_REFUSED|Failed to load resource/ });

// ============================================ lớp nhận dạng giọng nói (speech.js)
step('speech-web: Web Speech API tự chạy lại, không lặp vô hạn khi dịch vụ hỏng, dừng được cả khi dịch vụ im lặng', async (ctx) => {
  // Chrome trên Android lặp kết quả nếu bật continuous: ở đó phải nhận từng câu rồi tự chạy lại
  const android = await open(WWW + '/', PHONE, { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36' });
  const mobile = await android.evaluate(async () => {
    const got = [];
    const session = window.M2MSpeech.create({ lang: 'vi-VN', onFinal: (t) => got.push(t) });
    await session.start();
    const first = window.__sr.continuous;
    window.__say('câu một');
    window.__srEnd();                       // hết một câu là dịch vụ tự tắt
    await new Promise((r) => setTimeout(r, 400));
    window.__say('câu hai');
    await session.stop();
    return { support: window.M2MSpeech.support(), first, starts: window.__sr.starts, got };
  });
  eq(mobile, { support: { provider: 'web', recordAudio: false, label: 'trình duyệt' }, first: false, starts: 2, got: ['câu một', 'câu hai'] }, 'Chrome Android');
  await android.context().close();

  const page = ctx.page = await open(WWW + '/', DESKTOP);
  const result = await page.evaluate(async () => {
    const S = window.M2MSpeech;
    const out = { lang: [S.langTag('vi'), S.langTag('en'), S.langTag('en-GB'), S.langTag('auto')],
      format: [S.formatUtterance('  xin   chào '), S.formatUtterance('đã xong chưa?'), S.formatUtterance(''), S.formatUtterance('ổn rồi…')] };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // 1) dịch vụ tắt ngay sau khi bật, lần nào cũng vậy: phải dừng hẳn và báo MỘT lỗi, không quay vòng mãi
    const errors = [];
    const states = [];
    class DeadSR { start() { window.__dead = (window.__dead || 0) + 1; setTimeout(() => this.onend && this.onend(), 5); } stop() {} }
    const Real = window.SpeechRecognition;
    window.SpeechRecognition = window.webkitSpeechRecognition = DeadSR;
    let session = S.create({ onError: (e) => errors.push(`${e.code}:${e.fatal}`), onState: (st) => states.push(st.listening) });
    await session.start();
    await wait(6500);
    out.dead = { starts: window.__dead, errors, lastState: states[states.length - 1], active: session.isActive() };
    // 2) trình duyệt ném lỗi ngay khi bật
    class ThrowSR { start() { throw new Error('InvalidStateError'); } }
    window.SpeechRecognition = window.webkitSpeechRecognition = ThrowSR;
    try { await S.create({}).start(); out.throws = 'không báo lỗi'; } catch (err) { out.throws = err.code; }
    // 3) bấm dừng mà dịch vụ không bao giờ báo "đã tắt": vẫn dừng xong, giữ phần đang nói dở
    const finals = [];
    class MuteSR { start() { window.__mute = this; } stop() {} }
    window.SpeechRecognition = window.webkitSpeechRecognition = MuteSR;
    session = S.create({ onFinal: (t) => finals.push(t) });
    await session.start();
    window.__mute.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'nói dở' }], { isFinal: false })] });
    const t0 = Date.now();
    await session.stop();
    out.mute = { finals, waited: Date.now() - t0 < 4000, active: session.isActive() };
    // 4) kết quả của bộ nhận dạng cũ về sau khi đã dừng thì bỏ
    window.__mute.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'về muộn' }], { isFinal: true })] });
    out.late = finals.slice();
    window.SpeechRecognition = window.webkitSpeechRecognition = Real;
    return out;
  });
  eq(result.lang, ['vi-VN', 'en-US', 'en-GB', 'vi-VN'], 'mã ngôn ngữ');
  eq(result.format, ['Xin chào.', 'Đã xong chưa?', '', 'Ổn rồi…'], 'định dạng câu');
  assert(result.dead.starts >= 5 && result.dead.starts <= 6, `số lần thử khi dịch vụ chết (${result.dead.starts})`);
  eq([result.dead.errors, result.dead.lastState, result.dead.active], [['unknown:true'], false, false], 'dịch vụ chết: một lỗi rồi dừng hẳn');
  eq(result.throws, 'unknown', 'trình duyệt ném lỗi khi bật');
  eq(result.mute, { finals: ['nói dở'], waited: true, active: false }, 'dừng khi dịch vụ im lặng');
  eq(result.late, ['nói dở'], 'kết quả về muộn bị bỏ');
});

step('speech-native: plugin của app được ưu tiên, không dùng được thì chuyển sang trình duyệt, dừng xong gỡ hết bộ nghe', async (ctx) => {
  const page = ctx.page = await open(WWW + '/', PHONE, { speech: 'native' });
  const result = await page.evaluate(async () => {
    const S = window.M2MSpeech;
    const out = { support: S.support() };
    const events = [];
    const session = S.create({ lang: 'en-US', onPartial: (t) => events.push(`p:${t}`), onFinal: (t) => events.push(`f:${t}`),
      onState: (st) => events.push(`s:${st.listening}:${st.reason}`), onLevel: (v) => events.push(`l:${v}`),
      onError: (e) => events.push(`e:${e.code}:${e.fatal}`) });
    await session.start();
    await new Promise((r) => setTimeout(r, 20));
    window.__nativeEmit('level', { value: 3 });           // giá trị ngoài khoảng được kẹp về 0..1
    window.__nativeEmit('partial', { text: ' hello ' });
    window.__nativeEmit('final', { text: 'hello world' });
    window.__nativeEmit('error', { code: 'kỳ-lạ', fatal: false });
    window.__native.pending = 'last words';
    await session.stop();
    out.events = events;
    out.listeners = Object.values(window.__native.listeners).reduce((n, l) => n + l.length, 0);
    out.calls = window.__native.calls.map((c) => c[0]);
    window.__nativeEmit('final', { text: 'sau khi dừng' });
    out.after = events.length;
    // máy không có dịch vụ nhận dạng nhưng trình duyệt nhúng có Web Speech API: dùng cái đó
    class WebSR { start() { window.__webStarted = true; } stop() { setTimeout(() => this.onend && this.onend(), 0); } }
    window.SpeechRecognition = WebSR;
    window.__native.startError = { code: 'unavailable', message: 'no service' };
    const fallback = S.create({});
    await fallback.start();
    out.fallback = [fallback.provider, !!window.__webStarted];
    await fallback.stop();
    // lỗi khác (thiếu quyền) thì báo ra, không lặng lẽ đổi nguồn
    window.__native.startError = { code: 'permission', message: 'denied' };
    try { await S.create({}).start(); out.denied = 'không báo lỗi'; } catch (err) { out.denied = [err.code, /quyền/.test(err.message)]; }
    // giữ màn hình sáng đi qua plugin
    S.keepAwake(true); S.keepAwake(false);
    await new Promise((r) => setTimeout(r, 20));
    out.awake = window.__native.calls.filter((c) => c[0] === 'keepAwake').map((c) => c[1].on);
    return out;
  });
  eq(result.support, { provider: 'native', recordAudio: false, label: 'thiết bị' }, 'nguồn nhận dạng');
  eq(result.events, ['s:true:', 'l:1', 'p:hello', 'f:hello world', 'p:', 'e:kỳ-lạ:false', 'f:last words', 'p:', 's:false:'], 'sự kiện từ plugin');
  eq([result.listeners, result.after, result.calls], [0, result.events.length, ['start', 'stop']], 'sau khi dừng: gỡ bộ nghe, bỏ sự kiện về muộn');
  eq(result.fallback, ['web', true], 'chuyển sang Web Speech API khi plugin báo không có dịch vụ');
  eq(result.denied, ['permission', true], 'thiếu quyền thì báo lỗi');
  eq(result.awake, [true, false], 'giữ màn hình sáng');
});

// ================================================================ chạy
async function waitHttp(url, child) {
  await until(async () => { if (child.exitCode !== null) throw new Error('máy chủ thử đã thoát'); return (await fetch(url)).ok; }, `máy chủ ${url} sẵn sàng`, 30000);
}
/* Mô hình thử thay cho mô hình tiếng Việt thật (nặng hàng chục MB) của bộ nhận dạng trong trang. */
function toyModel(rel) {
  if (served.real) return null;
  if (rel === '/asr/model.json') return path.join(ASR_FIXTURE, 'model.json');
  return rel.startsWith('/asr/model/') ? path.join(ASR_FIXTURE, path.basename(rel)) : null;
}
const served = { offline: false, real: false, log: [] };   // real: dùng mô hình đi kèm ứng dụng; log: các lần tải tệp nặng của bộ nhận dạng {rel, range}
function serveStatic(dir, base) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm' };
  const prefix = base || '/';
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let rel = decodeURIComponent(req.url.split('?')[0]);
      if (!rel.startsWith(prefix)) { res.writeHead(404); res.end('not found'); return; }
      rel = '/' + rel.slice(prefix.length);
      const file = toyModel(rel) || path.join(dir, rel === '/' ? 'index.html' : rel);
      if (!(file.startsWith(dir) || file.startsWith(ASR_FIXTURE)) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
      const type = types[path.extname(file)] || 'application/octet-stream';
      if (/^\/asr\/(model\/|ort\/.*\.wasm$)/.test(rel)) {
        served.log.push({ rel, range: req.headers.range || '' });
        if (served.offline) { req.socket.destroy(); return; }
      }
      // GitHub Pages trả được từng khúc của file
      const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
      if (range) {
        const size = fs.statSync(file).size;
        const from = Number(range[1]), to = Math.min(size - 1, Number(range[2]));
        res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${from}-${to}/${size}`, 'Content-Length': to - from + 1 });
        fs.createReadStream(file, { start: from, end: to }).pipe(res);
        return;
      }
      res.writeHead(200, { 'Content-Type': type });
      fs.createReadStream(file).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

(async () => {
  if (!(SHARD >= 1 && SHARD <= SHARDS)) { console.error('--shard phải có dạng i/n, ví dụ 1/4'); process.exit(2); }
  const selected = steps.filter((s) => !GREP || s.name.includes(GREP)).filter((_, i) => i % SHARDS === SHARD - 1);
  if (!selected.length) { console.error(`Bộ lọc "${GREP}" không khớp bước nào. Các bước: ${steps.map((s) => s.name.split(':')[0]).join(', ')}`); process.exit(2); }
  fs.mkdirSync(OUT, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm2m-e2e-data-'));
  const port = await freePort();
  const serverLog = fs.openSync(path.join(OUT, 'server.log'), 'w');
  const server = spawn('python3', ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(port), '--log-level', 'warning'], {
    cwd: ROOT, stdio: ['ignore', serverLog, serverLog],
    env: Object.assign({}, process.env, { M2M_DATA_DIR: dataDir, M2M_DISABLE_WHISPER: '1', M2M_DISABLE_OLLAMA: '1' }),
  });
  let failed = 0;
  const skipped = [];
  let www, wwwDir, pwa, pwaDir;
  try {
    API = `http://127.0.0.1:${port}`;
    await waitHttp(`${API}/api/health`, server);
    wwwDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm2m-e2e-www-'));
    execFileSync('node', [path.join(ROOT, 'mobile', 'build-web.js'), '--out', wwwDir], { stdio: 'ignore' });
    www = await serveStatic(wwwDir);
    WWW = `http://localhost:${www.address().port}`;   // khác origin với API (127.0.0.1)
    // bản cài PWA dựng mới (không dùng docs/ có thể đã cũ), ở thư mục con như trên GitHub Pages
    pwaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm2m-e2e-pwa-'));
    execFileSync('node', [path.join(ROOT, 'mobile', 'build-web.js'), '--pwa', pwaDir], { stdio: 'ignore' });
    pwa = await serveStatic(pwaDir, '/mic-to-mindmap/');
    PWA = `http://localhost:${pwa.address().port}/mic-to-mindmap/`;
    // Máy không đặt locale UTF-8 (CI, container) thì Chromium đổi tên file tải xuống có dấu thành "download"
    // (đã đo: LANG rỗng -> "download", LANG=C.UTF-8 -> đúng tên). Đây là lỗi môi trường, không phải lỗi app.
    browser = await chromium.launch({
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
      env: Object.assign({}, process.env, { LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }),
    });
    for (const s of selected) {
      const ctx = {};
      const started = Date.now();
      const slug = s.name.split(':')[0];
      let error = null;
      try {
        await s.fn(ctx);
        if (ctx.skip) skipped.push(`${slug}: ${ctx.skip}`);
        const errors = (ctx.page ? ctx.page.errors : []).filter((e) => !(s.opts.allow && s.opts.allow.test(e)));
        if (errors.length) throw new Error(`Có lỗi console/trang:\n    ${errors.join('\n    ')}`);
      } catch (err) { error = err; }
      if (ctx.page) {
        try { await ctx.page.screenshot({ path: path.join(OUT, `${slug}${error ? '-FAIL' : ''}.png`), fullPage: false }); } catch (_) { /* trang đã đóng */ }
        await ctx.page.context().close().catch(() => {});
      }
      const ms = Date.now() - started;
      if (error) { failed += 1; console.log(`FAIL ${s.name} (${ms} ms)\n  ${String(error.message).split('\n').join('\n  ')}`); }
      else console.log(`${ctx.skip ? 'SKIP' : 'PASS'} ${s.name} (${ms} ms)${ctx.skip ? ` — ${ctx.skip}` : ''}`);
    }
  } catch (err) {
    failed += 1;
    console.log(`FAIL hạ tầng: ${err.stack || err.message}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (www) www.close();
    if (pwa) pwa.close();
    for (const dir of [wwwDir, pwaDir]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
    server.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(`\nE2E: ${selected.length - failed - skipped.length}/${selected.length} bước đạt${skipped.length ? `, ${skipped.length} bước BỎ QUA (${skipped.join('; ')})` : ''}${GREP ? ` (lọc "${GREP}")` : ''}${SHARDS > 1 ? ` (phần ${SHARD}/${SHARDS})` : ''}. Ảnh chụp: ${OUT}`);
  process.exit(failed ? 1 : 0);
})();
