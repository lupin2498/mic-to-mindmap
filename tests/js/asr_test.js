/* Phần tính toán của bộ nhận dạng chạy ngay trong trang (app/static/asr/asr-core.js) và phần đọc file ghi âm
   (audio-file.js), kiểm trong Node, không cần trình duyệt. tests/test_asr.py chạy file này: node --test tests/js/asr_test.js
   Giải mã AAC/MP3 thật và chạy mô hình thì tests/e2e/run.js kiểm trong trình duyệt. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');
const ROOT = path.resolve(__dirname, '..', '..');
const core = require(path.join(ROOT, 'app', 'static', 'asr', 'asr-core.js'));
const audio = require(path.join(ROOT, 'app', 'static', 'asr', 'audio-file.js'));
const Sentences = require(path.join(ROOT, 'app', 'static', 'sentences.js'));
const FIXTURE = path.join(ROOT, 'tests', 'e2e', 'asr-fixture');
const { RATE } = core;

let seed = 7;
const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const sine = (hz, rate, count, amplitude = 0.5) => Float32Array.from({ length: count }, (_, i) => amplitude * Math.sin(2 * Math.PI * hz * i / rate));
const rms = (samples) => Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
const join = (parts) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

test('fbank khớp kaldi-native-fbank', () => {
  const reference = JSON.parse(fs.readFileSync(path.join(__dirname, 'fbank_reference.json'), 'utf8'));
  let state = 12345;
  const samples = Float32Array.from({ length: 5000 }, (_, i) => {
    state = Number((BigInt(state) * 1103515245n + 12345n) % 2147483648n);
    return 0.25 * Math.sin(2 * Math.PI * 440 * i / 16000) + 0.1 * Math.sin(2 * Math.PI * 3100 * i / 16000) + 0.02 * (state / 1073741824 - 1);
  });
  const { data, frames } = core.fbank(samples);
  assert.equal(frames, reference.frames);
  for (const [frame, values] of Object.entries(reference.values)) {
    values.forEach((v, m) => assert.ok(Math.abs(data[frame * 80 + m] - v) < 0.01, `khung ${frame} dải ${m}: ${data[frame * 80 + m]} / ${v}`));
  }
  assert.equal(core.fbank(new Float32Array(0)).frames, 0);
  assert.equal(core.fbank(new Float32Array(100)).frames, 1);
});

test('đổi tần số lấy mẫu: giữ nguyên tiếng, chặn phần trên 8 kHz, chia khúc hay liền một mạch đều như nhau', () => {
  for (const rate of [48000, 44100, 24000, 8000, 22050]) {
    const input = sine(700, rate, rate);
    const whole = new core.Resampler(rate);
    const out = join([whole.push(input), whole.flush()]);
    assert.ok(Math.abs(out.length - RATE) <= 2, `${rate}: ${out.length} mẫu cho 1 giây`);
    const ideal = sine(700, RATE, out.length);
    for (let i = 400; i < out.length - 400; i++) assert.ok(Math.abs(out[i] - ideal[i]) < 0.004, `${rate}: mẫu ${i}: ${out[i]} / ${ideal[i]}`);
    const pieces = new core.Resampler(rate);
    const parts = [];
    for (let at = 0; at < input.length;) { const n = 1 + Math.floor(random() * 5000); parts.push(pieces.push(input.subarray(at, at + n))); at += n; }
    parts.push(pieces.flush());
    assert.deepEqual(join(parts), out, `${rate}: chia khúc`);
  }
  const high = new core.Resampler(48000);
  const leak = high.push(sine(10000, 48000, 48000)).slice(400);
  assert.ok(rms(leak) < 0.001, `tiếng 10 kHz không được lọt xuống: ${rms(leak)}`);
  const same = new core.Resampler(16000);
  const x = sine(300, 16000, 50);
  assert.equal(same.push(x), x);
  assert.equal(same.flush().length, 0);
});

/* Lời nói giả: các quãng có tiếng [bắt đầu, kết thúc] (giây) trên nền ồn. */
function scene(seconds, spans, noise = 0.001, loud = 0.1) {
  const out = Float32Array.from({ length: Math.round(seconds * RATE) }, () => (random() * 2 - 1) * noise);
  for (const [from, to] of spans) {
    for (let i = Math.round(from * RATE); i < Math.min(out.length, Math.round(to * RATE)); i++) out[i] += loud * Math.sin(2 * Math.PI * 220 * i / RATE) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 4 * i / RATE));
  }
  return out;
}
function segment(samples, chunk = 4096) {
  const segmenter = new core.Segmenter();
  const out = [];
  for (let at = 0; at < samples.length; at += chunk) out.push(...segmenter.push(samples.subarray(at, at + chunk)));
  out.push(...segmenter.flush());
  return out;
}
const covers = (segments, from, to) => segments.some((s) => s.start <= from + 0.001 && s.start + s.samples.length / RATE >= to - 0.011);

