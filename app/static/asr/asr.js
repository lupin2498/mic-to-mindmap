/* Nhận dạng giọng nói CHẠY NGAY TRÊN MÁY trong trình duyệt: không dùng dịch vụ của Apple/Google, không gửi âm thanh đi
   đâu, sau lần tải đầu thì không cần mạng. Dành cho nơi dịch vụ có sẵn không dùng được, trước hết là iPhone: Safari
   không cho ứng dụng cài ở màn hình chính dùng nhận dạng giọng nói, và không trình duyệt nào trên iPhone nhận dạng được
   từ file ghi âm.

   File này là mặt tiền cho speech.js; việc nặng nằm trong Web Worker (asr-worker.js).
     M2MAsr.supported(lang)                 máy và ngôn ngữ này dùng được không
     M2MAsr.status()                        {downloaded, bytes, phase: 'idle'|'download'|'start'|'ready'|'error', loaded, total}
     M2MAsr.onStatus(fn)                    báo khi trạng thái đổi
     M2MAsr.prepare()                       tải (nếu chưa có) và nạp mô hình
     M2MAsr.createLive(opts)                phiên nghe micro, cùng giao diện với các phiên trong speech.js
     M2MAsr.transcribeFile(file, opts)      chuyển file ghi âm có sẵn thành văn bản */
