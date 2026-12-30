/* Phần tính toán của bộ nhận dạng giọng nói CHẠY NGAY TRÊN MÁY (không gọi dịch vụ của trình duyệt hay máy chủ).
   Không đụng tới DOM, mạng hay onnxruntime nên chạy được trong Web Worker lẫn trong Node (tests/test_asr.py).

   - Resampler:  đổi tần số lấy mẫu (micro 44,1/48 kHz -> 16 kHz), nhận âm thanh từng khúc nối tiếp nhau;
   - fbank:      80 dải mel log, giống hệt kaldi-native-fbank mà mô hình được huấn luyện cùng;
   - Segmenter:  cắt dòng âm thanh thành đoạn ngắn ở chỗ người nói ngừng, không bỏ sót đoạn nào có tiếng;
   - decodeGreedy: giải mã transducer (encoder / decoder / joiner do nơi gọi chạy);
   - Tokenizer, Sentences: ghép mảnh từ thành từ, thành câu theo quãng ngừng. */
(function (root) {
  'use strict';
  const RATE = 16000;
  const HOP = 160;                 // 10 ms
  const FRAME = 400;               // 25 ms
  const FFT = 512;
  const MELS = 80;
  const FRAME_SECONDS = 0.04;      // mỗi khung ra của encoder là 4 khung fbank

  // ------------------------------------------------------------ đổi tần số lấy mẫu
  function gcd(a, b) { return b ? gcd(b, a % b) : a; }
  /* Lọc sinc có cửa sổ Hann, chạy theo khúc: đầu ra của các khúc nối lại giống hệt đổi một lần cả dòng. */
  class Resampler {
    constructor(inRate, outRate) {
      this.inRate = Math.round(inRate);
      this.outRate = outRate || RATE;
      this.same = this.inRate === this.outRate;
      if (this.same) return;
      const g = gcd(this.inRate, this.outRate);
      this.up = this.outRate / g;          // số pha
      this.down = this.inRate / g;
      const cutoff = 0.5 * Math.min(1, this.outRate / this.inRate) * 0.97;   // chu kỳ/mẫu vào
      this.half = Math.ceil(12 / (2 * cutoff));                              // 12 điểm cắt không mỗi bên
      this.taps = 2 * this.half;
      this.bank = [];
      for (let p = 0; p < this.up; p++) {
        const frac = p / this.up;
        const h = new Float32Array(this.taps);
        let sum = 0;
        for (let k = 0; k < this.taps; k++) {
          const x = k - this.half + 1 - frac;                                // khoảng cách tới mẫu vào thứ k
          const w = Math.abs(x) < this.half ? 0.5 * (1 + Math.cos(Math.PI * x / this.half)) : 0;
          const arg = 2 * Math.PI * cutoff * x;
          h[k] = (Math.abs(x) < 1e-9 ? 2 * cutoff : Math.sin(arg) / (Math.PI * x)) * w;
          sum += h[k];
        }
        for (let k = 0; k < this.taps; k++) h[k] /= sum;                     // giữ nguyên độ lớn
        this.bank.push(h);
      }
      this.buffer = new Float32Array(this.half - 1);                         // phần trước mẫu đầu tiên: im lặng
      this.base = -(this.half - 1);                                          // chỉ số (mẫu vào) của buffer[0]
      this.next = 0;                                                         // mẫu ra kế tiếp
    }
    push(input) {
      if (this.same) return input;
      const joined = new Float32Array(this.buffer.length + input.length);
      joined.set(this.buffer);
      joined.set(input, this.buffer.length);
      const end = this.base + joined.length;                                 // chỉ số ngay sau mẫu cuối
      const out = [];
      for (;;) {
        const position = this.next * this.down;
        const center = Math.floor(position / this.up);
        if (center + this.half >= end) break;                                // chưa đủ mẫu phía sau
        const h = this.bank[position % this.up];
        let from = center - this.half + 1 - this.base;
        let acc = 0;
        for (let k = 0; k < this.taps; k++) acc += joined[from++] * h[k];
        out.push(acc);
        this.next += 1;
      }
      const keepFrom = Math.max(0, Math.floor(this.next * this.down / this.up) - this.half + 1 - this.base);
      this.buffer = joined.slice(keepFrom);
      this.base += keepFrom;
      return Float32Array.from(out);
    }
    flush() {
      return this.same ? new Float32Array(0) : this.push(new Float32Array(this.half + 1));
    }
  }

  // ------------------------------------------------------------------ fbank
  const cosTable = new Float64Array(FFT / 2);
  const sinTable = new Float64Array(FFT / 2);
  for (let i = 0; i < FFT / 2; i++) {
    cosTable[i] = Math.cos(2 * Math.PI * i / FFT);
    sinTable[i] = Math.sin(2 * Math.PI * i / FFT);
  }
  const bitReverse = new Uint16Array(FFT);
  for (let i = 0, bits = Math.log2(FFT); i < FFT; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
    bitReverse[i] = r;
  }
  function fft(re, im) {
    for (let i = 0; i < FFT; i++) {
      const j = bitReverse[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= FFT; size <<= 1) {
      const half = size >> 1;
      const step = FFT / size;
      for (let start = 0; start < FFT; start += size) {
        for (let k = 0, w = 0; k < half; k++, w += step) {
          const a = start + k, b = a + half;
          const xr = re[b] * cosTable[w] + im[b] * sinTable[w];
          const xi = im[b] * cosTable[w] - re[b] * sinTable[w];
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
  }
  const poveyWindow = new Float64Array(FRAME);
  for (let i = 0; i < FRAME; i++) poveyWindow[i] = Math.pow(0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FRAME - 1)), 0.85);
  const melBank = (function () {
    const mel = (f) => 1127 * Math.log(1 + f / 700);
    const low = mel(20), high = mel(RATE / 2 - 400);
    const delta = (high - low) / (MELS + 1);
    const bank = [];
    for (let m = 0; m < MELS; m++) {
      const left = low + m * delta, center = left + delta, right = center + delta;
      let first = -1;
      const weights = [];
      for (let i = 0; i < FFT / 2; i++) {
        const v = mel(i * RATE / FFT);
        if (v > left && v < right) {
          if (first < 0) first = i;
          weights.push(v <= center ? (v - left) / (center - left) : (right - v) / (right - center));
        }
      }
      bank.push({ first, weights: Float64Array.from(weights) });
    }
    return bank;
  })();
  const EPS = 1.1920928955078125e-07;
  /* samples: Float32Array 16 kHz trong [-1, 1] -> {data: Float32Array [frames * 80], frames}.
     Cùng tùy chọn với sherpa-onnx: snip_edges = false, cửa sổ Povey, bỏ thành phần một chiều, không dither. */
  function fbank(samples) {
    const n = samples.length;
    const frames = Math.floor((n + HOP / 2) / HOP);
    const data = new Float32Array(frames * MELS);
    const re = new Float64Array(FFT), im = new Float64Array(FFT);
    const power = new Float64Array(FFT / 2);
    for (let f = 0; f < frames; f++) {
      const start = f * HOP + HOP / 2 - FRAME / 2;
      re.fill(0); im.fill(0);
      let mean = 0;
      for (let i = 0; i < FRAME; i++) {
        let s = start + i;
        while (s < 0 || s >= n) s = s < 0 ? -s - 1 : 2 * n - 1 - s;          // soi gương ở hai đầu
        re[i] = samples[s];
        mean += re[i];
      }
      mean /= FRAME;
      for (let i = 0; i < FRAME; i++) re[i] -= mean;
      for (let i = FRAME - 1; i > 0; i--) re[i] -= 0.97 * re[i - 1];
      re[0] -= 0.97 * re[0];
      for (let i = 0; i < FRAME; i++) re[i] *= poveyWindow[i];
      fft(re, im);
      for (let i = 0; i < FFT / 2; i++) power[i] = re[i] * re[i] + im[i] * im[i];
      for (let m = 0; m < MELS; m++) {
        const { first, weights } = melBank[m];
        let energy = 0;
        for (let k = 0; k < weights.length; k++) energy += weights[k] * power[first + k];
        data[f * MELS + m] = Math.log(Math.max(energy, EPS));
      }
    }
    return { data, frames };
  }

  // ------------------------------------------------------ cắt đoạn theo quãng ngừng
  /* Quãng ngừng cần có để cắt, theo độ dài đoạn đang mở (giây): đoạn còn ngắn thì chờ ngừng lâu hơn để mô hình có đủ
     ngữ cảnh, đoạn đã dài thì ngừng một chút cũng cắt. Đã đo trên 37 phút tiếng Việt thật (FLEURS): cắt ở quãng ngừng
     0,5 giây làm sai 12,1% số từ, cắt theo bảng này còn 10,8%, đúng ranh giới từng câu là 9,8%. */
  const PAUSE_BY_LENGTH = [[5, 1.6], [10, 0.9], [16, 0.5], [19, 0.25], [Infinity, 0.1]];
  const MAX_SEGMENT = 22;          // giây; quá mức này thì cắt ở chỗ nhỏ tiếng nhất trong 6 giây cuối
  const HISTORY = 1000;            // khung 10 ms dùng để ước lượng mức ồn nền và mức tiếng nói (10 giây)
  const LEAD = 30;                 // khung im lặng giữ lại trước tiếng nói đầu tiên của đoạn
  const DEAD_DB = -70;             // nhỏ hơn mức này là im lặng tuyệt đối

  /* Nhận âm thanh 16 kHz từng khúc, trả về các đoạn đã khép. Đoạn: {samples, start (giây), pause (giây im lặng sau
     đoạn, 0 = bị cắt giữa chừng vì quá dài)}. Chỉ bỏ phần im lặng ở đầu đoạn, mọi thứ có tiếng đều được giữ. */
  class Segmenter {
    constructor() {
      this.parts = [];             // khúc âm thanh của đoạn đang mở
      this.length = 0;             // số mẫu của đoạn đang mở
      this.position = 0;           // số mẫu đã nhận từ đầu dòng
      this.rest = new Float32Array(0);
      this.levels = [];            // mức (dB, đã làm mượt) từng khung của đoạn đang mở
      this.recent = [];            // năng lượng thô 5 khung gần nhất
      this.history = [];
      this.floor = -60;
      this.quiet = -50;
      this.sinceStats = 0;
      this.quietRun = 0;
      this.heard = false;          // đoạn đang mở đã có tiếng chưa
      this.closed = [];
    }
    push(samples) {
      let input = samples;
      if (this.rest.length) {
        input = new Float32Array(this.rest.length + samples.length);
        input.set(this.rest);
        input.set(samples, this.rest.length);
      }
      const whole = Math.floor(input.length / HOP) * HOP;
      for (let at = 0; at < whole; at += HOP) this.frame(input.subarray(at, at + HOP));
      this.rest = input.slice(whole);
      return this.take();
    }
    take() {
      const out = this.closed;
      this.closed = [];
      return out;
    }
    frame(samples) {
      let sum = 0;
      for (let i = 0; i < HOP; i++) sum += samples[i] * samples[i];
      this.recent.push(sum / HOP);
      if (this.recent.length > 5) this.recent.shift();
      let mean = 0;
      for (const v of this.recent) mean += v;
      const level = 10 * Math.log10(mean / this.recent.length + 1e-10);
      this.history.push(level);
      if (this.history.length > HISTORY) this.history.shift();
      if (++this.sinceStats >= 20 || this.history.length < 20) this.updateStats();
      this.parts.push(samples.slice());
      this.length += HOP;
      this.position += HOP;
      this.levels.push(level);
      if (!this.heard) {
        if (level > Math.max(this.floor + 4, DEAD_DB)) this.heard = true;
        else if (this.parts.length > LEAD) this.dropLead(this.parts.length - LEAD);
      }
      this.quietRun = level < this.quiet ? this.quietRun + 1 : 0;
      if (!this.heard) return;
      const seconds = this.length / RATE;
      const need = PAUSE_BY_LENGTH.find((row) => seconds < row[0])[1];
      if (this.quietRun >= need * 100) {
        this.cut(this.levels.length - (this.quietRun >> 1), this.quietRun / 100);
      } else if (seconds >= MAX_SEGMENT) {
        // người nói không ngừng: cắt ở khung nhỏ tiếng nhất trong 6 giây cuối (chừa nửa giây sát mép)
        let best = this.levels.length - 50;
        for (let i = this.levels.length - 600; i < this.levels.length - 50; i++) if (this.levels[i] < this.levels[best]) best = i;
        this.cut(best, 0);
      }
    }
    updateStats() {
      this.sinceStats = 0;
      const sorted = Float32Array.from(this.history).sort();
      const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
      this.floor = at(0.1);
      const peak = at(0.95);
      this.quiet = Math.max(DEAD_DB, this.floor + Math.min(14, Math.max(4, 0.3 * (peak - this.floor))));
    }
    dropLead(frames) {
      this.parts.splice(0, frames);
      this.levels.splice(0, frames);
      this.length -= frames * HOP;
    }
    join(parts) {
      const out = new Float32Array(parts.length * HOP);
      parts.forEach((part, i) => out.set(part, i * HOP));
      return out;
    }
    /* Khép đoạn đang mở tại khung thứ `frame`; phần còn lại thành đầu của đoạn sau. */
    cut(frame, pause) {
      const start = (this.position - this.length) / RATE;
      const head = this.parts.slice(0, frame);
      this.parts = this.parts.slice(frame);
      this.levels = this.levels.slice(frame);
      this.length = this.parts.length * HOP;
      this.quietRun = Math.min(this.quietRun, this.parts.length);
      this.heard = pause === 0;                    // cắt giữa lời nói: đoạn sau đang có tiếng sẵn
      if (head.length) this.closed.push({ samples: this.join(head), start, pause });
    }
    /* Đoạn đang mở (để hiện chữ tạm trong lúc nói); null nếu chưa có tiếng. */
    open() {
      if (!this.heard || !this.parts.length) return null;
      return { samples: this.join(this.parts), start: (this.position - this.length) / RATE, pause: 0 };
    }
    /* Hết âm thanh (dừng ghi, tạm dừng, hết file): khép nốt đoạn đang mở. */
    flush() {
      if (this.rest.length) {
        const last = new Float32Array(HOP);
        last.set(this.rest);
        this.rest = new Float32Array(0);
        this.frame(last);
      }
      if (this.heard && this.parts.length) this.cut(this.parts.length, 1);
      this.parts = [];
      this.levels = [];
      this.length = 0;
      this.quietRun = 0;
      this.heard = false;
      return this.take();
    }
  }

  // ----------------------------------------------------------- giải mã transducer
  /* Giải mã tham lam, mỗi khung nhiều nhất một mảnh từ (như sherpa-onnx). run = {decoder(context: number[]) -> vec,
     joiner(frame, vec) -> Float32Array điểm từng mảnh}. Trả về [{id, frame}]. */
  async function decodeGreedy(encoded, frames, dim, run, options) {
    const opts = Object.assign({ contextSize: 2, blank: 0, unk: -1 }, options || {});
    const context = new Array(opts.contextSize - 1).fill(-1).concat(opts.blank);
    let predicted = await run.decoder(context);
    const out = [];
    for (let t = 0; t < frames; t++) {
      const scores = await run.joiner(encoded.subarray(t * dim, (t + 1) * dim), predicted);
      let best = 0;
      for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
      if (best === opts.blank || best === opts.unk) continue;
      out.push({ id: best, frame: t });
      context.shift();
      context.push(best);
      predicted = await run.decoder(context);
    }
    return out;
  }

  // ------------------------------------------------------------ mảnh từ -> từ -> câu
  /* tokens.txt: mỗi dòng "<mảnh> <số>". "▁" ở đầu mảnh là bắt đầu một từ mới. */
  class Tokenizer {
    constructor(text) {
      this.pieces = [];
      for (const line of String(text).split('\n')) {
        const m = /^(.*\S)\s+(\d+)\s*$/.exec(line);
        if (m) this.pieces[Number(m[2])] = m[1];
      }
      this.unk = this.pieces.indexOf('<unk>');
    }
    /* [{id, frame}] -> [{text, start (giây, tính từ đầu đoạn)}], chữ thường (mô hình viết hoa toàn bộ). */
    words(tokens) {
      const out = [];
      for (const { id, frame } of tokens) {
        const piece = this.pieces[id];
        if (!piece || /^<.*>$/.test(piece)) continue;
        const opens = piece.charAt(0) === '▁';
        const text = (opens ? piece.slice(1) : piece).normalize('NFC').toLocaleLowerCase('vi');
        if (opens || !out.length) out.push({ text, start: frame * FRAME_SECONDS });
        else out[out.length - 1].text += text;
      }
      return out.filter((word) => word.text.trim());
    }
  }

  /* Người nói còn ngập ngừng giữa câu, nhất là trước từ khó, nên chỉ nhìn quãng ngừng thì câu bị xé vụn. Quãng ngừng cần
     có để coi là hết câu (giây giữa đầu hai từ liền nhau, đã gồm độ dài của từ trước) còn tùy: câu mới có vài từ thì
     phải ngừng lâu, câu đã dài thì ngừng ngắn cũng được; đang dở ở từ nối ("của", "là", "để"...) hoặc từ sau là từ
     không mấy khi mở đầu câu ("lên", "được", "này"...) thì chưa phải hết câu; vừa nói "ạ", "nhé" thì gần như chắc là hết;
     người nói chậm thì mọi quãng đều dài ra. Các danh sách từ chọn theo số lần mở đầu/kết thúc câu trong văn bản thật. */
  const GAP_BY_WORDS = [[5, 1.8], [8, 1.2], [20, 1], [35, 0.8], [50, 0.55], [Infinity, 0.35]];
  const list = (text) => new Set(text.split(' '));
  const AFTER = [                  // từ trước quãng ngừng -> cộng thêm (giây)
    [list('và với của là thì mà để vì nên nếu khi do bởi tại từ cho trong bằng theo như hoặc rằng các những một mỗi mọi từng cái con chiếc '
      + 'bị được đã đang sẽ cần phải muốn không chưa rất cũng vẫn đều nhưng sự cuộc việc phần ngày tháng năm quý lúc thứ khoảng gần ở ừ ờ à ừm'), 1],
    [list('về có chỉ trên dưới ngoài quá hơn còn trước sau giữa đến tới anh chị em ông bà cô chú bạn cách'), 0.5],
  ];
  const BEFORE = [                 // từ sau quãng ngừng -> cộng thêm (giây)
    [list('của là được bị hơn nhất này kia ấy nữa hoặc lại rằng nhau cũng lên xuống ra đều bởi thì thứ'), 1.2],
    [list('và với mà để cho như nên nơi vì về trong bằng hay sẽ đã đang tại từ đến tới theo qua vào cùng vẫn rất lớn mới do khi trên'), 0.5],
  ];
  const CLOSING = list('ạ nhé nha nhỉ nhá');
  const extra = (table, word) => { const row = table.find((item) => item[0].has(word)); return row ? row[1] : 0; };
  const USUAL_GAP = 0.28;          // nhịp nói thường: giây giữa đầu hai từ
  const MAX_WORDS = 60;            // nói đều đều không nghỉ: tới đây thì chốt, dù ở đâu
  class Sentences {
    constructor(emit) {
      this.emit = emit;
      this.words = [];
      this.gaps = [];              // các quãng gần đây, để biết người này nói nhanh hay chậm
    }
    limit(next) {
      const count = this.words.length;
      if (count >= MAX_WORDS) return 0;
      const last = this.words[count - 1].text;
      let seconds = GAP_BY_WORDS.find((row) => count < row[0])[1];
      if (CLOSING.has(last)) seconds *= 0.5;
      else if (count < 35) seconds += extra(AFTER, last) + extra(BEFORE, next);
      const sorted = this.gaps.slice().sort((x, y) => x - y);
      const pace = sorted.length >= 10 ? sorted[sorted.length >> 1] / USUAL_GAP : 1;
      return seconds * Math.min(1.8, Math.max(0.8, pace));
    }
    /* words: từ của một đoạn, start: giây bắt đầu đoạn, until: chắc chắn chưa có từ nào khác cho tới giây này. */
    add(words, start, until) {
      for (const word of words) {
        const at = start + word.start;
        if (this.words.length) {
          const gap = at - this.words[this.words.length - 1].at;
          if (gap >= this.limit(word.text)) this.end();
          if (gap < 1) this.gaps.push(gap);
          if (this.gaps.length > 40) this.gaps.shift();
        }
        this.words.push({ text: word.text, at });
      }
      // đã ngừng đủ lâu: chốt luôn, khỏi chờ từ tiếp theo
      if (this.words.length && until - this.words[this.words.length - 1].at >= this.limit('')) this.end();
    }
    pending() { return this.words.map((word) => word.text).join(' '); }
    end() {
      const text = this.pending();
      this.words = [];
      if (text) this.emit(text);
    }
  }

  function toInt16(samples) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768)));
    return out;
  }
  function toFloat32(samples) {
    const out = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) out[i] = samples[i] / 32768;
    return out;
  }

  const api = { RATE, MELS, FRAME_SECONDS, MAX_SEGMENT, Resampler, fbank, Segmenter, decodeGreedy, Tokenizer, Sentences, toInt16, toFloat32 };
  root.M2MAsrCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