test('cắt đoạn: im lặng thì không ra đoạn nào, ngừng lâu thì cắt, không đoạn nào quá dài', () => {
  assert.equal(segment(new Float32Array(5 * RATE)).length, 0, 'im lặng tuyệt đối');
  const talk = scene(12, [[1, 4], [6, 9]]);
  const segments = segment(talk);
  assert.equal(segments.length, 2);
  assert.ok(covers(segments, 1, 4) && covers(segments, 6, 9), 'mỗi lượt nói nằm trọn trong một đoạn');
  assert.ok(segments[0].start > 0.5 && segments[0].pause >= 0.5, 'bỏ im lặng ở đầu, ghi lại quãng ngừng');
  // âm thanh trong đoạn đúng là âm thanh gốc ở vị trí đó
  for (const s of segments) {
    const at = Math.round(s.start * RATE);
    assert.deepEqual(s.samples.slice(0, 2000), talk.slice(at, at + 2000));
  }
  const endless = segment(scene(100, [[0.5, 100]]));
  assert.ok(endless.length >= 4 && endless.every((s) => s.samples.length / RATE <= core.MAX_SEGMENT + 0.1), 'nói liền không nghỉ vẫn được cắt');
  assert.ok(endless.slice(0, -1).every((s) => s.pause < 0.3), 'không coi là hết câu');
  for (let i = 1; i < endless.length; i++) {
    assert.ok(Math.abs(endless[i].start - (endless[i - 1].start + endless[i - 1].samples.length / RATE)) < 1e-6, 'hai đoạn cắt giữa chừng phải liền nhau');
  }
});

test('cắt đoạn: người nói nhỏ, phòng ồn, nói ngắt quãng ngẫu nhiên đều không mất tiếng nào', () => {
  for (let round = 0; round < 40; round++) {
    const spans = [];
    let at = 0.3 + random() * 2;
    while (at < 40) { const end = at + 0.15 + random() * 5; spans.push([at, Math.min(40, end)]); at = end + 0.1 + random() * 2; }
    const noise = 0.0002 * Math.pow(10, random() * 1.5);
    const loud = noise * (8 + random() * 100);
    const segments = segment(scene(41, spans, noise, loud), 160 + Math.floor(random() * 9000));
    for (const [from, to] of spans) {
      // một quãng nói có thể nằm vắt qua hai đoạn liền nhau: từng 50 ms đều phải nằm trong một đoạn nào đó
      for (let t = from; t + 0.05 <= to; t += 0.05) assert.ok(covers(segments, t, t + 0.04), `vòng ${round}: mất tiếng ở giây ${t.toFixed(2)} (nền ${noise.toFixed(5)}, tiếng ${loud.toFixed(5)})`);
    }
    for (let i = 1; i < segments.length; i++) {
      assert.ok(segments[i].start >= segments[i - 1].start + segments[i - 1].samples.length / RATE - 1e-6, 'các đoạn không chồng nhau');
    }
  }
});

