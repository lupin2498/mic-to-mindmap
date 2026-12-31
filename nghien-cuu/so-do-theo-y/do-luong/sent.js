/* kết quả nghe -> câu của app kèm mốc giây và quãng dừng: node sent.js <id>... -> sent-<id>.json (app từ bản có sentences.js) */
const fs = require('fs'), D = (process.env.M2M_LAB || __dirname + '/du-lieu').replace(/\/$/, '') + '/vitalk/', P = (process.env.M2M_THU || __dirname + '/../../..') + '/app/static/';
const core = require(P + 'asr/asr-core.js'), Sentences = require(P + 'sentences.js');
for (const id of process.argv.slice(2)) {
  const h = JSON.parse(fs.readFileSync(D + `hear-${id}.json`)); const out = [], at = []; let done = 0;
  // Sentences chỉ báo (câu, quãng dừng); đếm từ để biết giây bắt đầu từ đầu và từ cuối của câu
  const S = new Sentences((text, gap) => { const n = text.split(' ').length; out.push({ text, start: at[done], end: at[done + n - 1], gap }); done += n; });
  for (const s of h.segments) {
    const words = core.settleWords(s.words, s.rests || []);
    for (const w of words) at.push(s.start + w.start);
    S.add(words, s.start, s.start + s.n / core.RATE + s.pause / 2);
  }
  S.end();
  fs.writeFileSync(D + `sent-${id}.json`, JSON.stringify(out));
  console.log(id, out.length, 'cau');
}
