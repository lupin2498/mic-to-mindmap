/* Service worker của bản cài PWA Mic to Mindmap (tạo bởi mobile/build-web.js --pwa, đừng sửa tay).
   Lưu sẵn toàn bộ ứng dụng khi cài, nên mở được và dùng được khi không có mạng. Mỗi bản dựng có VERSION riêng: lần mở
   ứng dụng có mạng sau đó trình duyệt thấy sw.js đổi, tải bản mới về, xóa bản cũ. */
const VERSION = 'b3b8d4546bba';
const CACHE = 'm2m-' + VERSION;
const FILES = [
  "./",
  "app.js",
  "asr/asr-core.js",
  "asr/asr-worker.js",
  "asr/asr.js",
  "asr/audio-file.js",
  "asr/capture-worklet.js",
  "asr/model.json",
  "asr/ort/LICENSE.txt",
  "asr/ort/ort-wasm-simd-threaded.mjs",
  "asr/ort/ort.wasm.min.js",
  "engine-data.js",
  "engine.js",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "icons/icon.svg",
  "index.html",
  "local.js",
  "manifest.json",
  "mindmap.js",
  "sentences.js",
  "speech.js",
  "style.css"
];
const SCOPE = new URL('./', self.location).pathname;
const HEAVY = /^asr\/(model\/|ort\/.*\.wasm$)/;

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
