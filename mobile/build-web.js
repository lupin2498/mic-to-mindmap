/* Dựng giao diện web trong app/static thành bản chạy độc lập (không cần máy chủ):
     node build-web.js                 -> mobile/www, cho ứng dụng di động (Capacitor); --out <thư mục> để dựng ra chỗ khác
     node build-web.js --pwa <thư mục>  -> bản cài PWA (mặc định ../docs, nơi GitHub Pages phục vụ)
   - Chuyển đường dẫn /static/... thành tương đối, để chạy được ở gốc (Capacitor) lẫn ở thư mục con (GitHub Pages).
   - Chèn cờ window.M2M_MOBILE trước mọi script: app.js chạy ĐỘC LẬP (nhận dạng giọng nói, tóm tắt, vẽ sơ đồ tư duy
     và lưu dữ liệu ngay trên máy), máy chủ AI chỉ là tùy chọn.
   - Bản PWA có thêm cờ window.M2M_PWA và service worker (sw.js) lưu sẵn toàn bộ ứng dụng để mở được khi không có mạng.
     Ứng dụng Capacitor không có sw.js: ở đó tệp đã nằm sẵn trong gói cài, bộ nhớ đệm chỉ làm chậm việc cập nhật.
   - Thư mục asr/ (bộ nhận dạng giọng nói chạy ngay trong trang) chỉ có ở bản PWA: ứng dụng Capacitor dùng bộ nhận dạng
     của Android/iOS qua plugin. Các tệp nặng của nó (mô hình, onnxruntime) không nằm trong phần service worker lưu sẵn:
     máy nào cần thì asr-worker.js tải về một lần rồi tự lưu. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// M2M_STATIC_DIR: dựng từ một bản sao khác của app/static (bài test dùng, để không phải sửa mã nguồn thật)
const SRC = path.resolve(process.env.M2M_STATIC_DIR || path.join(__dirname, '..', 'app', 'static'));
const args = process.argv.slice(2);
const pwaAt = args.indexOf('--pwa');
const PWA = pwaAt >= 0;
const outAt = args.indexOf('--out');
// tệp nặng của bộ nhận dạng trong trang: asr-worker.js tự tải và tự lưu
const HEAVY = /^asr\/(model\/|ort\/.*\.wasm$)/;
const OUT = PWA
  ? path.resolve(args[pwaAt + 1] && !args[pwaAt + 1].startsWith('--') ? args[pwaAt + 1] : path.join(__dirname, '..', 'docs'))
  : path.resolve(outAt >= 0 && args[outAt + 1] ? args[outAt + 1] : path.join(__dirname, 'www'));

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from).sort()) {
    const source = path.join(from, name);
    const target = path.join(to, name);
    if (fs.statSync(source).isDirectory()) copyDir(source, target);
    else fs.copyFileSync(source, target);
  }
}

/* Mọi tệp trong thư mục (đường dẫn tương đối, dấu /), sắp xếp để kết quả không phụ thuộc máy. */
function listFiles(dir, prefix = '') {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (fs.statSync(full).isDirectory()) out.push(...listFiles(full, rel));
    else out.push(rel);
  }
  return out;
}

/* Bỏ các dòng chú thích (chiếm khoảng một phần tám dung lượng tải lần đầu). Chỉ bỏ chú thích đứng riêng trên dòng của nó; chú thích
   sau mã giữ nguyên. Dòng nằm giữa một chuỗi `...` nhiều dòng thì không phải chú thích: thà dừng lại còn hơn dựng ra bản hỏng. */
