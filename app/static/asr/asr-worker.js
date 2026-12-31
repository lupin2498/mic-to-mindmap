/* Web Worker chạy bộ nhận dạng giọng nói ngay trên máy: tải mô hình (một lần, lưu lại trong máy), nhận âm thanh từ
   trang, trả về văn bản. Trang nói chuyện với worker qua asr.js; phần tính toán nằm ở asr-core.js và ../sentences.js.

   Trang -> worker:  check | prepare | open {id, kind: 'live' | 'file'} | audio {id, samples, rate} | pause {id} | end {id} | cancel {id}
   Worker -> trang:  model {downloaded, bytes, language} | load {phase, loaded, total} | ready | load-error {code, message}
                     final {id, text, gap} | partial {id, text} | progress {id, seconds, waiting} | done {id, seconds} | error {id, message} */
'use strict';
importScripts('asr-core.js', '../sentences.js');
const core = self.M2MAsrCore;
const BASE = new URL('./', self.location.href).href;
const CACHE_PREFIX = 'm2masr-';           // service worker của ứng dụng không đụng tới các kho có tiền tố này
const PART_BYTES = 8 * 1024 * 1024;      // tải mô hình theo khúc 8 MB: mạng chập chờn thì chỉ tải lại khúc dở
const DOWNLOAD_TRIES = 4;
const TAIL_SECONDS = 0.3;                // im lặng thêm vào cuối đoạn để từ cuối không bị cụt
const INTERIM_SECONDS = 1.2;             // có thêm chừng này âm thanh thì cập nhật chữ tạm

let manifest = null;
let engine = null;                       // {encoder, decoder, joiner, tokenizer, ...}
let loading = null;
const jobs = [];                         // việc đang mở, theo thứ tự

function fail(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
}
const pauseTick = () => new Promise((resolve) => { setTimeout(resolve, 0); });