test('cắt đoạn: ghi lại các quãng nghỉ trong đoạn, tiếng động ngắn không chia đôi quãng nghỉ', () => {
  // tiếng động 0,06 giây ở giữa quãng nghỉ 5-6,2
  const segments = segment(scene(12, [[1, 3], [3.8, 5], [5.5, 5.56], [6.2, 9]]));
  assert.equal(segments.length, 1);
  const { start, rests } = segments[0];
  const at = rests.map(([from, to]) => [start + from, start + to]);
  assert.equal(at.length, 3, JSON.stringify(at));
  for (const [got, want] of [[at[0], [start, 1]], [at[1], [3, 3.8]], [at[2], [5, 6.2]]]) {
    assert.ok(Math.abs(got[0] - want[0]) < 0.08 && Math.abs(got[1] - want[1]) < 0.08, `${JSON.stringify(at)}`);
  }
  // nói liền, chỉ hụt hơi rất ngắn: không có quãng nghỉ nào ngoài phần im lặng giữ lại ở đầu đoạn
  assert.ok(segment(scene(8, [[1, 2], [2.1, 3], [3.15, 7]]))[0].rests.every(([from]) => from === 0));
});

test('từ bị đặt vào lúc im lặng: dời tới lúc có tiếng trở lại, từ vừa nói xong viết trễ thì để yên', () => {
  const words = (...list) => list.map(([text, start]) => ({ text, start }));
  const rests = [[0, 1.02], [5, 6]];
  assert.deepEqual(core.settleWords(words(['cà', 0], ['phê', 0.08], ['ngon', 1.5], ['lắm', 5.1], ['còn', 5.5], ['trà', 6.4]), rests),
    words(['cà', 1.02], ['phê', 1.02], ['ngon', 1.5], ['lắm', 5.1], ['còn', 6], ['trà', 6.4]));
  assert.deepEqual(core.settleWords(words(['cà', 0]), []), words(['cà', 0]));
  // bản ghi thật: mô hình đặt "cà" ngay đầu quãng nghỉ, nên trước đây câu bị chốt thành "...như trước kia cà. Ri có thể khô..."
  const said = (settle) => {
    const out = [];
    const sentences = new Sentences((text) => out.push(text));
    sentences.add(words(['họ', 0], ['vẫn', 0.2], ['cần', 0.4], ['sự', 0.6], ['thích', 0.8], ['nghi', 1], ['như', 1.2], ['trước', 1.4], ['kia', 1.6]), 0, 2.5);
    sentences.add(settle(words(['cà', 0], ['ri', 1.52], ['có', 1.9], ['thể', 2.1], ['khô', 2.4], ['hoặc', 2.6], ['ướt', 2.8])), 2.5, 7);
    sentences.end();
    return out;
  };
  assert.deepEqual(said((list) => list), ['họ vẫn cần sự thích nghi như trước kia cà', 'ri có thể khô hoặc ướt'], 'dữ liệu của bài thử đúng là trường hợp lỗi');
  assert.deepEqual(said((list) => core.settleWords(list, [[0, 1.3]])), ['họ vẫn cần sự thích nghi như trước kia', 'cà ri có thể khô hoặc ướt']);
});

test('cắt đoạn: open() cho phần đang nói dở, flush() khép lại, dùng tiếp được sau khi tạm dừng', () => {
  const segmenter = new core.Segmenter();
  assert.equal(segmenter.open(), null);
  assert.equal(segmenter.push(scene(2, [[0.5, 2]])).length, 0);
  const open = segmenter.open();
  assert.ok(open && open.samples.length / RATE > 1.4);
  assert.equal(segmenter.flush().length, 1);
  assert.equal(segmenter.open(), null);
  assert.equal(segmenter.flush().length, 0);
  segmenter.push(scene(2, [[0.2, 1.5]]));
  const [next] = segmenter.flush();
  assert.ok(next.start >= 1.9 && next.start < 2.4, `thời điểm tính từ đầu bản ghi: ${next.start}`);
});

