/* Đo mọi quãng im lặng trong một file âm thanh bằng đúng bộ dò tiếng nói của app (asr-core.js, lớp Segmenter).
   node pauses.js <list.json> <out.json> <part> <parts>
   list.json: [{id, file}]; out: {id: {duration, pauses: [[start, end], ...]}} (quãng >= 0,15 giây) */
'use strict';
const fs = require('fs');
const { spawn } = require('child_process');
const core = require((process.env.M2M_THU || __dirname + '/../../..') + '/app/static/asr/asr-core.js');

class Meter extends core.Segmenter {
  constructor() { super(); this.runs = []; this.at = 0; this.begin = -1; }
  frame(samples) {
    super.frame(samples);
    const quiet = this.quietRun > 0;
    if (quiet && this.begin < 0) this.begin = this.at;
    if (!quiet && this.begin >= 0) { this.note(); this.begin = -1; }
    this.at += 1;
  }
  // cắt đoạn không được đụng tới việc đếm: quietRun giữ nguyên qua chỗ cắt
  cut(frame, pause) { const run = this.quietRun; super.cut(frame, pause); this.quietRun = run; }
  note() { if (this.at - this.begin >= 15) this.runs.push([this.begin / 100, this.at / 100]); }
  end() { if (this.begin >= 0) this.note(); return this.runs; }
}
function measure(file) {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const meter = new Meter();
    let rest = Buffer.alloc(0);
    ff.stdout.on('data', (chunk) => {
      const all = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      const n = all.length >> 1;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = all.readInt16LE(i * 2) / 32768;
      rest = all.subarray(n * 2);
      meter.push(out);
      meter.closed = [];
    });
    ff.on('close', (code) => (code ? reject(new Error('ffmpeg ' + code)) : resolve({ duration: meter.at / 100, pauses: meter.end() })));
    ff.on('error', reject);
  });
}
(async () => {
  const [, , listFile, outFile, part, parts] = process.argv;
  const list = JSON.parse(fs.readFileSync(listFile, 'utf8')).filter((_, i) => i % Number(parts) === Number(part));
  const out = {};
  for (const item of list) {
    try { out[item.id] = await measure(item.file); } catch (err) { console.error(item.id, err.message); }
  }
  fs.writeFileSync(outFile, JSON.stringify(out));
})();