// ------------------------------------------------------------------- mô hình
async function readManifest() {
  if (manifest) return manifest;
  const resp = await fetch(`${BASE}model.json`);
  if (!resp.ok) throw fail('model-download', `model.json: ${resp.status}`);
  manifest = await resp.json();
  manifest.bytes = Object.values(manifest.files).reduce((sum, file) => sum + file.bytes, 0);
  return manifest;
}
/* Kho lưu mô hình trên máy. Trình duyệt chặn (chế độ riêng tư) thì trả null: vẫn chạy, chỉ là lần sau phải tải lại. */
async function openStore() {
  try { return await caches.open(CACHE_PREFIX + (await readManifest()).id); } catch (_) { return null; }
}
function partKeys(file) {
  const url = new URL(file.url, BASE).href;
  const keys = [];
  for (let from = 0; from < file.bytes; from += PART_BYTES) keys.push({ url, from, to: Math.min(file.bytes, from + PART_BYTES), key: `${url}?part=${from}` });
  return keys;
}
async function isDownloaded() {
  const model = await readManifest();
  const store = await openStore();
  if (!store) return false;
  const saved = new Set((await store.keys()).map((request) => request.url));
  return Object.values(model.files).every((file) => partKeys(file).every((part) => saved.has(part.key)));
}
async function downloadPart(part, whole, onBytes) {
  const partial = part.from > 0 || part.to < whole;
  const resp = await fetch(part.url, partial ? { headers: { Range: `bytes=${part.from}-${part.to - 1}` } } : undefined);
  if (!resp.ok) throw fail('model-download', `${resp.status} ${resp.statusText}`);
  // máy chủ không hỗ trợ tải theo khúc thì trả cả file: bỏ phần trước khúc cần lấy
  let skip = partial && resp.status !== 206 ? part.from : 0;
  const out = new Uint8Array(part.to - part.from);
  let filled = 0;
  const reader = resp.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    let bytes = value;
    if (skip) {
      const drop = Math.min(skip, bytes.length);
      skip -= drop;
      bytes = bytes.subarray(drop);
    }
    const take = Math.min(bytes.length, out.length - filled);
    out.set(bytes.subarray(0, take), filled);
    filled += take;
    onBytes(filled);
    if (filled === out.length) { reader.cancel().catch(() => {}); break; }
  }
  if (filled !== out.length) throw fail('model-download', 'mất kết nối khi đang tải');
  return out;
}
async function sha256(bytes) {
  if (!self.crypto || !self.crypto.subtle) return null;
  const digest = new Uint8Array(await self.crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}
/* Lấy một file của mô hình: khúc nào đã lưu trên máy thì dùng, khúc nào thiếu thì tải rồi lưu lại. */
async function loadParts(file, store, onBytes) {
  const data = new Uint8Array(file.bytes);
  const parts = partKeys(file);
  for (const part of parts) {
    const saved = store && await store.match(part.key);
    if (saved) {
      const bytes = new Uint8Array(await saved.arrayBuffer());
      if (bytes.length === part.to - part.from) { data.set(bytes, part.from); onBytes(part.to, true); continue; }
    }
    for (let attempt = 1; ; attempt++) {
      onBytes(part.from, false);           // báo là đang tải ngay cả khi mạng chưa trả byte nào
      try {
        const bytes = await downloadPart(part, file.bytes, (n) => onBytes(part.from + n, false));
        data.set(bytes, part.from);
        // hết chỗ lưu: vẫn chạy bằng bản trong bộ nhớ
        if (store) await store.put(part.key, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } })).catch(() => {});
        break;
      } catch (err) {
        if (attempt >= DOWNLOAD_TRIES) throw fail('model-download', err && err.message);
        await new Promise((resolve) => { setTimeout(resolve, 700 * attempt * attempt); });
      }
    }
  }
  return data;
}
async function loadFile(file, store, onBytes) {
  for (let attempt = 1; ; attempt++) {
    const data = await loadParts(file, store, onBytes);
    const sum = await sha256(data);
    if (!sum || sum === file.sha256) return data;
    // hỏng (bản lưu cũ, máy chủ trả nhầm khúc): bỏ hết rồi tải lại một lần nữa
    if (store) await Promise.all(partKeys(file).map((part) => store.delete(part.key)));
    if (attempt >= 2) throw fail('model-download', 'file tải về bị hỏng');
  }
}
/* Đã có bản mới chạy được: xóa mô hình của phiên bản cũ. */
async function dropOldStores() {
  try {
    const current = CACHE_PREFIX + (await readManifest()).id;
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== current).map((name) => caches.delete(name)));
  } catch (_) { /* không có kho lưu */ }
}
/* onnxruntime xin dành sẵn 4 GB địa chỉ cho bộ nhớ dùng chung; iPhone từ chối mức đó. Mô hình này cần chưa tới 1 GB. */
function limitMemory() {
  const Real = WebAssembly.Memory;
  if (Real.m2mLimited) return;
  function Limited(descriptor) {
    if (!descriptor.shared || !(descriptor.maximum > 16384)) return new Real(descriptor);
    let last = null;
    for (const maximum of [16384, 12288, 8192]) {        // trang 64 KB: 1 GB, 768 MB, 512 MB
      try { return new Real(Object.assign({}, descriptor, { maximum })); } catch (err) { last = err; }
    }
    throw last;
  }
  Limited.prototype = Real.prototype;
  Limited.m2mLimited = true;
  WebAssembly.Memory = Limited;
}
async function load() {
  const model = await readManifest();
  const store = await openStore();
  const report = (phase, loaded) => postMessage({ type: 'load', phase, loaded, total: model.bytes });
  const data = {};
  let before = 0, downloading = false, lastPost = 0;
  for (const [role, file] of Object.entries(model.files)) {
    data[role] = await loadFile(file, store, (n, saved) => {
      if (!saved) downloading = true;
      const now = Date.now();
      if (downloading && (now - lastPost > 150 || before + n >= model.bytes)) { lastPost = now; report('download', before + n); }
    });
    before += file.bytes;
  }
  report('start', model.bytes);
  limitMemory();
  importScripts('ort/ort.wasm.min.js');
  self.ort.env.wasm.numThreads = 1;        // nhiều luồng cần trang "cross-origin isolated", GitHub Pages không có
  self.ort.env.wasm.wasmPaths = `${BASE}ort/`;
  self.ort.env.wasm.wasmBinary = data.runtime;
  self.ort.env.logLevel = 'error';
  const options = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  const sessions = {};
  for (const role of ['encoder', 'decoder', 'joiner']) {
    sessions[role] = await self.ort.InferenceSession.create(data[role], options);
    data[role] = null;
  }
  self.ort.env.wasm.wasmBinary = undefined;
  const tokenizer = new core.Tokenizer(new TextDecoder().decode(data.tokens));
  dropOldStores();
  return Object.assign(sessions, { tokenizer, contextSize: model.contextSize || 2 });
}
function prepare() {
  if (engine) return Promise.resolve(engine);
  if (!loading) {
    loading = load().then((result) => {
      engine = result;
      loading = null;
      postMessage({ type: 'ready' });
      return result;
    }, (err) => {
      loading = null;
      const code = err && err.code ? err.code : 'model-start';
      postMessage({ type: 'load-error', code, message: String((err && err.message) || err) });
      throw fail(code, err && err.message);
    });
  }
  return loading;
}