test('giải mã transducer: mỗi khung một mảnh, bỏ blank và <unk>, ngữ cảnh đúng thứ tự', async () => {
  const script = [0, 3, 0, 1, 4, 0, 5, 5];          // mảnh thắng ở từng khung
  const contexts = [];
  const out = await core.decodeGreedy(new Float32Array(script.length * 2), script.length, 2, {
    decoder(context) { contexts.push(context.slice()); return context; },
    joiner: (() => { let t = 0; return () => { const scores = new Float32Array(6).fill(-1); scores[script[t++]] = 1; return scores; }; })(),
  }, { contextSize: 2, blank: 0, unk: 1 });
  assert.deepEqual(out, [{ id: 3, frame: 1 }, { id: 4, frame: 4 }, { id: 5, frame: 6 }, { id: 5, frame: 7 }]);
  assert.deepEqual(contexts, [[-1, 0], [0, 3], [3, 4], [4, 5], [5, 5]]);
});

test('ghép mảnh từ thành từ tiếng Việt chữ thường, đúng thời điểm', () => {
  const tokenizer = new core.Tokenizer('<blk> 0\n<unk> 1\n▁HỌP 2\n▁K 3\nẾ 4\n▁ 5\nHOẠCH 6\n');
  assert.equal(tokenizer.unk, 1);
  const words = tokenizer.words([{ id: 2, frame: 0 }, { id: 3, frame: 5 }, { id: 4, frame: 6 }, { id: 5, frame: 10 }, { id: 6, frame: 11 }, { id: 1, frame: 12 }]);
  assert.deepEqual(words.map((w) => w.text), ['họp', 'kế', 'hoạch']);
  assert.ok(Math.abs(words[1].start - 0.2) < 1e-9);
  assert.deepEqual(tokenizer.words([]), []);
});

test('ghép câu: ngừng lâu là hết câu, đoạn bị cắt giữa chừng thì nối tiếp, nói mãi không nghỉ vẫn chốt', () => {
  const out = [];
  const sentences = new Sentences((text) => out.push(text));
  const words = (text, step = 0.3) => text.split(' ').map((w, i) => ({ text: w, start: i * step }));
  // sau đoạn là quãng im lặng đủ dài: chốt ngay, không chờ từ tiếp theo
  sentences.add(words('hôm nay chúng ta họp dự án'), 0, 4);
  assert.deepEqual(out, ['hôm nay chúng ta họp dự án']);
  // đoạn bị cắt giữa chừng: hai nửa vẫn là một câu
  sentences.add(words('anh bình phụ trách'), 10, 11.2);
  assert.equal(sentences.pending(), 'anh bình phụ trách');
  sentences.add(words('phần thiết kế'), 11.2, 12.2);
  assert.equal(sentences.pending(), 'anh bình phụ trách phần thiết kế');
  sentences.add(words('chị lan lo tài liệu'), 14.5, 16);
  assert.deepEqual(out[1], 'anh bình phụ trách phần thiết kế');
  sentences.end();
  assert.deepEqual(out[2], 'chị lan lo tài liệu');
  sentences.end();
  assert.equal(out.length, 3, 'không phát câu rỗng');
  sentences.add(words(Array(200).fill('từ').join(' '), 0.36), 30, 102);
  assert.ok(out.length >= 6, 'nói mãi không nghỉ vẫn chốt');
  assert.ok(out.slice(3).every((text) => text.split(' ').length <= 60));
});

