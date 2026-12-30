/* Đọc file ghi âm có sẵn thành âm thanh thô, TỪNG KHÚC khoảng một phút.

   Trình duyệt chỉ có decodeAudioData: giải mã cả file một lần, một giờ ghi âm chiếm vài trăm MB và làm iPhone tắt trang.
   Ở đây file được cắt theo đúng ranh giới gói âm thanh rồi mới giải mã từng khúc, nên file dài mấy tiếng cũng chỉ tốn bộ
   nhớ của một khúc:
   - m4a/mp4/mov (Ghi âm của iPhone, ứng dụng ghi âm Android, video): đọc bảng gói trong hộp moov (hoặc moof), chép các
     gói của khúc vào một file mp4 nhỏ có cùng phần mô tả định dạng;
   - mp3, aac: cắt ở đầu khung;
   - wav: đọc thẳng, không cần giải mã;
   - dạng khác (ogg, webm, flac, caf...): giải mã cả file một lần.

   const audio = await M2MAudioFile.open(file);        // {kind, duration (giây, 0 = chưa biết)}
   for await (const { samples, rate } of audio.chunks()) ...   // samples: Float32Array một kênh */
(function (root) {
  'use strict';
  const RATE = 16000;
  const CHUNK_SECONDS = 60;
  const WINDOW = 1 << 20;           // đọc file từng 1 MB

  function formatError(detail) {
    const error = new Error(detail || 'không đọc được file âm thanh');
    error.code = 'format';
    return error;
  }

  // -------------------------------------------------------------- đọc file theo khúc
  class Reader {
    constructor(file) {
      this.file = file;
      this.size = file.size;
      this.at = 0;
      this.data = new Uint8Array(0);
    }
    /* `length` byte từ `offset` (ít hơn nếu hết file). Đọc trước cả cửa sổ để không gọi file.slice cho từng gói nhỏ;
       exact = chỉ đọc đúng phần cần (video: tiếng nằm rải rác giữa những khối hình lớn). */
    async bytes(offset, length, exact) {
      const end = Math.min(this.size, offset + length);
      if (offset >= end) return new Uint8Array(0);
      if (offset < this.at || end > this.at + this.data.length) {
        const stop = exact ? end : Math.min(this.size, Math.max(end, offset + WINDOW));
        this.data = new Uint8Array(await this.file.slice(offset, stop).arrayBuffer());
        this.at = offset;
      }
      return this.data.subarray(offset - this.at, end - this.at);
    }
  }
  function u32(b, i) { return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0; }
  function u16(b, i) { return (b[i] << 8) | b[i + 1]; }
  function u64(b, i) { return u32(b, i) * 4294967296 + u32(b, i + 4); }
  function name4(b, i) { return String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]); }

  // ----------------------------------------------------------------- giải mã một khúc
  let decoder = null;
  function decodeContext() {
    if (decoder) return decoder;
    const Offline = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    if (!Offline) throw formatError('trình duyệt không giải mã được âm thanh');
    // giải mã thẳng về 16 kHz: đúng thứ bộ nhận dạng cần và tốn ít bộ nhớ nhất
    try { decoder = new Offline(1, 1, RATE); } catch (_) { decoder = new Offline(1, 1, 44100); }
    return decoder;
  }
  function decode(bytes) {
    const buffer = bytes.buffer.byteLength === bytes.byteLength ? bytes.buffer : bytes.slice().buffer;
    return new Promise((resolve, reject) => {
      const fail = (err) => reject(formatError(err && err.message));
      try {
        // Safari cũ chỉ có dạng gọi lại (callback), bản mới trả thêm promise: nhận cả hai
        const promise = decodeContext().decodeAudioData(buffer, resolve, fail);
        if (promise && typeof promise.then === 'function') promise.then(resolve, fail);
      } catch (err) { fail(err); }
    });
  }
  function mono(audio) {
    const first = audio.getChannelData(0);
    if (audio.numberOfChannels === 1) return first;
    const out = new Float32Array(first.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const data = audio.getChannelData(c);
      for (let i = 0; i < out.length; i++) out[i] += data[i] / audio.numberOfChannels;
    }
    return out;
  }
  /* Khúc giải mã có thêm vài gói đứng trước (bộ giải mã cần chúng để khởi động): chỉ giữ `seconds` giây cuối. */
  function tail(audio, seconds, first) {
    const samples = mono(audio);
    const want = Math.round(seconds * audio.sampleRate);
    if (first || samples.length <= want) return { samples, rate: audio.sampleRate };
    return { samples: samples.slice(samples.length - want), rate: audio.sampleRate };
  }

  // ---------------------------------------------------------------- m4a, mp4, mov
  const MAX_PACKETS_PER_SECOND = 500;   // nhiều hơn là âm thanh thô (mỗi "gói" một mẫu): giải mã cả file
  /* Các hộp con trong b[from, to): [{type, start, body, end}]. */
  function boxes(b, from, to) {
    const out = [];
    let at = from;
    while (at + 8 <= to) {
      let size = u32(b, at);
      let head = 8;
      if (size === 1) { size = u64(b, at + 8); head = 16; } else if (size === 0) size = to - at;
      if (size < head || at + size > to) break;
      out.push({ type: name4(b, at + 4), start: at, body: at + head, end: at + size });
      at += size;
    }
    return out;
  }
  function find(b, box, path) {
    let current = box;
    for (const type of path) {
      if (!current) return null;
      current = boxes(b, current.body, current.end).find((child) => child.type === type) || null;
    }
    return current;
  }
  /* Bảng gói âm thanh của một track trong moov: sizes, offsets, durations (theo timescale). */
  function readTrack(b, trak) {
    const hdlr = find(b, trak, ['mdia', 'hdlr']);
    if (!hdlr || name4(b, hdlr.body + 8) !== 'soun') return null;
    const mdhd = find(b, trak, ['mdia', 'mdhd']);
    const tkhd = find(b, trak, ['tkhd']);
    const stbl = find(b, trak, ['mdia', 'minf', 'stbl']);
    const stsd = stbl && find(b, stbl, ['stsd']);
    if (!mdhd || !tkhd || !stsd) return null;
    const track = {
      id: u32(b, tkhd.body + (b[tkhd.body] === 1 ? 20 : 12)),
      timescale: u32(b, mdhd.body + (b[mdhd.body] === 1 ? 20 : 12)) || 1,
      stsd: b.slice(stsd.start, stsd.end),
      sizes: [], offsets: [], durations: [],
    };
    const stsz = find(b, stbl, ['stsz']), stz2 = find(b, stbl, ['stz2']);
    const stsc = find(b, stbl, ['stsc']), stts = find(b, stbl, ['stts']);
    const stco = find(b, stbl, ['stco']), co64 = find(b, stbl, ['co64']);
    if (stsz) {
      const fixed = u32(b, stsz.body + 4), count = u32(b, stsz.body + 8);
      const seconds = (b[mdhd.body] === 1 ? u64(b, mdhd.body + 24) : u32(b, mdhd.body + 16)) / track.timescale;
      if (fixed && count > MAX_PACKETS_PER_SECOND * Math.max(1, seconds)) return null;
      for (let i = 0; i < count; i++) track.sizes.push(fixed || u32(b, stsz.body + 12 + 4 * i));
    } else if (stz2) {
      const bits = b[stz2.body + 7], count = u32(b, stz2.body + 8);
      for (let i = 0; i < count; i++) {
        const at = stz2.body + 12 + Math.floor(i * bits / 8);
        track.sizes.push(bits === 16 ? u16(b, at) : bits === 8 ? b[at] : (i % 2 ? b[at] & 15 : b[at] >> 4));
      }
    }
    if (stts) {
      const entries = u32(b, stts.body + 4);
      for (let e = 0; e < entries; e++) {
        const count = u32(b, stts.body + 8 + 8 * e), delta = u32(b, stts.body + 12 + 8 * e);
        for (let i = 0; i < count && track.durations.length < track.sizes.length; i++) track.durations.push(delta);
      }
    }
    const list = stco || co64;
    if (list && stsc) {
      const chunkCount = u32(b, list.body + 4), runs = u32(b, stsc.body + 4);
      let sample = 0, run = 0;
      for (let c = 0; c < chunkCount && sample < track.sizes.length; c++) {
        while (run + 1 < runs && u32(b, stsc.body + 8 + 12 * (run + 1)) <= c + 1) run += 1;
        const per = runs ? u32(b, stsc.body + 12 + 12 * run) : 0;
        let offset = stco ? u32(b, stco.body + 8 + 4 * c) : u64(b, co64.body + 8 + 8 * c);
        for (let i = 0; i < per && sample < track.sizes.length; i++) {
          track.offsets.push(offset);
          offset += track.sizes[sample];
          sample += 1;
        }
      }
    }
    return track;
  }
  /* File chia mảnh (MediaRecorder của Safari ghi kiểu này): gói nằm trong các hộp moof rải khắp file. */
  function readFragment(b, moof, at, track, defaults) {
    for (const traf of boxes(b, moof.body, moof.end).filter((box) => box.type === 'traf')) {
      const tfhd = find(b, traf, ['tfhd']);
      if (!tfhd || u32(b, tfhd.body + 4) !== track.id) continue;
      const flags = u32(b, tfhd.body) & 0xffffff;
      let p = tfhd.body + 8;
      let base = at;
      if (flags & 0x1) { base = u64(b, p); p += 8; }
      if (flags & 0x2) p += 4;
      let duration = defaults.duration, size = defaults.size;
      if (flags & 0x8) { duration = u32(b, p); p += 4; }
      if (flags & 0x10) { size = u32(b, p); p += 4; }
      let next = base;
      for (const trun of boxes(b, traf.body, traf.end).filter((box) => box.type === 'trun')) {
        const tf = u32(b, trun.body) & 0xffffff;
        const count = u32(b, trun.body + 4);
        let q = trun.body + 8;
        if (tf & 0x1) { next = base + (u32(b, q) | 0); q += 4; }
        if (tf & 0x4) q += 4;
        for (let i = 0; i < count; i++) {
          let d = duration, s = size;
          if (tf & 0x100) { d = u32(b, q); q += 4; }
          if (tf & 0x200) { s = u32(b, q); q += 4; }
          if (tf & 0x400) q += 4;
          if (tf & 0x800) q += 4;
          track.sizes.push(s);
          track.offsets.push(next);
          track.durations.push(d);
          next += s;
        }
      }
    }
  }
  async function parseMp4(reader) {
    let track = null, ftyp = null;
    const defaults = { duration: 0, size: 0 };
    let at = 0;
    while (at + 8 <= reader.size) {
      const head = await reader.bytes(at, 16);
      if (head.length < 8) break;
      let size = u32(head, 0);
      const type = name4(head, 4);
      if (size === 1 && head.length >= 16) size = u64(head, 8);
      else if (size === 0) size = reader.size - at;
      if (size < 8) break;
      if (type === 'ftyp') ftyp = (await reader.bytes(at, size)).slice();
      else if (type === 'moov') {
        const b = (await reader.bytes(at, size)).slice();
        const moov = { body: 8, end: b.length };
        // iPhone đời mới ghi kèm một track âm thanh không gian (apac) mà trình duyệt không giải mã được: ưu tiên AAC, ALAC
        const rank = (candidate) => { const at = ['mp4a', 'alac'].indexOf(name4(candidate.stsd, 20)); return at < 0 ? 9 : at; };
        for (const box of boxes(b, moov.body, moov.end)) {
          const candidate = box.type === 'trak' ? readTrack(b, box) : null;
          if (candidate && (!track || rank(candidate) < rank(track))) track = candidate;
        }
        const mvex = find(b, moov, ['mvex']);
        if (mvex && track) {
          for (const trex of boxes(b, mvex.body, mvex.end)) {
            if (trex.type === 'trex' && u32(b, trex.body + 4) === track.id) {
              defaults.duration = u32(b, trex.body + 12);
              defaults.size = u32(b, trex.body + 16);
            }
          }
        }
      } else if (type === 'moof' && track) {
        const b = (await reader.bytes(at, size)).slice();
        readFragment(b, { body: 8, end: b.length }, at, track, defaults);
      }
      at += size;
    }
    if (!track || !track.sizes.length || track.offsets.length !== track.sizes.length) return null;
    while (track.durations.length < track.sizes.length) track.durations.push(track.durations[track.durations.length - 1] || 1024);
    track.ftyp = ftyp;
    return track;
  }
  function concat(parts) {
    let length = 0;
    for (const part of parts) length += part.length;
    const out = new Uint8Array(length);
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length; }
    return out;
  }
  function be32(...values) {
    const out = new Uint8Array(values.length * 4);
    const view = new DataView(out.buffer);
    values.forEach((v, i) => view.setUint32(i * 4, v >>> 0));
    return out;
  }
  function box(type, ...parts) {
    const body = concat(parts);
    return concat([be32(body.length + 8), Uint8Array.from(type, (c) => c.charCodeAt(0)), body]);
  }
  const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
  /* File mp4 nhỏ chứa các gói [from, to) của track. */
  function miniMp4(track, from, to, media) {
    const count = to - from;
    const stts = [];
    let total = 0;
    for (let i = from; i < to; i++) {
      const d = track.durations[i];
      total += d;
      if (stts.length && stts[stts.length - 1] === d) stts[stts.length - 2] += 1;
      else stts.push(1, d);
    }
    const ftyp = track.ftyp || box('ftyp', Uint8Array.from('M4A \0\0\0\0M4A mp42isom', (c) => c.charCodeAt(0)));
    const moov = (offset) => box('moov',
      box('mvhd', be32(0, 0, 0, track.timescale, total, 0x10000, 0x01000000, 0, 0, ...MATRIX, 0, 0, 0, 0, 0, 0, 2)),
      box('trak',
        box('tkhd', be32(7, 0, 0, 1, 0, total, 0, 0, 0, 0x01000000, ...MATRIX, 0, 0)),
        box('mdia',
          box('mdhd', be32(0, 0, 0, track.timescale, total, 0x55c40000)),
          box('hdlr', be32(0, 0, 0x736f756e, 0, 0, 0), new Uint8Array(1)),
          box('minf',
            box('smhd', be32(0, 0)),
            box('dinf', box('dref', be32(0, 1), box('url ', be32(1)))),
            box('stbl', track.stsd,
              box('stts', be32(0, stts.length / 2, ...stts)),
              box('stsc', be32(0, 1, 1, count, 1)),
              box('stsz', be32(0, 0, count), be32(...track.sizes.slice(from, to))),
              box('stco', be32(0, 1, offset)))))));
    const offset = ftyp.length + moov(0).length + 8;
    return concat([ftyp, moov(offset), be32(media.length + 8), Uint8Array.from('mdat', (c) => c.charCodeAt(0)), media]);
  }
  function mp4Source(reader, track) {
    const total = track.durations.reduce((sum, d) => sum + d, 0) / track.timescale;
    return {
      kind: 'mp4',
      duration: total,
      async* chunks() {
        const PREROLL = 4;            // gói đứng trước để bộ giải mã AAC khởi động
        let from = 0;
        while (from < track.sizes.length) {
          let to = from, ticks = 0;
          while (to < track.sizes.length && ticks < CHUNK_SECONDS * track.timescale) ticks += track.durations[to++];
          const start = Math.max(0, from - PREROLL);
          const parts = [];
          for (let i = start; i < to;) {
            // các gói nằm liền nhau trong file thì đọc một lần
            let j = i + 1, end = track.offsets[i] + track.sizes[i];
            while (j < to && track.offsets[j] === end) end += track.sizes[j++];
            parts.push((await reader.bytes(track.offsets[i], end - track.offsets[i], true)).slice());
            i = j;
          }
          const audio = await decode(miniMp4(track, start, to, concat(parts)));
          yield tail(audio, ticks / track.timescale, start === from);
          from = to;
        }
      },
    };
  }

  // ------------------------------------------------------------------- mp3, aac
  const MP3_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  const MP3_KBPS = {
    v1l1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    v1l2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    v1l3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
    v2l1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    v2l3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  };
  const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  /* Khung mp3 (hoặc aac ADTS) bắt đầu ở b[i]: {size, seconds, tag}; null nếu không phải đầu khung. */
  function mp3Frame(b, i) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
    const version = (b[i + 1] >> 3) & 3, layer = 4 - ((b[i + 1] >> 1) & 3);
    const index = b[i + 2] >> 4, rateIndex = (b[i + 2] >> 2) & 3, padding = (b[i + 2] >> 1) & 1;
    if (version === 1 || layer === 4 || index === 0 || index === 15 || rateIndex === 3) return null;
    const rate = MP3_RATES[version][rateIndex];
    const kbps = MP3_KBPS[version === 3 ? `v1l${layer}` : layer === 1 ? 'v2l1' : 'v2l3'][index];
    if (layer === 1) return { size: (Math.floor(12000 * kbps / rate) + padding) * 4, seconds: 384 / rate, key: `${version}${layer}${rate}` };
    const samples = layer === 3 && version !== 3 ? 576 : 1152;
    return { size: Math.floor(samples / 8 * kbps * 1000 / rate) + padding, seconds: samples / rate, key: `${version}${layer}${rate}` };
  }
  function adtsFrame(b, i) {
    if (b[i] !== 0xff || (b[i + 1] & 0xf6) !== 0xf0) return null;
    const rate = AAC_RATES[(b[i + 2] >> 2) & 15];
    const size = ((b[i + 3] & 3) << 11) | (b[i + 4] << 3) | (b[i + 5] >> 5);
    if (!rate || size < 7) return null;
    return { size, seconds: 1024 * ((b[i + 6] & 3) + 1) / rate, key: `aac${rate}` };
  }
  async function parseFrames(reader, frameAt) {
    let at = 0;
    const id3 = await reader.bytes(0, 10);
    if (id3.length === 10 && id3[0] === 0x49 && id3[1] === 0x44 && id3[2] === 0x33) {
      at = 10 + ((id3[6] & 127) << 21 | (id3[7] & 127) << 14 | (id3[8] & 127) << 7 | (id3[9] & 127)) + (id3[5] & 16 ? 10 : 0);
    }
    const offsets = [], seconds = [];
    let key = '', end = at, skipped = 0;
    while (at + 10 <= reader.size) {
      const head = await reader.bytes(at, 10);
      const frame = frameAt(head, 0);
      let good = !!frame && (!key || frame.key === key);
      if (good && !key) {
        // khung đầu tiên: phải thấy một khung nữa ngay sau nó mới chắc là đúng định dạng
        const next = await reader.bytes(at + frame.size, 10);
        const follow = next.length === 10 ? frameAt(next, 0) : null;
        good = at + frame.size >= reader.size || (!!follow && follow.key === frame.key);
      }
      if (!good) {
        at += 1;
        if (++skipped > 65536) { if (offsets.length) break; return null; }   // hết phần âm thanh, hoặc không phải dạng này
        continue;
      }
      key = frame.key;
      skipped = 0;
      offsets.push(at);
      seconds.push(frame.seconds);
      at += frame.size;
      end = Math.min(at, reader.size);
    }
    return offsets.length > 2 ? { offsets, seconds, end } : null;
  }
  function frameSource(reader, kind, info) {
    return {
      kind,
      duration: info.seconds.reduce((sum, s) => sum + s, 0),
      async* chunks() {
        const PREROLL = kind === 'mp3' ? 12 : 4;    // mp3 mượn dữ liệu của các khung trước (bit reservoir)
        let from = 0;
        while (from < info.offsets.length) {
          let to = from, seconds = 0;
          while (to < info.offsets.length && seconds < CHUNK_SECONDS) seconds += info.seconds[to++];
          const start = Math.max(0, from - PREROLL);
          const stop = to < info.offsets.length ? info.offsets[to] : info.end;
          const audio = await decode((await reader.bytes(info.offsets[start], stop - info.offsets[start])).slice());
          yield tail(audio, seconds, start === from);
          from = to;
        }
      },
    };
  }

  // ------------------------------------------------------------------------ wav
  async function parseWav(reader) {
    let format = null, at = 12;
    while (at + 8 <= reader.size) {
      const head = await reader.bytes(at, 8);
      const id = name4(head, 0);
      const size = (head[4] | (head[5] << 8) | (head[6] << 16) | (head[7] << 24)) >>> 0;
      if (id === 'fmt ') {
        const b = (await reader.bytes(at + 8, Math.min(size, 40))).slice();
        const view = new DataView(b.buffer);
        let tag = view.getUint16(0, true);
        if (tag === 0xfffe && b.length >= 26) tag = view.getUint16(24, true);
        format = { tag, channels: view.getUint16(2, true), rate: view.getUint32(4, true), align: view.getUint16(12, true), bits: view.getUint16(14, true) };
      } else if (id === 'data' && format) {
        const start = at + 8;
        // máy ghi ngắt giữa chừng để lại độ dài 0 hoặc 0xffffffff: lấy tới hết file
        const length = size === 0 || size === 0xffffffff ? reader.size - start : Math.min(size, reader.size - start);
        return Object.assign(format, { start, length });
      }
      at += 8 + size + (size & 1);
    }
    return null;
  }
  const PCM_READERS = {
    '1:8': (v, i) => (v.getUint8(i) - 128) / 128,
    '1:16': (v, i) => v.getInt16(i, true) / 32768,
    '1:24': (v, i) => ((v.getUint8(i) | (v.getUint8(i + 1) << 8) | (v.getInt8(i + 2) << 16)) / 8388608),
    '1:32': (v, i) => v.getInt32(i, true) / 2147483648,
    '3:32': (v, i) => v.getFloat32(i, true),
    '3:64': (v, i) => v.getFloat64(i, true),
    '6:8': (v, i) => {                                   // A-law (máy ghi âm điện thoại)
      const a = v.getUint8(i) ^ 0x55;
      const e = (a >> 4) & 7;
      const m = ((a & 15) << 4) + 8;
      return (a & 128 ? 1 : -1) * (e ? (m + 256) << (e - 1) : m) / 32768;
    },
    '7:8': (v, i) => {                                   // mu-law
      const u = ~v.getUint8(i) & 255;
      const value = ((((u & 15) << 3) + 132) << ((u >> 4) & 7)) - 132;
      return (u & 128 ? -value : value) / 32768;
    },
  };
  function wavSource(reader, wav) {
    const read = PCM_READERS[`${wav.tag}:${wav.bits}`];
    if (!read || !wav.channels || !wav.rate || !wav.align) return null;
    const width = wav.bits / 8;
    return {
      kind: 'wav',
      duration: wav.length / wav.align / wav.rate,
      async* chunks() {
        const step = Math.max(1, Math.floor(30 * wav.rate)) * wav.align;
        for (let at = 0; at + wav.align <= wav.length; at += step) {
          const b = await reader.bytes(wav.start + at, Math.min(step, wav.length - at));
          const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
          const samples = new Float32Array(Math.floor(b.length / wav.align));
          for (let i = 0; i < samples.length; i++) {
            let sum = 0;
            for (let c = 0; c < wav.channels; c++) sum += read(view, i * wav.align + c * width);
            samples[i] = sum / wav.channels;
          }
          yield { samples, rate: wav.rate };
        }
      },
    };
  }

  // ------------------------------------------------------------- giải mã cả file
  function wholeSource(file, kind) {
    return {
      kind: kind || 'whole',
      duration: 0,
      async* chunks() {
        const audio = await decode(new Uint8Array(await file.arrayBuffer()));
        this.duration = audio.duration;
        const samples = mono(audio);
        const step = CHUNK_SECONDS * audio.sampleRate;
        for (let at = 0; at < samples.length; at += step) yield { samples: samples.slice(at, at + step), rate: audio.sampleRate };
      },
    };
  }

  /* Nguồn cắt khúc, nhưng khúc đầu tiên không giải mã được (định dạng lạ bên trong) thì thử giải mã cả file. */
  function withFallback(source, file) {
    return {
      kind: source.kind,
      duration: source.duration,
      async* chunks() {
        const pieces = source.chunks();
        let first;
        try {
          first = await pieces.next();
        } catch (err) {
          if (!err || err.code !== 'format') throw err;
          const whole = wholeSource(file, 'whole');
          for await (const piece of whole.chunks()) { this.duration = whole.duration; yield piece; }
          return;
        }
        if (first.done) return;
        yield first.value;
        yield* pieces;
      },
    };
  }

  async function open(file) {
    const reader = new Reader(file);
    const head = (await reader.bytes(0, 12)).slice();
    if (head.length < 12) throw formatError('file quá ngắn');
    if (name4(head, 0) === 'RIFF' && name4(head, 8) === 'WAVE') {
      const wav = await parseWav(reader);
      const source = wav && wavSource(reader, wav);
      return source || wholeSource(file);
    }
    if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(name4(head, 4))) {
      const track = await parseMp4(reader).catch(() => null);
      return track ? withFallback(mp4Source(reader, track), file) : wholeSource(file);
    }
    const adts = adtsFrame(head, 0);
    const isId3 = head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33;
    if (adts || mp3Frame(head, 0) || isId3 || /\.(mp3|aac)$/i.test(file.name || '')) {
      const info = adts ? null : await parseFrames(reader, mp3Frame);
      if (info) return withFallback(frameSource(reader, 'mp3', info), file);
      const aac = await parseFrames(reader, adtsFrame);
      if (aac) return withFallback(frameSource(reader, 'aac', aac), file);
    }
    return wholeSource(file);
  }

  const api = { open, CHUNK_SECONDS };
  root.M2MAudioFile = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = Object.assign({ parseMp4, parseFrames, mp3Frame, adtsFrame, Reader, miniMp4 }, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
