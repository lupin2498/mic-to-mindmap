/* Ghép các từ vừa nhận dạng thành câu theo quãng người nói ngừng, kèm quãng im lặng trước mỗi câu (engine.joinUtterances dựa
   vào đó để tách ý). Dùng cho bộ nhận dạng chạy trong trang (asr/asr-worker.js) và cho file ghi âm mà ứng dụng iPhone nhận
   dạng (speech.js). Không đụng tới DOM nên chạy được trong Web Worker lẫn trong Node (tests/js/asr_test.js). */
(function (root) {
  'use strict';
  /* Người nói còn ngập ngừng giữa câu, nhất là trước từ khó, nên chỉ nhìn quãng ngừng thì câu bị xé vụn. Quãng ngừng cần
     có để coi là hết câu (giây giữa đầu hai từ liền nhau, đã gồm độ dài của từ trước) còn tùy: câu mới có vài từ thì
     phải ngừng lâu, câu đã dài thì ngừng ngắn cũng được; đang dở ở từ nối ("của", "là", "để"...) hoặc từ sau là từ
     không mấy khi mở đầu câu ("lên", "được", "này", "nhé"...) thì chưa phải hết câu; vừa nói "ạ", "nhé" thì gần như chắc là hết;
     người nói chậm thì mọi quãng đều dài ra. Các danh sách từ chọn theo số lần mở đầu/kết thúc câu trong văn bản thật. */
  const GAP_BY_WORDS = [[5, 2.2], [8, 1.45], [20, 1.2], [35, 0.95], [50, 0.65], [Infinity, 0.4]];
  const list = (text) => new Set(text.split(' '));
  const AFTER = [                  // từ trước quãng ngừng -> cộng thêm (giây)
    [list('và với của là thì mà để vì nên nếu khi do bởi tại từ cho trong bằng theo như hoặc rằng các những một mỗi mọi từng cái con chiếc '
      + 'bị được đã đang sẽ cần phải muốn không chưa rất cũng vẫn đều nhưng sự cuộc việc phần ngày tháng năm quý lúc thứ khoảng gần ở ừ ờ à ừm'), 1],
    [list('về có chỉ trên dưới ngoài quá hơn còn trước sau giữa đến tới anh chị em ông bà cô chú bạn cách'), 0.5],
  ];
  const BEFORE = [                 // từ sau quãng ngừng -> cộng thêm (giây)
    [list('của là được bị hơn nhất này kia ấy nữa hoặc lại rằng nhau cũng lên xuống ra đều bởi thì thứ ạ nhé nha nhỉ nhá'), 1.2],
    [list('và với mà để cho như nên nơi vì về trong bằng hay sẽ đã đang tại từ đến tới theo qua vào cùng vẫn rất lớn mới do khi trên'), 0.5],
  ];
  const CLOSING = list('ạ nhé nha nhỉ nhá');
  const STOP = /[.!?…]$/;          // bộ nhận dạng của iPhone tự thêm dấu câu
  const extra = (table, word) => { const row = table.find((item) => item[0].has(word.toLowerCase())); return row ? row[1] : 0; };
  const bonus = (word) => (STOP.test(word) ? 1 : CLOSING.has(word) ? 0.15 : 0);
  const USUAL_GAP = 0.28;          // nhịp nói thường: giây giữa đầu hai từ
  const MAX_WORDS = 60;            // nói đều đều không nghỉ: tới đây thì phải chốt
  const WORD_SECONDS = 0.25;       // độ dài một từ: mốc của từ là lúc nó bắt đầu, trừ đi để còn lại quãng im lặng
  class Sentences {
    constructor(emit) {
      this.emit = emit;            // (câu, số giây im lặng ngay trước nó; 0 nếu không biết)
      this.words = [];
      this.gaps = [];              // các quãng gần đây, để biết người này nói nhanh hay chậm
      this.lastAt = null;          // từ cuối của câu trước
    }
    limit(next) {
      const count = this.words.length;
      const last = this.words[count - 1].text;
      let seconds = GAP_BY_WORDS.find((row) => count < row[0])[1];
      if (bonus(last) && !CLOSING.has(next)) seconds *= 0.5;     // "ạ nhé": tiếng sau vẫn thuộc câu này
      else seconds += (extra(AFTER, last) + extra(BEFORE, next)) * (count < 35 ? 1 : 0.6);
      const sorted = this.gaps.slice().sort((x, y) => x - y);
      const pace = sorted.length >= 10 ? sorted[sorted.length >> 1] / USUAL_GAP : 1;
      return seconds * Math.min(1.8, Math.max(0.8, pace));
    }
    /* Câu đã quá dài: chốt ở chỗ nghỉ dài nhất bên trong thay vì cắt ngang giữa ý đang nói. */
    relieve() {
      const count = this.words.length;
      if (count < MAX_WORDS) return;
      let best = 0, value = -Infinity;
      for (let i = 8; i <= count - 4; i++) {
        const last = this.words[i - 1].text, next = this.words[i].text;
        const gap = this.words[i].at - this.words[i - 1].at - extra(AFTER, last) - extra(BEFORE, next) + bonus(last);
        if (gap > value) { value = gap; best = i; }
      }
      if (!best) best = count - 4;     // mốc hỏng, không so được: vẫn phải chốt
      const rest = this.words.slice(best);
      this.words = this.words.slice(0, best);
      this.end();
      this.words = rest;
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
        this.relieve();
      }
      // đã ngừng đủ lâu: chốt luôn, khỏi chờ từ tiếp theo
      if (this.words.length && until - this.words[this.words.length - 1].at >= this.limit('')) this.end();
    }
    pending() { return this.words.map((word) => word.text).join(' '); }
    end() {
      const text = this.pending();
      const words = this.words;
      this.words = [];
      if (!text) return;
      const gap = this.lastAt === null ? 0 : Math.max(0, words[0].at - this.lastAt - WORD_SECONDS) || 0;
      this.lastAt = words[words.length - 1].at;
      this.emit(text, gap);
    }
  }

  root.M2MSentences = Sentences;
  if (typeof module !== 'undefined' && module.exports) module.exports = Sentences;
})(typeof globalThis !== 'undefined' ? globalThis : this);
