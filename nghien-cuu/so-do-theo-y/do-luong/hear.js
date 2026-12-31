/* Cho bộ nhận dạng của app (asr-core.js + mô hình tiếng Việt đang dùng, chạy bằng WASM như trên điện thoại) nghe một file.
   node hear.js <file âm thanh> <out.json>   -> {segments: [{start, n, pause, rests, words: [{text, start}]}]} (từ chưa qua settleWords) */
'use strict';
const fs = require('fs');
const { spawnSync } = require('child_process');
const S = (process.env.M2M_LAB || __dirname + '/du-lieu').replace(/\/$/, '') + '/';
const core = require((process.env.M2M_THU || __dirname + '/../../..') + '/app/static/asr/asr-core.js');
const ort = require(S + 'npm/ort/package/dist/ort.wasm.min.js');
const M = S + 'model-vi/';
(async () => {
  const [, , file, outFile] = process.argv;
  const raw = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], { maxBuffer: 1 << 30 }).stdout;
  const samples = new Float32Array(raw.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = raw.readInt16LE(i * 2) / 32768;
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'error';
  const load = (name) => ort.InferenceSession.create(new Uint8Array(fs.readFileSync(M + name + '-epoch-12-avg-8.int8.onnx')), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  const [encoder, decoder, joiner] = [await load('encoder'), await load('decoder'), await load('joiner')];
  const tokenizer = new core.Tokenizer(fs.readFileSync(M + 'tokens.txt', 'utf8'));
  const seg = new core.Segmenter();
  const list = [];
  for (let at = 0; at < samples.length; at += 160000) list.push(...seg.push(samples.subarray(at, at + 160000)));
  list.push(...seg.flush());
  const begun = Date.now();
  const segments = [];
  for (const item of list) {
    const padded = new Float32Array(item.samples.length + Math.round(0.3 * core.RATE));
    padded.set(item.samples);
    const { data, frames } = core.fbank(padded);
    let words = [];
    if (frames >= 12) {
      const enc = await encoder.run({ [encoder.inputNames[0]]: new ort.Tensor('float32', data, [1, frames, core.MELS]), [encoder.inputNames[1]]: new ort.Tensor('int64', BigInt64Array.from([BigInt(frames)]), [1]) });
      const out = enc[encoder.outputNames[0]];
      const count = Math.min(out.dims[1], Number(enc[encoder.outputNames[1]].data[0]));
      const tokens = await core.decodeGreedy(out.data, count, out.dims[2], {
        async decoder(context) { return (await decoder.run({ [decoder.inputNames[0]]: new ort.Tensor('int64', BigInt64Array.from(context, (v) => BigInt(v)), [1, 2]) }))[decoder.outputNames[0]]; },
        async joiner(frame, predicted) { return (await joiner.run({ [joiner.inputNames[0]]: new ort.Tensor('float32', frame, [1, out.dims[2]]), [joiner.inputNames[1]]: predicted }))[joiner.outputNames[0]].data; },
      }, { contextSize: 2, unk: tokenizer.unk });
      words = tokenizer.words(tokens);
    }
    segments.push({ start: item.start, n: item.samples.length, pause: item.pause, rests: item.rests, words });
  }
  fs.writeFileSync(outFile, JSON.stringify({ seconds: samples.length / 16000, segments }));
  console.log(outFile, (samples.length / 16000).toFixed(0) + 's', 'mat', ((Date.now() - begun) / 1000).toFixed(0) + 's', segments.length, 'doan');
})();
