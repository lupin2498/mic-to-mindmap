/* Kiểm bản PWA trên Safari thật của iOS, trong iPhone giả lập của Xcode (chỉ chạy trên macOS; CI: .github/workflows/ios-safari.yml).
     node tests/ios/run.mjs            -> iOS cũ nhất và mới nhất có trên máy; --phone oldest | newest: chỉ một máy
     node tests/ios/run.mjs --serve    -> chỉ bật máy chủ thử, tự mở địa chỉ in ra bằng trình duyệt khác
   1. Nhập file: mở trang bằng `simctl openurl`, driver.js trong trang tự nhập tests/audio/vi-doc.m4a rồi báo kết quả về.
   2. Ghi trực tiếp: điều khiển Safari bằng safaridriver, bấm nút ghi thật, micro phát lại cùng bản ghi âm đó.
   Máy ảo không mở nổi Safari hoặc không mở được phiên điều khiển thì bỏ qua kèm cảnh báo: đó không phải lỗi của ứng dụng. */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = process.env.OUT || path.join(os.tmpdir(), 'm2m-ios');
const PORT = Number(process.env.PORT || 8123);
const DRIVER_PORT = PORT + 1;
const SITE = `http://localhost:${PORT}/mic-to-mindmap/`;
const SAMPLE = path.join(ROOT, 'tests', 'audio', 'vi-doc.m4a');
const EXPECTED = ('những trường hợp mắc bệnh đầu tiên mùa này được cho là xuất hiện vào cuối tháng bảy '
  + 'kết quả phân tích đồ thị sẽ được đăng lên một trang web công cộng').split(' ');
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const simctl = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5 * 60 * 1000 });

/* Tỉ lệ từ sai (Levenshtein theo từ). */
function wordErrors(text) {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  let row = words.map((_, j) => j + 1);
  EXPECTED.forEach((want, i) => {
    let before = i;
    let left = i + 1;
    row = row.map((above, j) => { left = Math.min(above + 1, left + 1, before + (want === words[j] ? 0 : 1)); before = above; return left; });
  });
  return (row.length ? row[row.length - 1] : EXPECTED.length) / EXPECTED.length;
}