// ---------------------------------------------------------------- nhận dạng một đoạn
async function recognize(samples) {
  const { ort } = self;
  const { encoder, decoder, joiner, tokenizer, contextSize } = engine;
  const padded = new Float32Array(samples.length + Math.round(TAIL_SECONDS * core.RATE));
  padded.set(samples);
  const { data, frames } = core.fbank(padded);
  if (frames < 12) return [];
  const encoded = await encoder.run({
    [encoder.inputNames[0]]: new ort.Tensor('float32', data, [1, frames, core.MELS]),
    [encoder.inputNames[1]]: new ort.Tensor('int64', BigInt64Array.from([BigInt(frames)]), [1]),
  });
  const out = encoded[encoder.outputNames[0]];
  const count = Math.min(out.dims[1], Number(encoded[encoder.outputNames[1]].data[0]));
  const dim = out.dims[2];
  const tokens = await core.decodeGreedy(out.data, count, dim, {
    async decoder(context) {
      const feeds = { [decoder.inputNames[0]]: new ort.Tensor('int64', BigInt64Array.from(context, (v) => BigInt(v)), [1, contextSize]) };
      return (await decoder.run(feeds))[decoder.outputNames[0]];
    },
    async joiner(frame, predicted) {
      const feeds = { [joiner.inputNames[0]]: new ort.Tensor('float32', frame, [1, dim]), [joiner.inputNames[1]]: predicted };
      return (await joiner.run(feeds))[joiner.outputNames[0]].data;
    },
  }, { contextSize, unk: tokenizer.unk });
  return tokenizer.words(tokens);
}