function withoutComments(code, name) {
  const kept = [];
  let block = false;
  let ticks = 0;
  for (const line of code.split('\n')) {
    const text = line.trim();
    if (block) {
      block = !text.endsWith('*/');
      if (!block || !text.includes('*/')) continue;
      throw new Error(`${name}: có mã đứng sau dấu đóng chú thích: ${text}`);
    }
    if (text.startsWith('//') || text.startsWith('/*')) {
      if (ticks % 2) throw new Error(`${name}: dòng giống chú thích nằm trong chuỗi nhiều dòng: ${text}`);
      if (text.startsWith('//')) continue;
      block = !text.endsWith('*/');
      if (!block || !text.includes('*/')) continue;
      throw new Error(`${name}: có mã đứng sau dấu đóng chú thích: ${text}`);
    }
    ticks += (line.match(/`/g) || []).length;
    kept.push(line);
  }
  if (block) throw new Error(`${name}: chú thích không có dấu đóng`);
  return kept.join('\n');
}

fs.rmSync(OUT, { recursive: true, force: true });
copyDir(SRC, OUT);
for (const name of PWA ? listFiles(OUT) : []) {   // ứng dụng Capacitor đã có sẵn tệp trong máy, khỏi bớt
  if (!name.endsWith('.js') || name.startsWith('asr/ort/')) continue;   // onnxruntime là mã của người khác: giữ nguyên cả lời ghi bản quyền
  const file = path.join(OUT, name);
  fs.writeFileSync(file, withoutComments(fs.readFileSync(file, 'utf8'), name));
}

// index.html: đường dẫn tương đối + cờ chạy độc lập
const indexPath = path.join(OUT, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');
if (!PWA) {
  fs.rmSync(path.join(OUT, 'asr'), { recursive: true, force: true });
  html = html.replace(/ *<script src="\/static\/asr\/[^"]+"><\/script>\n/g, '');
}
html = html.replace(/(href|src)="\/static\//g, '$1="./');
const first = html.indexOf('<script src="./');
if (first < 0) throw new Error('index.html không còn thẻ <script src="/static/...">: không biết chèn cờ M2M_MOBILE vào đâu');
const flags = PWA ? 'window.M2M_MOBILE = true; window.M2M_PWA = true;' : 'window.M2M_MOBILE = true;';
html = html.slice(0, first) + `<script>${flags}</script>\n  ` + html.slice(first);
fs.writeFileSync(indexPath, html);

// manifest.json: trên máy chủ ứng dụng nằm ở "/" và tệp ở "/static/"; bản dựng thì mọi thứ nằm cạnh index.html
const manifestPath = path.join(OUT, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
manifest.id = './';
manifest.start_url = './';
manifest.scope = './';
manifest.icons = manifest.icons.map((icon) => Object.assign({}, icon, { src: icon.src.replace(/^\/static\//, '') }));
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

if (PWA) {
  // GitHub Pages: không cho Jekyll xử lý (nó bỏ qua tệp/thư mục bắt đầu bằng "_")
  fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
  const files = listFiles(OUT).filter((name) => name !== '.nojekyll');
  const hash = crypto.createHash('sha256');
  for (const name of files) {
    hash.update(name);
    hash.update('\0');
    hash.update(fs.readFileSync(path.join(OUT, name)));
  }
  const version = hash.digest('hex').slice(0, 12);
  const precache = ['./', ...files.filter((name) => !HEAVY.test(name))];
  fs.writeFileSync(path.join(OUT, 'sw.js'), `/* Service worker của bản cài PWA Mic to Mindmap (tạo bởi mobile/build-web.js --pwa, đừng sửa tay).
   Lưu sẵn toàn bộ ứng dụng khi cài, nên mở được và dùng được khi không có mạng. Mỗi bản dựng có VERSION riêng: lần mở
   ứng dụng có mạng sau đó trình duyệt thấy sw.js đổi, tải bản mới về, xóa bản cũ. */
const VERSION = '${version}';
const CACHE = 'm2m-' + VERSION;
const FILES = ${JSON.stringify(precache, null, 2)};
const SCOPE = new URL('./', self.location).pathname;
const HEAVY = ${HEAVY};

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith('m2m-') && key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // máy chủ AI (nếu người dùng nối) và mọi địa chỉ khác: đi thẳng ra mạng
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;
  // mô hình nhận dạng giọng nói: asr-worker.js tự tải và tự lưu
  if (HEAVY.test(url.pathname.slice(SCOPE.length))) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // trang chính và tệp của ứng dụng luôn lấy từ bản đã lưu, để giao diện và mã cùng một phiên bản
    const hit = request.mode === 'navigate'
      ? (await cache.match('./')) || (await cache.match('index.html'))
      : await cache.match(request, { ignoreSearch: true });
    return hit || fetch(request);
  })());
});
`);
}
console.log(`Đã tạo ${OUT} từ ${SRC}${PWA ? ' (bản cài PWA)' : ''}`);