const reports = [];
function serve(www) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.m4a': 'audio/x-m4a' };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (req.method === 'POST' && url === '/report') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => { reports.push(JSON.parse(body)); console.log('   ', body.slice(0, 700)); res.writeHead(204); res.end(); });
      return;
    }
    if (url === '/san-sang') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<title>Sẵn sàng</title>Sẵn sàng'); return; }
    const file = url === '/vi-doc.m4a' ? SAMPLE : url === '/driver.js' ? path.join(HERE, 'driver.js')
      : url.startsWith('/mic-to-mindmap/') ? path.join(www, url.slice('/mic-to-mindmap/'.length) || 'index.html') : '';
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    const type = types[path.extname(file)] || 'application/octet-stream';
    const size = fs.statSync(file).size;
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    if (range) {                             // như GitHub Pages
      const from = Number(range[1]);
      const to = Math.min(size - 1, Number(range[2]));
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${from}-${to}/${size}`, 'Content-Length': to - from + 1 });
      fs.createReadStream(file, { start: from, end: to }).pipe(res);
      return;
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => { server.listen(PORT, () => resolve(server)); });
}

/* iPhone giả lập có sẵn trên máy: một máy cho mỗi phiên bản iOS, cũ trước mới sau. */
function iphones() {
  const { devices } = JSON.parse(simctl('list', 'devices', 'available', '-j'));
  return Object.entries(devices).flatMap(([runtime, list]) => {
    const version = /iOS-(\d+)-(\d+)/.exec(runtime);
    const phones = list.filter((device) => /^iPhone/.test(device.name));
    const phone = phones.find((device) => /^iPhone \d+$/.test(device.name)) || phones[0];
    return version && phone ? [{ ios: Number(version[1]) + Number(version[2]) / 100, label: `iOS ${version[1]}.${version[2]}, ${phone.name}`, udid: phone.udid }] : [];
  }).sort((a, b) => a.ios - b.ios);
}
/* SHOTS_IN_LOG=1: in thêm ảnh nhỏ (JPEG, base64) vào log, cho nơi chỉ đọc được log chứ không tải được artifact. */
function screenshot(phone, name) {
  const file = path.join(OUT, `${name}-ios${phone.ios}.png`);
  try {
    execFileSync('xcrun', ['simctl', 'io', phone.udid, 'screenshot', file], { stdio: 'ignore', timeout: 60000 });
    if (!process.env.SHOTS_IN_LOG) return;
    const small = path.join(os.tmpdir(), 'm2m-shot.jpg');
    execFileSync('sips', ['-Z', '1100', '-s', 'format', 'jpeg', '-s', 'formatOptions', '55', file, '--out', small], { stdio: 'ignore' });
    console.log(`::group::Ảnh ${path.basename(file)}\n${fs.readFileSync(small).toString('base64').replace(/.{4000}/g, '$&\n')}\n::endgroup::`);
  } catch (err) { console.log('   không chụp được màn hình:', err.message.split('\n')[0]); }
}

/* Máy ảo vừa khởi động còn bận lập chỉ mục, có khi vài phút Safari mới mở nổi. */
async function openUrl(phone, url, seconds) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    try { simctl('openurl', phone.udid, url); return true; } catch (err) {
      console.log(`    Safari chưa mở được (tải máy ${os.loadavg()[0].toFixed(0)}): ${String(err.stderr || err.message).trim().split('\n').pop().trim()}`);
      if (Date.now() > end) return false;
      await sleep(15000);
    }
  }
}
/* Hệ điều hành trong máy ảo còn chạy hàng trăm việc nền sau khi khởi động: chờ cho lắng bớt rồi mới thử, tối đa `minutes` phút. */
async function settle(minutes) {
  const load = () => os.loadavg()[0];
  const begun = Date.now();
  while (load() > 40 && Date.now() - begun < minutes * 60 * 1000) await sleep(10000);
  console.log(`    tải máy ${load().toFixed(0)}, đã chờ ${Math.round((Date.now() - begun) / 1000)} giây`);
}
async function importTest(phone) {
  reports.length = 0;
  if (!await openUrl(phone, `${SITE}?auto=1`, 60)) return { skipped: 'Safari không mở được trang' };
  const end = Date.now() + 6 * 60 * 1000;
  let last = null;
  while (Date.now() < end && !(last = reports.find((r) => r.kind === 'done' || r.kind === 'failed'))) await sleep(500);
  screenshot(phone, 'nhap-file');
  if (!last) throw new Error('trang không báo kết quả');
  if (last.kind === 'failed') throw new Error(last.message);
  const errors = wordErrors(last.text);
  if (errors > 0.1) throw new Error(`sai ${Math.round(errors * 100)}% số từ: "${last.text}"`);
  if (!(last.nodes >= 3)) throw new Error('không có sơ đồ tư duy');
  if (!last.audio) throw new Error('không lưu bản ghi âm để nghe lại');
  if (last.errors.length) throw new Error(`lỗi trong trang: ${last.errors.join(' | ')}`);
  return `sai ${Math.round(errors * 100)}% số từ, ${last.seconds.toFixed(1)} giây cả tải`;
}

/* ---- ghi trực tiếp qua safaridriver */
async function command(method, route, body) {
  const resp = await fetch(`http://localhost:${DRIVER_PORT}${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(180000) });
  const { value } = await resp.json();
  if (!resp.ok) throw new Error(`${route}: ${value && (value.message || value.error)}`);
  return value;
}
async function liveTest(phone) {
  const child = spawn('safaridriver', ['-p', String(DRIVER_PORT)], { stdio: 'inherit' });
  let session = '';
  try {
    let created;
    try {
      const end = Date.now() + 30000;
      for (;;) {                               // safaridriver bật chậm trên máy CI
        try { await command('GET', '/status'); break; } catch (err) {
          if (Date.now() > end) throw new Error(`safaridriver không trả lời: ${(err.cause && err.cause.code) || err.message}`);
          await sleep(500);
        }
      }
      created = await command('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari', platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceUDID': phone.udid } } });
    } catch (err) { return { skipped: err.message }; }
    session = `/session/${created.sessionId}`;
    const run = (script, ...args) => command('POST', `${session}/execute/sync`, { script, args });
    const until = async (script, seconds, what) => {
      const end = Date.now() + seconds * 1000;
      while (Date.now() < end) { if (await run(`return ${script}`)) return; await sleep(400); }
      screenshot(phone, 'ghi-loi');
      throw new Error(`hết giờ chờ: ${what}; ${await run("return [document.querySelector('#rec-state').textContent, document.querySelector('#toast').textContent, JSON.stringify(M2MAsr.status()), document.visibilityState, (window.__steps || []).join(' > ')].join(' | ')")}`);
    };
    /* Chạm vào một nút cho tới khi trang nhận được: bong bóng giới thiệu của Safari mới có thể nuốt mất cú chạm đầu. */
    const tap = async (id) => {
      await run(`document.querySelector('#${id}').scrollIntoView({ block: 'center' })`);
      await sleep(500);
      const element = Object.values(await command('POST', `${session}/element`, { using: 'css selector', value: `#${id}` }))[0];
      for (let attempt = 1; attempt <= 4; attempt++) {
        await command('POST', `${session}/element/${element}/click`, {}).catch((err) => console.log('    chạm lỗi:', err.message));
        await sleep(1000);
        if (await run(`return window.__steps.includes('click ${id}')`)) return;
      }
      screenshot(phone, `cham-${id}`);
      console.log(`    chạm #${id} không tới được trang, bấm bằng JavaScript`);
      await run(`document.querySelector('#${id}').click()`);
    };
    await command('POST', `${session}/url`, { url: SITE });
    await until("/nhận dạng trên máy/.test(document.querySelector('#badge-whisper').textContent)", 60, 'bộ nhận dạng trong trang');
    /* Micro: mở micro thật của trang trước (trong phiên điều khiển, Safari đưa micro mô phỏng, không hỏi quyền) để trang
       ở đúng trạng thái "đang thu âm" như trên máy thật, rồi thay tiếng bíp của nó bằng bản ghi âm mẫu, đúng nhịp thật. */
    await run(`window.__steps = [];
    const note = (text) => window.__steps.push(text);
    for (const type of ['touchstart', 'click']) document.addEventListener(type, (e) => note(type + ' ' + ((e.target.closest('button') || e.target).id || e.target.tagName)), true);      // chạm trúng chấm tròn trong nút cũng là chạm nút
    const devices = window.__devices = navigator.mediaDevices;     // giữ tham chiếu, kẻo Safari dọn mất bản giả
    const open = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints) => {
      try {
        note('xin micro ' + JSON.stringify(constraints));
        const real = await open({ audio: true });
        note('micro ' + real.getAudioTracks()[0].label);
        const ctx = new AudioContext();
        const source = ctx.createBufferSource();
        const out = ctx.createMediaStreamDestination();
        source.connect(out);
        source.buffer = await ctx.decodeAudioData(await (await fetch('/vi-doc.m4a')).arrayBuffer());
        note('đã giải mã, âm thanh ' + ctx.state);
        await ctx.resume();
        note('âm thanh ' + ctx.state);
        source.onended = () => { window.__spoken = true; };
        source.start();
        window.__keep = [real, ctx, source];
        return out.stream;
      } catch (err) { note('lỗi ' + err); throw err; }
    };`);
    await tap('btn-record');
    await until('window.__spoken', 180, 'phát hết bản ghi âm mẫu');
    await until("document.querySelector('#live-transcript').textContent.trim()", 180, 'hiện chữ lúc đang nói');      // vẫn đang ghi, chưa bấm dừng
    screenshot(phone, 'dang-ghi');
    const live = await run("return document.querySelector('#live-transcript').textContent");
    await tap('btn-stop');
    await until("document.querySelector('#tab-result').classList.contains('active') && document.querySelector('#result-status').hidden && !document.querySelector('#result-body').hidden", 120, 'có kết quả');
    screenshot(phone, 'ghi-xong');
    const text = await run("return document.querySelector('#edit-transcript').value");
    /* Phiên điều khiển là phiên riêng tư, Safari không cho cất Blob: đúng chỗ cần kiểm là vẫn nghe lại được trọn bản ghi. */
    await until("!document.querySelector('#result-audio').hidden", 15, 'có bản ghi âm để nghe lại');
    await run(`window.__audio = null;
      (async () => {
        const audio = document.querySelector('#result-audio');
        const blob = await (await fetch(audio.src)).blob();
        const decoded = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await blob.arrayBuffer());
        window.__audio = { size: blob.size, type: blob.type, decoded: decoded.duration, reported: String(audio.duration) };
      })().catch((err) => { window.__audio = { error: String(err) }; });`);
    await until('window.__audio', 30, 'đọc lại bản ghi âm đã lưu');
    const audio = await run("return Object.assign({ meta: document.querySelector('#result-meta').textContent }, window.__audio)");
    console.log('    các bước:', (await run('return window.__steps')).join(' > '));
    console.log('    chữ lúc đang nói:', live.replace(/\s+/g, ' ').trim());
    console.log('    văn bản:', text.replace(/\s+/g, ' ').trim());
    console.log('    bản ghi âm đã lưu:', JSON.stringify(audio));
    const errors = wordErrors(text);
    if (errors > 0.15) throw new Error(`sai ${Math.round(errors * 100)}% số từ: "${text}"`);
    if (!live.trim()) throw new Error('không hiện chữ lúc đang nói');
    if (!(audio.decoded > 15)) throw new Error('bản ghi âm đã lưu không đủ tiếng');
    return { done: `sai ${Math.round(errors * 100)}% số từ` };
  } finally {
    if (session) await command('DELETE', session).catch(() => {});
    child.kill();
  }
}

fs.mkdirSync(OUT, { recursive: true });
const www = fs.mkdtempSync(path.join(os.tmpdir(), 'm2m-pwa-'));
execFileSync('node', [path.join(ROOT, 'mobile', 'build-web.js'), '--pwa', www], { stdio: 'inherit' });
const page = path.join(www, 'index.html');
/* Máy ảo không có chip đồ họa: riêng việc vẽ nút ghi nhấp nháy và sóng âm đã tốn hơn nửa sức máy lúc ghi, tới mức 17 giây âm
   thanh mẫu phát mất vài phút rồi treo. Trang thử tắt hai thứ đó, phần còn lại y như bản cài. */
const CALM = '<style>*{animation:none!important}#level-meter{display:none!important}</style>';
fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace('</head>', `${CALM}<script src="/driver.js"></script></head>`));
const server = await serve(www);
if (process.argv.includes('--serve')) console.log(`Mở ${SITE}?auto=1`);
else {
  let failed = 0;
  const all = iphones();
  console.log('iPhone giả lập có sẵn:', all.map((phone) => phone.label).join('; ') || 'không có');
  const only = process.argv[process.argv.indexOf('--phone') + 1];
  const picked = only === 'oldest' ? all.slice(0, 1) : only === 'newest' ? all.slice(-1) : all.length > 1 ? [all[0], all[all.length - 1]] : all;
  if (!picked.length) failed = 1;
  for (const phone of picked) {
    console.log(`\n== ${phone.label}`);
    const skip = (name, why) => console.log(`BỎ QUA ${name}: ${why}\n::warning::${phone.label}: chưa thử được "${name}" (${why})`);
    try {
      simctl('boot', phone.udid);
      simctl('bootstatus', phone.udid, '-b');
      const step = async (name, test) => {
        const begun = Date.now();
        try {
          const result = await test(phone);
          if (result && result.skipped) skip(name, result.skipped);
          else console.log(`PASS ${name}: ${(result && result.done) || result} (${Math.round((Date.now() - begun) / 1000)} giây)`);
        } catch (err) { failed++; console.log(`FAIL ${name}: ${err.message}`); screenshot(phone, 'loi'); }
      };
      if (!await openUrl(phone, `http://localhost:${PORT}/san-sang`, 600)) { skip('mọi bước', 'Safari không khởi động được'); continue; }
      await settle(6);
      await step('nhập bản ghi âm m4a', importTest);
      await step('ghi trực tiếp', liveTest);
    } catch (err) { skip('mọi bước', `máy ảo không khởi động được: ${err.message.split('\n')[0]}`); }
    finally { try { simctl('shutdown', phone.udid); } catch (_) { /* đã tắt */ } }
  }
  server.close();
  server.closeAllConnections();
  process.exit(failed ? 1 : 0);
}