(function (root) {
  'use strict';
  const doc = root.document;
  const BASE = doc && doc.currentScript && doc.currentScript.src ? new URL('./', doc.currentScript.src).href : '';
  const IDLE_MS = 3 * 60 * 1000;           // không dùng tới sau chừng này thì trả lại bộ nhớ của mô hình
  const FILE_BUFFER_SECONDS = 150;         // giải mã file đi trước phần đã nhận dạng nhiều nhất chừng này
  // micro cho bộ nhận dạng: để nguyên tiếng, bộ khử vọng của điện thoại làm mất tiếng người ngồi xa
  const MICROPHONE = { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } };

  let worker = null;
  let idleTimer = null;
  let nextId = 1;
  const jobs = new Map();                  // id -> {onFinal, onPartial, onProgress, resolve, reject}
  const listeners = [];
  const state = { downloaded: null, bytes: 0, language: 'vi', phase: 'idle', loaded: 0, total: 0, error: null };
  let waiters = [];                        // đang chờ prepare()

  // ----------------------------------------------------------------- máy dùng được không
  let capable = null;
  /* Cần WebAssembly có SIMD và luồng (Safari 16.4, Chrome 91 trở lên) cùng Web Worker. */
  function deviceCapable() {
    if (capable !== null) return capable;
    capable = false;
    try {
      const simd = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11);
      const atomics = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 5, 4, 1, 3, 1, 1, 10, 11, 1, 9, 0, 65, 0, 254, 16, 2, 0, 26, 11);
      capable = !!(BASE && root.M2M_PWA && root.Worker && root.WebAssembly && typeof root.BigInt64Array !== 'undefined'
        && (root.OfflineAudioContext || root.webkitOfflineAudioContext)
        && root.WebAssembly.validate(simd) && root.WebAssembly.validate(atomics));
    } catch (_) { capable = false; }
    return capable;
  }
  function supported(lang) {
    return deviceCapable() && String(lang || state.language).toLowerCase().indexOf(state.language) === 0;
  }

  // ------------------------------------------------------------------------- worker
  function notify() {
    for (const fn of listeners) { try { fn(status()); } catch (err) { if (root.console) root.console.error(err); } }
  }
  function status() { return Object.assign({}, state); }
  function codedError(code, message) {
    const error = new Error(message || code);
    error.code = code;
    return error;
  }
  function settle(error) {
    const list = waiters;
    waiters = [];
    for (const waiter of list) { if (error) waiter.reject(error); else waiter.resolve(); }
  }
  function post(message, transfer) {
    if (!worker) {
      worker = new root.Worker(`${BASE}asr-worker.js`);
      worker.onmessage = receive;
      worker.onerror = (event) => {
        if (event && event.preventDefault) event.preventDefault();
        crash(codedError('model-start', event && event.message));
      };
    }
    clearTimeout(idleTimer);
    worker.postMessage(message, transfer || []);
    if (!jobs.size) idleTimer = setTimeout(release, IDLE_MS);
  }
  /* Worker chết (hết bộ nhớ, tệp hỏng): báo cho mọi việc đang chờ, lần sau dựng worker mới. */
  function crash(error) {
    stopWorker();
    state.phase = 'error';
    state.error = error;
    const open = Array.from(jobs.values());
    jobs.clear();
    for (const job of open) job.reject(error);
    settle(error);
    notify();
  }
  function stopWorker() {
    clearTimeout(idleTimer);
    if (worker) { worker.onmessage = null; worker.onerror = null; worker.terminate(); worker = null; }
  }
  function release() {
    if (jobs.size || waiters.length) return;
    stopWorker();
    state.phase = 'idle';
    notify();
  }
  function receive(event) {
    const message = event.data;
    const job = jobs.get(message.id);
    switch (message.type) {
      case 'model':
        state.downloaded = message.downloaded;
        if (message.bytes) state.bytes = message.bytes;
        if (message.language) state.language = message.language;
        notify();
        break;
      case 'load':
        state.phase = message.phase;
        state.loaded = message.loaded;
        state.total = message.total;
        state.error = null;
        if (message.phase === 'start') state.downloaded = true;
        notify();
        break;
      case 'ready':
        state.phase = 'ready';
        state.downloaded = true;
        settle(null);
        notify();
        break;
      case 'load-error':
        state.phase = 'error';
        state.error = codedError(message.code, message.message);
        settle(state.error);
        notify();
        break;
      case 'final': if (job) job.onFinal(message.text, message.gap); break;
      case 'partial': if (job) job.onPartial(message.text); break;
      case 'progress': if (job) job.onProgress(message); break;
      case 'done': if (job) { finish(message.id); job.resolve(message); } break;
      case 'error': if (job) { finish(message.id); job.reject(codedError(message.code, message.message)); } break;
      default:
    }
  }
  function finish(id) {
    jobs.delete(id);
    clearTimeout(idleTimer);
    if (!jobs.size) idleTimer = setTimeout(release, IDLE_MS);
  }
  function check() {
    if (deviceCapable()) post({ type: 'check' });
  }
  function prepare() {
    if (state.phase === 'ready') return Promise.resolve();
    return new Promise((resolve, reject) => {
      waiters.push({ resolve, reject });
      post({ type: 'prepare' });
    });
  }
  /* Mở một việc nhận dạng. done: promise kết thúc khi mọi âm thanh đã gửi được nhận dạng xong. */
  function openJob(kind, handlers) {
    const id = nextId++;
    const job = Object.assign({ onFinal() {}, onPartial() {}, onProgress() {} }, handlers);
    const done = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    jobs.set(id, job);
    post({ type: 'open', id, kind });
    return {
      done,
      audio(samples, rate) { post({ type: 'audio', id, samples, rate }, [samples.buffer]); },
      pause() { post({ type: 'pause', id }); },
      end() { post({ type: 'end', id }); },
      /* Có hiệu lực ngay, không chờ worker làm xong việc đang dở. */
      cancel() {
        if (!jobs.has(id)) return;
        post({ type: 'cancel', id });
        finish(id);
        job.reject(codedError('cancelled'));
        // đang tải mô hình chỉ để làm việc này: thôi tải luôn (khúc đã tải vẫn được giữ, lần sau tải tiếp)
        if (state.phase === 'download') release();
      },
    };
  }

  // -------------------------------------------------------------------- nghe micro
  /* opts: {stream (bỏ trống thì tự mở micro), onPartial, onFinal, onState, onError}. Âm thanh được giữ lại từ lúc bấm
     ghi: mô hình còn đang tải thì chữ hiện ra muộn hơn chứ không mất. stop() xong khi phần đã nói được nhận dạng hết. */
  function createLive(options) {
    const opts = options || {};
    const call = (fn, ...args) => { if (typeof fn === 'function') fn(...args); };
    let stream = null, own = false, ctx = null, source = null, node = null, job = null;
    let active = false, closed = false, waiting = 0;

    function feed(samples) {
      if (active && job) job.audio(samples, ctx.sampleRate);
    }
    async function listen() {
      const Ctx = root.AudioContext || root.webkitAudioContext;
      ctx = new Ctx();
      source = ctx.createMediaStreamSource(stream);
      if (ctx.audioWorklet && root.AudioWorkletNode) {
        try {
          await ctx.audioWorklet.addModule(`${BASE}capture-worklet.js`);
          node = new root.AudioWorkletNode(ctx, 'm2m-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
          node.port.onmessage = (event) => feed(event.data);
        } catch (_) { node = null; }
      }
      if (!node) {
        node = ctx.createScriptProcessor(4096, 1, 1);
        node.onaudioprocess = (event) => feed(event.inputBuffer.getChannelData(0).slice());
      }
      source.connect(node);
      node.connect(ctx.destination);            // nút không phát ra gì, nhưng phải nối thì trình duyệt mới chạy nó
      wake();
      ctx.onstatechange = wake;
      if (doc) doc.addEventListener('visibilitychange', wake);
    }
    /* iPhone ngắt âm thanh khi có cuộc gọi hoặc ứng dụng bị ẩn: quay lại là chạy tiếp. */
    function wake() {
      if (closed || !ctx || ctx.state === 'running' || ctx.state === 'closed') return;
      if (!doc || doc.visibilityState !== 'hidden') ctx.resume().catch(() => {});
    }
    function unlisten() {
      closed = true;
      if (doc) doc.removeEventListener('visibilitychange', wake);
      if (node) { node.disconnect(); if (node.port) node.port.onmessage = null; node.onaudioprocess = null; node = null; }
      if (source) { source.disconnect(); source = null; }
      if (ctx) { ctx.onstatechange = null; ctx.close().catch(() => {}); ctx = null; }
      if (stream && own) stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    function watchTrack() {
      const track = stream.getAudioTracks()[0];
      if (!track) return;
      track.addEventListener('mute', () => { if (active) call(opts.onState, { listening: false, reason: 'background' }); });
      track.addEventListener('unmute', () => { if (active) { wake(); call(opts.onState, { listening: true, reason: '' }); } });
      if (own) track.addEventListener('ended', () => { if (active) lost(codedError('audio')); });
    }
    function lost(error) {
      if (closed) return;
      active = false;
      unlisten();
      call(opts.onError, { code: error.code || 'unknown', detail: error.message, fatal: true });
    }
    return {
      provider: 'local',
      async start() {
        if (active) return;
        if (opts.stream) stream = opts.stream;
        else {
          try {
            stream = await root.navigator.mediaDevices.getUserMedia(MICROPHONE);
            own = true;
          } catch (err) {
            throw codedError(err && (err.name === 'NotAllowedError' || err.name === 'SecurityError') ? 'permission' : 'audio', err && err.message);
          }
        }
        active = true;
        job = openJob('live', {
          onFinal: (text, gap) => call(opts.onFinal, text, gap),
          onPartial: (text) => call(opts.onPartial, text),
          onProgress: (progress) => { waiting = progress.waiting; call(opts.onProgress, progress); },
        });
        job.done.catch((error) => { job = null; if (error.code !== 'cancelled') lost(error); });
        try {
          await listen();
        } catch (err) {
          active = false;
          if (job) job.cancel();
          unlisten();
          throw codedError('audio', err && err.message);
        }
        watchTrack();
        call(opts.onState, { listening: true, reason: '' });
      },
      pause() {
        active = false;
        if (job) job.pause();
        return Promise.resolve();
      },
      resume() {
        if (closed) return Promise.reject(codedError('audio'));
        active = true;
        wake();
        return Promise.resolve();
      },
      stop() {
        active = false;
        unlisten();
        if (!job) return Promise.resolve();
        const done = job.done.then(() => undefined, () => undefined);    // lỗi thì trạng thái của mô hình đã nói rõ
        job.end();
        return done;
      },
      /* Bỏ phần chưa nhận dạng xong. */
      cancel() {
        active = false;
        unlisten();
        if (job) job.cancel();
      },
      waiting() { return waiting; },
      isActive() { return active; },
    };
  }

  // ------------------------------------------------------------- file ghi âm có sẵn
  function transcribeFile(file, options) {
    const opts = options || {};
    const call = (fn, ...args) => { if (typeof fn === 'function') fn(...args); };
    const segments = [];
    let cancelled = false, job = null, duration = 0, sent = 0, heard = 0, abort = null;
    let room = null;                       // đang chờ nhận dạng bớt rồi mới giải mã tiếp
    const progress = () => call(opts.onProgress, { phase: 'recognize', value: duration ? Math.min(1, heard / duration) : 0, current: heard, duration });
    const loading = (now) => {
      if (cancelled || heard) return;
      if (now.phase === 'download') call(opts.onProgress, { phase: 'download', value: now.total ? now.loaded / now.total : 0, loaded: now.loaded, total: now.total });
      else if (now.phase === 'start') call(opts.onProgress, { phase: 'start', value: 0 });
    };
    listeners.push(loading);
    const aborted = new Promise((_, reject) => { abort = () => reject(codedError('cancelled')); });
    const work = (async () => {
      const audio = await root.M2MAudioFile.open(file);
      duration = audio.duration || 0;
      if (cancelled) throw codedError('cancelled');
      job = openJob('file', {
        onFinal: (text, gap) => { segments.push(text); call(opts.onFinal, text, gap); },
        onPartial: (text) => call(opts.onPartial, text),
        onProgress: (message) => {
          heard = message.seconds;
          progress();
          if (room && sent - heard < FILE_BUFFER_SECONDS) { const go = room; room = null; go(); }
        },
      });
      let failure = null;
      job.done.catch((err) => { failure = err; if (room) { const go = room; room = null; go(); } });
      for await (const { samples, rate } of audio.chunks()) {
        if (cancelled) throw codedError('cancelled');
        if (failure) throw failure;
        duration = Math.max(duration, audio.duration || 0);
        // chia nhỏ để worker xen được lệnh hủy và báo tiến độ đều
        const step = 10 * rate;
        for (let at = 0; at < samples.length; at += step) job.audio(samples.slice(at, at + step), rate);
        sent += samples.length / rate;
        if (sent - heard >= FILE_BUFFER_SECONDS) await new Promise((resolve) => { room = resolve; });
      }
      if (cancelled) throw codedError('cancelled');
      if (failure) throw failure;
      if (!duration) duration = sent;
      job.end();
      await job.done;
      if (cancelled) throw codedError('cancelled');
      return { text: segments.join(' '), segments: segments.slice(), duration: duration || sent };
    })().finally(() => { listeners.splice(listeners.indexOf(loading), 1); }).catch((err) => {
      if (job) job.cancel();
      throw cancelled ? codedError('cancelled') : err;
    });
    return {
      provider: 'local',
      promise: Promise.race([work, aborted]),
      cancel() {
        cancelled = true;
        abort();
        if (room) { const go = room; room = null; go(); }
        if (job) job.cancel();
      },
    };
  }

  root.M2MAsr = { supported, status, onStatus(fn) { listeners.push(fn); }, check, prepare, createLive, transcribeFile, MICROPHONE };
})(typeof globalThis !== 'undefined' ? globalThis : this);
