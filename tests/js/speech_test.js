/* Quãng người nói nghỉ trước mỗi câu mà app/static/speech.js báo cho giao diện (onFinal(text, gap)): kiểm trong Node với bộ
   nhận dạng giả và đồng hồ giả. tests/test_asr.py chạy file này: node --test tests/js/speech_test.js
   Phần còn lại của speech.js kiểm trong trình duyệt bằng tests/e2e/run.js. */
'use strict';
const assert = require('node:assert/strict');
const path = require('path');
const { test, beforeEach } = require('node:test');
const STATIC = path.resolve(__dirname, '..', '..', 'app', 'static');
require(path.join(STATIC, 'sentences.js'));
require(path.join(STATIC, 'speech.js'));
const speech = globalThis.M2MSpeech;

let now = 0;                      // giây
const realNow = Date.now;
beforeEach(() => {
  now = 1000;
  Date.now = () => now * 1000;
  delete globalThis.SpeechRecognition;
  delete globalThis.Capacitor;
});
test.after(() => { Date.now = realNow; });
const collect = () => {
  const finals = [];
  return { finals, partials: [], onFinal(text, gap) { finals.push([text, Math.round(gap * 100) / 100]); }, onPartial(text) { this.partials.push(text); } };
};

/* Bộ nhận dạng của trình duyệt: hear([[giây, chữ, đã chốt chưa]]) phát kết quả lần lượt. */
function fakeRecognition() {
  const fake = { active: null };
  globalThis.SpeechRecognition = class {
    start() { fake.active = this; if (this.onstart) this.onstart(); }
    stop() { fake.active = null; this.onend(); }
  };
  fake.hear = (results) => {
    for (const [at, text, isFinal] of results) {
      now = at;
      fake.active.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: !!isFinal })] });
    }
  };
  return fake;
}

test('ghi trực tiếp bằng trình duyệt: quãng nghỉ tính từ lần cuối chữ câu trước đổi tới lúc câu sau ra chữ', async () => {
  const fake = fakeRecognition();
  const out = collect();
  const session = speech.create({ onFinal: (text, gap) => out.onFinal(text, gap) });
  await session.start();
  fake.hear([[1001, 'xin'], [1001.5, 'xin chào'], [1002.4, 'xin chào'], [1002.5, 'xin chào', true],
    [1004, 'hôm nay'], [1004.6, 'hôm nay họp', true],
    [1009, 'phần hai'], [1010, 'phần hai là giá'], [1010.8, 'phần hai là giá', true]]);
  assert.deepEqual(out.finals, [['xin chào', 0], ['hôm nay họp', 2.5], ['phần hai là giá', 5]]);
  // tạm dừng rồi ghi tiếp: khoảng đó không phải là người nói nghỉ
  await session.pause();
  now = 1100;
  await session.resume();
  fake.hear([[1101, 'ghi tiếp'], [1102, 'ghi tiếp', true], [1103, 'câu nữa'], [1104, 'câu nữa', true]]);
  assert.deepEqual(out.finals.slice(3), [['ghi tiếp', 0], ['câu nữa', 2]]);
  await session.stop();
});

test('bộ nhận dạng chỉ trả kết quả cuối, không trả phần nói dở: coi như không biết quãng nghỉ', async () => {
  const fake = fakeRecognition();
  const out = collect();
  const session = speech.create({ onFinal: (text, gap) => out.onFinal(text, gap) });
  await session.start();
  fake.hear([[1001, 'một'], [1002, 'một hai', true], [1010, 'ba bốn', true], [1020, 'năm'], [1021, 'năm sáu', true]]);
  assert.deepEqual(out.finals, [['một hai', 0], ['ba bốn', 0], ['năm sáu', 0]]);
  await session.stop();
});

/* Plugin của ứng dụng điện thoại. */
function fakePlugin() {
  const listeners = {};
  const fake = { emit(name, data) { (listeners[name] || []).forEach((fn) => fn(data)); }, finish: null };
  const done = () => Promise.resolve({});
  globalThis.Capacitor = { Plugins: { M2MSpeech: {
    addListener(name, fn) {
      (listeners[name] = listeners[name] || []).push(fn);
      return { remove() { listeners[name].splice(listeners[name].indexOf(fn), 1); } };
    },
    start: done, stop: done, fileCancel: done, fileChunk: done,
    fileBegin: () => Promise.resolve({ id: 'f1' }),
    fileTranscribe: () => new Promise((resolve, reject) => { fake.finish = resolve; fake.fail = reject; }),
  } } };
  return fake;
}

