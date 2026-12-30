/* kết quả nghe -> câu của app kèm mốc giây và quãng dừng: node sent.js <id> -> sent-<id>.json */
const fs = require('fs'), D = (process.env.M2M_LAB || __dirname + '/du-lieu').replace(/\/$/, '') + '/vitalk/', core = require((process.env.M2M_THU || __dirname + '/../../..') + '/app/static/asr/asr-core.js');
for (const id of process.argv.slice(2)) {
  const h = JSON.parse(fs.readFileSync(D + `hear-${id}.json`)); const out = [];
  const S = new core.Sentences((text, info) => out.push({ text, ...info }));
  for (const s of h.segments) S.add(s.words, s.start, s.start + s.n / core.RATE + s.pause / 2);
  S.end();
  fs.writeFileSync(D + `sent-${id}.json`, JSON.stringify(out));
  console.log(id, out.length, 'cau');
}