// -------------------------------------------------------------------- việc đang mở
function openJob(id, kind) {
  const job = {
    id, kind, segmenter: new core.Segmenter(), resampler: null, rate: 0, queue: [], ended: false, cancelled: false,
    received: 0, finished: 0, interimAt: 0, interimCost: 0, shown: '',
  };
  job.sentences = new self.M2MSentences((text, gap) => postMessage({ type: 'final', id, text, gap }));
  jobs.push(job);
}
function enqueue(job, segments) {
  // giữ dạng 16 bit: đang chờ tải mô hình mà người dùng nói cả tiếng thì cũng chỉ tốn khoảng 115 MB
  for (const segment of segments) job.queue.push(Object.assign({}, segment, { samples: core.toInt16(segment.samples) }));
}
function feed(job, samples, rate) {
  if (job.rate !== rate) {
    if (job.resampler) enqueue(job, job.segmenter.push(job.resampler.flush()));
    job.resampler = new core.Resampler(rate);
    job.rate = rate;
  }
  job.received += samples.length / rate;
  enqueue(job, job.segmenter.push(job.resampler.push(samples)));
}
function closeSegment(job) {
  if (job.resampler) enqueue(job, job.segmenter.push(job.resampler.flush()));
  job.resampler = null;
  job.rate = 0;
  enqueue(job, job.segmenter.flush());
  job.interimAt = job.received;
}
function showPartial(job, text) {
  if (text === job.shown) return;
  job.shown = text;
  postMessage({ type: 'partial', id: job.id, text });
}
function report(job) {
  const waiting = job.queue.reduce((sum, item) => sum + item.samples.length / core.RATE, 0);
  // với file: phần chưa thành đoạn (đang mở) coi như chưa xử lý
  postMessage({ type: 'progress', id: job.id, seconds: job.finished, waiting, received: job.received });
}
let pumping = false;
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (jobs.length) {
      const job = jobs[0];
      if (job.cancelled) { jobs.shift(); postMessage({ type: 'done', id: job.id, seconds: job.finished }); continue; }
      if (!engine) {
        if (!job.queue.length && !job.ended) break;       // chưa có gì để nhận dạng: đợi thêm âm thanh
        await prepare();
        continue;
      }
      const item = job.queue.shift();
      if (item) {
        const words = core.settleWords(await recognize(core.toFloat32(item.samples)), item.rests);
        if (job.cancelled) continue;
        job.finished = item.start + item.samples.length / core.RATE;
        // đoạn được cắt ở giữa quãng ngừng: nửa sau của quãng ngừng cũng chưa có từ nào
        job.sentences.add(words, item.start, job.finished + item.pause / 2);
        job.interimAt = Math.max(job.interimAt, job.finished);
        showPartial(job, job.sentences.pending());
        report(job);
      } else if (job.ended) {
        job.sentences.end();
        showPartial(job, '');
        jobs.shift();
        postMessage({ type: 'done', id: job.id, seconds: job.received });
        continue;
      } else if (job.kind === 'live' && job.received - job.interimAt >= Math.max(INTERIM_SECONDS, 2.5 * job.interimCost)) {
        // chữ tạm: nhận dạng phần đang nói dở. Máy chậm thì tự giãn nhịp ra để không chiếm hết bộ xử lý
        job.interimAt = job.received;
        const open = job.segmenter.open();
        if (open) {
          const begun = Date.now();
          const words = await recognize(open.samples);
          job.interimCost = (Date.now() - begun) / 1000;
          if (!job.cancelled && !job.queue.length) showPartial(job, [job.sentences.pending(), ...words.map((word) => word.text)].filter(Boolean).join(' '));
        }
      } else break;
      await pauseTick();                                   // cho âm thanh mới và lệnh hủy chen vào
    }
  } catch (err) {
    // không nạp được mô hình hoặc hết bộ nhớ giữa chừng: báo cho mọi việc đang mở
    for (const job of jobs.splice(0)) postMessage({ type: 'error', id: job.id, code: err.code || 'unknown', message: String(err.message || err) });
  } finally {
    pumping = false;
  }
}

self.onmessage = (event) => {
  const message = event.data;
  const job = jobs.find((item) => item.id === message.id);
  switch (message.type) {
    case 'check':
      Promise.all([readManifest(), isDownloaded()]).then(([model, downloaded]) => {
        postMessage({ type: 'model', downloaded, bytes: model.bytes, language: model.language });
      }, (err) => postMessage({ type: 'model', downloaded: false, bytes: 0, error: String(err && err.message) }));
      break;
    case 'prepare': prepare().catch(() => {}); break;
    case 'open': openJob(message.id, message.kind); prepare().catch(() => {}); break;
    case 'audio': if (job && !job.ended) { feed(job, message.samples, message.rate); pump(); } break;
    case 'pause': if (job) { closeSegment(job); pump(); } break;
    case 'end': if (job && !job.ended) { closeSegment(job); job.ended = true; pump(); } break;
    case 'cancel': if (job) { job.cancelled = true; job.queue = []; pump(); } break;
    default:
  }
};