test('ghép câu: ngập ngừng giữa câu thì không xé câu', () => {
  const split = (parts) => {
    const out = [];
    const sentences = new Sentences((text) => out.push(text));
    let at = 0;
    for (const [text, silence] of parts) {
      sentences.add(text.split(' ').map((w, i) => ({ text: w, start: i * 0.28 })), at, at + text.split(' ').length * 0.28);
      at += text.split(' ').length * 0.28 + silence;
    }
    sentences.end();
    return out;
  };
  // mới nói vài từ rồi ngừng một giây để nghĩ
  assert.equal(split([['các nhà', 1], ['khoa học cho biết vụ va chạm rất lớn', 0]]).length, 1);
  // dở dang ở từ nối, hoặc từ sau là từ nối
  assert.equal(split([['chúng ta thống nhất ngày họp tiếp theo là', 1.2], ['thứ hai tuần sau tại phòng họp lớn', 0]]).length, 1);
  assert.equal(split([['bộ phận kỹ thuật đã hoàn thành phần giao diện mới', 1.2], ['và chuyển sang giai đoạn kiểm thử', 0]]).length, 1);
  // câu đã trọn, ngừng cũng bằng ấy: hết câu
  assert.deepEqual(split([['bộ phận kỹ thuật đã hoàn thành phần giao diện mới', 1.4], ['chị lan báo cáo doanh thu quý ba', 0]]),
    ['bộ phận kỹ thuật đã hoàn thành phần giao diện mới', 'chị lan báo cáo doanh thu quý ba']);
  // tiếng đệm cuối câu ("ạ nhé") thuộc về câu trước, không mở đầu câu sau
  assert.deepEqual(split([['phần đọc hiểu mình vừa làm xong rồi ạ', 0.7], ['nhé', 0.9], ['còn lại câu số hai là nghị luận văn học', 0]]),
    ['phần đọc hiểu mình vừa làm xong rồi ạ nhé', 'còn lại câu số hai là nghị luận văn học']);
});

test('ghép câu: kèm quãng im lặng trước mỗi câu, để sơ đồ biết chỗ nào có thể sang ý mới', () => {
  const out = [];
  const sentences = new Sentences((text, gap) => out.push([text, Math.round(gap * 100) / 100]));
  const say = (text, at, until) => sentences.add(text.split(' ').map((w, i) => ({ text: w, start: i * 0.3 })), at, until);
  say('hôm nay chúng ta họp dự án', 2, 6);          // từ cuối bắt đầu ở giây 3,8, dài chừng 0,25 giây
  say('anh bình phụ trách phần thiết kế', 6.05, 9);
  say('chị lan lo tài liệu', 9.6, 12);
  sentences.end();
  assert.deepEqual(out, [
    ['hôm nay chúng ta họp dự án', 0],              // câu đầu: chưa có gì để so
    ['anh bình phụ trách phần thiết kế', 2],
    ['chị lan lo tài liệu', 1.5],
  ]);
});

test('ghép câu: bộ nhận dạng đã đặt dấu câu thì ưu tiên ngắt ở đó', () => {
  const split = (text, silenceAfter, silence) => {
    const out = [];
    const sentences = new Sentences((sentence) => out.push(sentence));
    let at = 0;
    sentences.add(text.split(' ').map((w) => { const word = { text: w, start: at }; at += 0.28 + (w === silenceAfter ? silence : 0); return word; }), 0, 0);
    sentences.end();
    return out;
  };
  assert.deepEqual(split('Bộ phận kỹ thuật đã xong giao diện. Tuần sau thử nghiệm.', 'diện.', 0.7),
    ['Bộ phận kỹ thuật đã xong giao diện.', 'Tuần sau thử nghiệm.']);
  assert.equal(split('Bộ phận kỹ thuật đã xong giao diện mới Tuần sau thử nghiệm.', 'mới', 0.7).length, 1);
  // nói liền 60 từ không nghỉ: chốt ở dấu chấm chứ không cắt ngang
  const long = `${Array(30).fill('từ').join(' ')} hết. ${Array(40).fill('chữ').join(' ')}`;
  assert.equal(split(long, '', 0)[0].split(' ').pop(), 'hết.');
});

test('16 bit <-> số thực không làm méo tiếng, không tràn', () => {
  const x = Float32Array.from([0, 0.5, -0.5, 1, -1, 1.7, -1.7]);
  const back = core.toFloat32(core.toInt16(x));
  [0, 0.5, -0.5, 1, -1, 1, -1].forEach((v, i) => assert.ok(Math.abs(back[i] - v) < 1e-4));
});

// ------------------------------------------------------------------------ đọc file
const file = (bytes, name) => new File([bytes], name);
const collect = async (source) => { const out = []; for await (const piece of source.chunks()) out.push(piece); return out; };

