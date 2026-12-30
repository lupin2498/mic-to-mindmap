/* Chạy trong trang của bản PWA (run.mjs chèn vào index.html): tự nhập một bản ghi âm như người dùng chọn file, chờ kết quả
   rồi báo về máy chủ thử. Chỉ chạy khi địa chỉ có ?auto=1. */
(function () {
  if (!/[?&]auto=1/.test(location.search)) return;
  const $ = (selector) => document.querySelector(selector);
  const errors = [];
  const post = (kind, data) => fetch('/report', { method: 'POST', body: JSON.stringify(Object.assign({ kind }, data)) }).catch(() => {});
  addEventListener('error', (e) => { errors.push(`${e.message} @ ${e.filename}:${e.lineno}`); post('error', { message: errors[errors.length - 1] }); });
  addEventListener('unhandledrejection', (e) => { errors.push(String((e.reason && e.reason.stack) || e.reason)); post('error', { message: errors[errors.length - 1] }); });
  const state = () => ({
    badge: $('#badge-whisper').textContent, note: $('#stt-line').textContent, progress: $('#file-progress-text').textContent,
    state: $('#rec-state').textContent, toast: $('#toast').textContent, asr: window.M2MAsr ? M2MAsr.status() : null,
  });
  async function until(check, seconds, what) {
    const end = Date.now() + seconds * 1000;
    let last = '';
    while (Date.now() < end) {
      if (check()) return;
      const now = JSON.stringify(state());
      if (now !== last) { last = now; post('state', state()); }
      await new Promise((resolve) => { setTimeout(resolve, 500); });
    }
    throw new Error(`Hết giờ chờ: ${what}`);
  }
  addEventListener('load', async () => {
    const started = performance.now();
    try {
      await until(() => /nhận dạng trên máy|cần iOS/.test($('#badge-whisper').textContent), 30, 'dùng bộ nhận dạng trong trang');
      await post('info', {
        userAgent: navigator.userAgent, speechRecognition: typeof window.webkitSpeechRecognition, isolated: window.crossOriginIsolated,
        audioDecoder: typeof window.AudioDecoder, sharedArrayBuffer: typeof SharedArrayBuffer, filePicker: !$('#file-pick').hidden,
      });
      const blob = await (await fetch('/vi-doc.m4a')).blob();
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], 'Bản ghi mới 12.m4a', { type: 'audio/x-m4a' }));
      $('#audio-file').files = transfer.files;
      const begun = performance.now();
      $('#audio-file').dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => $('#tab-result').classList.contains('active') && $('#result-status').hidden && !$('#result-body').hidden, 240, 'có kết quả');
      const seconds = (performance.now() - begun) / 1000;
      await until(() => !$('#result-audio').hidden, 15, 'có bản ghi âm để nghe lại').catch(() => {});
      await post('done', {
        text: $('#edit-transcript').value, title: $('#result-title').value, meta: $('#result-meta').textContent, seconds,
        nodes: document.querySelectorAll('#mindmap .mm-node').length, audio: !$('#result-audio').hidden, errors,
      });
    } catch (err) {
      await post('failed', { message: String((err && err.message) || err), errors, last: state(), seconds: (performance.now() - started) / 1000 });
    }
  });
})();