test('ghi trực tiếp trong ứng dụng điện thoại: đo quãng nghỉ cùng một cách', async () => {
  const fake = fakePlugin();
  const out = collect();
  const session = speech.create({ onFinal: (text, gap) => out.onFinal(text, gap) });
  await session.start();
  const say = (at, name, text) => { now = at; fake.emit(name, { text }); };
  say(1001, 'partial', 'chào'); say(1002, 'partial', 'chào mọi người'); say(1003, 'final', 'chào mọi người');
  say(1005.5, 'partial', 'bắt đầu'); say(1006, 'final', 'bắt đầu họp');
  fake.emit('state', { listening: true });
  say(1009, 'partial', 'phần một'); say(1010, 'final', 'phần một');
  fake.emit('state', { listening: false, reason: 'background' });      // người dùng chuyển sang ứng dụng khác rồi quay lại
  say(1200, 'partial', 'tiếp'); say(1201, 'final', 'tiếp tục');
  assert.deepEqual(out.finals, [['chào mọi người', 0], ['bắt đầu họp', 3.5], ['phần một', 3.5], ['tiếp tục', 0]]);
  await session.stop();
});

globalThis.FileReader = class {        // Node không có
  readAsDataURL(blob) {
    blob.arrayBuffer().then((data) => { this.result = `data:;base64,${Buffer.from(data).toString('base64')}`; this.onload(); });
  }
};
/* Mốc từng từ như ứng dụng gửi lên: from là giây của từ đầu, mỗi từ cách nhau 0,3 giây. */
function marks(text, from) {
  const out = [];
  text.replace(/\S+/g, (word, at) => { out.push({ at, start: from + out.length * 0.3 }); });
  return out;
}
async function transcribe(fake, out, send) {
  const job = speech.transcribeFile(new File([new Uint8Array(10)], 'hop.m4a'), {
    provider: 'native', onFinal: (text, gap) => out.onFinal(text, gap), onPartial: (text) => out.onPartial(text),
  });
  for (let i = 0; i < 1000 && !fake.finish; i++) await new Promise((resolve) => setImmediate(resolve));
  const segment = (text, words, until) => fake.emit('fileSegment', { id: 'f1', text, words, until });
  send(segment, (text) => fake.emit('filePartial', { id: 'f1', text }));
  return job;
}

test('file ghi âm trong ứng dụng điện thoại: có mốc từng từ thì chia câu và đo quãng nghỉ theo mốc', async () => {
  const fake = fakePlugin();
  const out = collect();
  const job = await transcribe(fake, out, (segment, partial) => {
    // đoạn đầu dài 50 giây gồm hai câu cách nhau 3 giây, câu thứ hai còn nói dở khi hết đoạn
    const first = 'Hôm nay chúng ta họp dự án', second = 'tiếp theo là phần chi phí';
    segment(`${first} ${second}`, marks(first, 40).concat(marks(second, 45).map((m) => ({ at: m.at + first.length + 1, start: m.start }))), 46.8);
    partial('đầu tư');
    segment('đầu tư ban đầu', marks('đầu tư ban đầu', 47), 97);
  });
  fake.finish({ text: 'toàn văn', duration: 97 });
  const result = await job.promise;
  assert.deepEqual(out.finals, [['Hôm nay chúng ta họp dự án', 0], ['tiếp theo là phần chi phí đầu tư ban đầu', 2.95]]);
  assert.deepEqual(out.partials, ['tiếp theo là phần chi phí', 'tiếp theo là phần chi phí đầu tư', '']);
  assert.equal(result.text, 'toàn văn');
  assert.deepEqual(result.segments, out.finals.map((item) => item[0]));
});

test('file ghi âm trong ứng dụng điện thoại: thiếu mốc hoặc mốc hỏng thì vẫn đủ chữ, chỉ không có quãng nghỉ', async () => {
  const fake = fakePlugin();
  const out = collect();
  const job = await transcribe(fake, out, (segment) => {
    segment('câu một có mốc đàng hoàng', marks('câu một có mốc đàng hoàng', 1), 5);
    segment('  câu hai không có mốc  ');
    segment('câu ba mốc toàn số không', marks('câu ba mốc toàn số không', 0).map((m) => ({ at: m.at, start: 10 })), 15);
    segment('câu bốn mốc đi lùi', marks('câu bốn mốc đi lùi', 16).reverse(), 20);
    segment('câu năm quay về đầu file', marks('câu năm quay về đầu file', 0), 21);
    segment('câu sáu lại có mốc', marks('câu sáu lại có mốc', 60), 64);
    segment('   ', [], 65);
    segment('câu bảy có mốc', marks('câu bảy có mốc', 66), 70);
  });
  fake.fail(Object.assign(new Error('mất mạng'), { code: 'network' }));
  await assert.rejects(job.promise, (err) => err.code === 'network' && err.partialText.startsWith('câu một') && err.partialText.endsWith('câu bảy có mốc'));
  assert.deepEqual(out.finals, [['câu một có mốc đàng hoàng', 0], ['câu hai không có mốc', 0], ['câu ba mốc toàn số không', 0],
    ['câu bốn mốc đi lùi', 0], ['câu năm quay về đầu file', 0], ['câu sáu lại có mốc', 0], ['câu bảy có mốc', 4.55]]);
});