for (const [name, rate, perPacket] of [['speech-aac.m4a', 48000, 1024], ['speech-opus.m4a', 48000, 960]]) {
  test(`m4a (${name}): đọc đủ bảng gói, cắt ra file mp4 nhỏ vẫn đúng từng byte âm thanh`, async () => {
    const bytes = fs.readFileSync(path.join(FIXTURE, name));
    const track = await audio.parseMp4(new audio.Reader(file(bytes, name)));
    const seconds = track.durations.reduce((a, b) => a + b, 0) / track.timescale;
    assert.ok(seconds > 15.7 && seconds < 15.9, `thời lượng ${seconds}`);
    assert.equal(track.timescale, rate);
    assert.equal(track.durations[3], perPacket);
    assert.ok(track.offsets.every((offset, i) => offset + track.sizes[i] <= bytes.length));
    const from = 100, to = 160;
    const packet = (i) => bytes.subarray(track.offsets[i], track.offsets[i] + track.sizes[i]);
    const media = Buffer.concat(Array.from({ length: to - from }, (_, i) => packet(from + i)));
    const mini = audio.miniMp4(track, from, to, new Uint8Array(media));
    const again = await audio.parseMp4(new audio.Reader(file(mini, 'mini.m4a')));
    assert.deepEqual(again.sizes, track.sizes.slice(from, to));
    assert.deepEqual(again.durations, track.durations.slice(from, to));
    assert.deepEqual(Buffer.from(again.stsd), Buffer.from(track.stsd), 'cấu hình bộ giải mã giữ nguyên');
    again.offsets.forEach((offset, i) => assert.deepEqual(Buffer.from(mini.subarray(offset, offset + again.sizes[i])), packet(from + i), `gói ${i}`));
  });
}

test('m4a chia mảnh (moof) như MediaRecorder của Safari: gói đúng vị trí, đúng độ dài', async () => {
  const be32 = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeUInt32BE(x >>> 0, 4 * i)); return b; };
  const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([be32(body.length + 8), Buffer.from(type, 'latin1'), body]); };
  const source = fs.readFileSync(path.join(FIXTURE, 'speech-aac.m4a'));
  const whole = await audio.parseMp4(new audio.Reader(file(source, 'a.m4a')));
  const packets = whole.sizes.map((size, i) => source.subarray(whole.offsets[i], whole.offsets[i] + size));
  const empty = (type) => box(type, be32(0, 0));
  const moov = box('moov', box('mvhd', be32(0, 0, 0, 48000, 0)),
    box('trak', box('tkhd', be32(7, 0, 0, 5, 0, 0)), box('mdia', box('mdhd', be32(0, 0, 0, 48000, 0, 0)), box('hdlr', be32(0, 0, 0x736f756e, 0, 0, 0)),
      box('minf', box('stbl', Buffer.from(whole.stsd), empty('stts'), empty('stsc'), box('stsz', be32(0, 0, 0)), empty('stco'))))),
    box('mvex', box('trex', be32(0, 5, 1, 1024, 0, 0))));
  const parts = [box('ftyp', Buffer.from('iso5\0\0\0\0', 'latin1')), moov];
  for (let i = 0; i < packets.length; i += 47) {
    const group = packets.slice(i, i + 47);
    const moof = (offset) => box('moof', box('mfhd', be32(0, 1 + i)), box('traf', box('tfhd', be32(0x020000, 5)),
      box('trun', be32(0x000201, group.length, offset), be32(...group.map((p) => p.length)))));
    parts.push(moof(moof(0).length + 8), box('mdat', ...group));
  }
  const bytes = Buffer.concat(parts);
  const track = await audio.parseMp4(new audio.Reader(file(bytes, 'frag.mp4')));
  assert.equal(track.sizes.length, packets.length);
  assert.deepEqual(track.sizes, whole.sizes);
  assert.ok(track.durations.every((d) => d === 1024));
  track.offsets.forEach((offset, i) => assert.ok(bytes.subarray(offset, offset + track.sizes[i]).equals(packets[i]), `gói ${i}`));
});

test('file có hai track âm thanh (iPhone đời mới): lấy track AAC, bỏ track không gian', async () => {
  const source = fs.readFileSync(path.join(FIXTURE, 'speech-aac.m4a'));
  const at = source.indexOf('trak', 0, 'latin1') - 4;
  const size = source.readUInt32BE(at);
  const spatial = Buffer.from(source.subarray(at, at + size));
  spatial.write('apac', spatial.indexOf('mp4a', 0, 'latin1'), 'latin1');
  const moovAt = source.indexOf('moov', 0, 'latin1') - 4;
  const grown = Buffer.from(source.subarray(moovAt, at));
  grown.writeUInt32BE(source.readUInt32BE(moovAt) + size, 0);
  const bytes = Buffer.concat([source.subarray(0, moovAt), grown, spatial, source.subarray(at)]);
  const track = await audio.parseMp4(new audio.Reader(file(bytes, 'a.m4a')));
  assert.equal(Buffer.from(track.stsd.subarray(20, 24)).toString('latin1'), 'mp4a');
});

test('mp3: đếm đủ khung, bỏ qua thẻ ID3 và rác ở đầu', async () => {
  const bytes = fs.readFileSync(path.join(FIXTURE, 'speech.mp3'));
  const info = await audio.parseFrames(new audio.Reader(file(bytes, 'a.mp3')), audio.mp3Frame);
  const seconds = info.seconds.reduce((a, b) => a + b, 0);
  assert.ok(seconds > 15.7 && seconds < 15.9, `thời lượng ${seconds}`);
  const tag = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 2, 0]), Buffer.alloc(256, 0xff), bytes]);   // thẻ 256 byte toàn 0xff
  const tagged = await audio.parseFrames(new audio.Reader(file(tag, 'b.mp3')), audio.mp3Frame);
  assert.deepEqual(tagged.offsets.slice(0, 3), info.offsets.slice(0, 3).map((o) => o - info.offsets[0] + (tagged.offsets[0])));
  assert.equal(tagged.offsets.length, info.offsets.length);
  assert.equal(await audio.parseFrames(new audio.Reader(file(Buffer.alloc(200000, 0x55), 'c.mp3')), audio.mp3Frame), null, 'không phải mp3');
});

test('aac ADTS: nhận ra khung, tần số', async () => {
  const frame = (length) => { const b = Buffer.alloc(length); b[0] = 0xff; b[1] = 0xf1; b[2] = 0x4c; b[3] = 0x40 | (length >> 11); b[4] = (length >> 3) & 255; b[5] = ((length & 7) << 5) | 0x1f; b[6] = 0xfc; return b; };
  const info = await audio.parseFrames(new audio.Reader(file(Buffer.concat([200, 311, 150, 280].map(frame)), 'a.aac')), audio.adtsFrame);
  assert.deepEqual(info.offsets, [0, 200, 511, 661]);
  assert.ok(Math.abs(info.seconds[0] - 1024 / 48000) < 1e-9);
});

function wav(tag, bits, channels, rate, body, dataLength) {
  const align = bits / 8 * channels;
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(36 + body.length, 4); head.write('WAVEfmt ', 8, 'latin1'); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(tag, 20); head.writeUInt16LE(channels, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * align, 28);
  head.writeUInt16LE(align, 32); head.writeUInt16LE(bits, 34); head.write('data', 36, 'latin1'); head.writeUInt32LE(dataLength === undefined ? body.length : dataLength, 40);
  return Buffer.concat([head, body]);
}
test('wav: 8/16/24/32 bit, số thực, A-law, mu-law, nhiều kênh, máy ghi ngắt giữa chừng', async () => {
  const x = sine(440, 16000, 40 * 16000);           // hơn 30 giây: đọc làm hai khúc
  const encode = (width, write) => { const b = Buffer.alloc(x.length * width); x.forEach((v, i) => write(b, v, i * width)); return b; };
  const cases = [
    [1, 8, encode(1, (b, v, i) => b.writeUInt8(Math.round(v * 127) + 128, i)), 0.01],
    [1, 16, encode(2, (b, v, i) => b.writeInt16LE(Math.round(v * 32767), i)), 1e-4],
    [1, 24, encode(3, (b, v, i) => b.writeIntLE(Math.round(v * 8388607), i, 3)), 1e-5],
    [1, 32, encode(4, (b, v, i) => b.writeInt32LE(Math.round(v * 2147483647), i)), 1e-6],
    [3, 32, encode(4, (b, v, i) => b.writeFloatLE(v, i)), 1e-6],
  ];
  for (const [tag, bits, body, tolerance] of cases) {
    const source = await audio.open(file(wav(tag, bits, 1, 16000, body), 'a.wav'));
    assert.equal(source.kind, 'wav');
    assert.equal(source.duration, 40);
    const pieces = await collect(source);
    assert.equal(pieces.length, 2);
    const got = join(pieces.map((p) => p.samples));
    assert.equal(got.length, x.length);
    for (let i = 0; i < x.length; i += 97) assert.ok(Math.abs(got[i] - x[i]) <= tolerance, `${tag}:${bits} mẫu ${i}: ${got[i]} / ${x[i]}`);
  }
  // giá trị chuẩn G.711
  const law = async (tag, codes) => (await collect(await audio.open(file(wav(tag, 8, 1, 8000, Buffer.from(codes)), 'a.wav'))))[0].samples;
  assert.deepEqual(Array.from(await law(6, [0xd5, 0x55, 0xaa, 0x2a]), (v) => Math.round(v * 32768)), [8, -8, 32256, -32256]);
  assert.deepEqual(Array.from(await law(7, [0xff, 0x7f, 0x80, 0x00]), (v) => Math.round(v * 32768) + 0), [0, 0, 32124, -32124]);
  // hai kênh: trộn đều; độ dài ghi trong file bằng 0 (chưa kịp đóng file): đọc tới hết
  const stereo = Buffer.alloc(8);
  [8192, 16384, -8192, 8192].forEach((v, i) => stereo.writeInt16LE(v, i * 2));
  assert.deepEqual(Array.from((await collect(await audio.open(file(wav(1, 16, 2, 44100, stereo, 0), 'a.wav'))))[0].samples), [0.375, 0]);
});

test('file rỗng, file không phải âm thanh: báo lỗi định dạng, không treo', async () => {
  await assert.rejects(audio.open(file(Buffer.alloc(3), 'a.m4a')), { code: 'format' });
  for (const [bytes, name] of [[Buffer.from('không phải âm thanh'.repeat(40)), 'a.m4a'], [Buffer.alloc(300000, 0x55), 'a.mp3'],
    [Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypM4A \0\0\0\0', 'latin1'), Buffer.alloc(500)]), 'cut.m4a']]) {
    const source = await audio.open(file(bytes, name));
    await assert.rejects(collect(source), { code: 'format' }, name);
  }
});

test('cắt đoạn: máy bận, các khúc âm thanh tới muộn và dồn cục thì đoạn cắt ra vẫn y hệt', () => {
  for (const rate of [RATE, 44100, 48000]) {
    const k = rate / RATE;                                                   // scene() đếm theo 16 kHz
    const talk = scene(40 * k, [[1, 4], [4.4, 9], [11, 11.3], [14, 33], [33.7, 38]].map(([a, b]) => [a * k, b * k]));
    const run = (sizes) => {
      const segmenter = new core.Segmenter(), resampler = new core.Resampler(rate), out = [];
      for (let at = 0, n = 0; at < talk.length; n++) {
        const size = sizes[n % sizes.length];
        out.push(...segmenter.push(resampler.push(talk.subarray(at, at + size))));
        at += size;
      }
      out.push(...segmenter.push(resampler.flush()), ...segmenter.flush());
      return out;
    };
    const steady = run([4096]);
    assert.ok(steady.length >= 2);
    for (const sizes of [[128], [1, 200000, 3, 4096], [talk.length]]) assert.deepEqual(run(sizes), steady, `${rate} Hz, khúc ${sizes}`);
  }
});
