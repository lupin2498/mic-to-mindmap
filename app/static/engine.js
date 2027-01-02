/* Bộ máy tóm tắt và vẽ sơ đồ tư duy KHÔNG cần AI, chạy ngay trong trình duyệt / ứng dụng di động.

   Đây là bản JavaScript của app/textutil.py + app/outline.py + app/heuristic.py + app/mindmap.py. Hai bản phải cho kết
   quả GIỐNG HỆT nhau trên cùng dữ liệu: tests/test_engine_parity.py chạy cả hai rồi so từng kết quả. Vì vậy:
   - mọi thay đổi thuật toán phải sửa ở cả hai nơi (tên hàm giữ tương ứng: clean_sentence <-> cleanSentence);
   - danh sách từ nằm ở engine-data.js, dùng chung cho cả hai bản;
   - độ dài/cắt chuỗi tính theo ký tự Unicode (code point) như Python, không theo đơn vị UTF-16;
   - mọi phép sắp xếp đều có tiêu chí phụ để không phụ thuộc việc sort có ổn định hay không. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine-data.js'));
  else root.M2MEngine = factory(root.M2M_ENGINE_DATA);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (DATA) {
  'use strict';

  const STOPWORDS = new Set(DATA.vi_stopwords.concat(DATA.en_stopwords));
  const CONJUNCTIONS = new Set(DATA.conjunctions);
  const GENERIC = new Set(DATA.generic);
  const ABBREVIATIONS = new Set(DATA.abbreviations);
  const HONORIFICS = new Set(DATA.honorifics);
  const PHRASE_EDGE_STOP = new Set(DATA.phrase_edge_stop);
  const COMPOUNDS = new Set(DATA.vi_lexicon.concat(DATA.vi_stop_phrases));
  // thêm các cặp âm tiết hay đi liền nhau, học từ văn bản: chỉ để không cắt ở giữa, không dùng để tách từ khóa
  const PAIRS = new Set(DATA.vi_lexicon.concat(DATA.vi_stop_phrases, DATA.vi_pairs));
  const LABELS = DATA.labels;

  // Khoảng trắng: đúng tập \s của Python cộng thêm BOM (xem WS_CLASS trong textutil.py)
  const WS_CLASS = '[\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]';
  const WS_RE = new RegExp(WS_CLASS + '+', 'g');
  const WS_ONE_RE = new RegExp('^' + WS_CLASS + '$');
  const WS_EDGES_RE = new RegExp('^' + WS_CLASS + '+|' + WS_CLASS + '+$', 'g');
  // Một "từ": dãy chữ cái, cho phép gạch nối/nháy đơn ở giữa (Python: [^\W\d_])
  const WORD_RE = /[\p{L}\p{Nl}\p{No}]+(?:[-'’][\p{L}\p{Nl}\p{No}]+)*/gu;
  const EDGE_PUNCT_RE = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
  const ALPHA_ONLY_RE = /^\p{L}+$/u;
  const ALPHA_RUN_RE = /\p{L}+/uy;
  const WORD_CHAR_RE = /^[\p{L}\p{N}_]$/u;
  const UPPER_START_RE = /^\p{Uppercase}/u;
  const SURROGATE_RE = /[\ud800-\udfff]/;
  const ASCII_RE = /^[\x00-\x7f]*$/;
  const NUMBER_RE = /^[0-9]+$/;
  const SENT_END = new Set(['.', '!', '?', '…']);

  // ---------------------------------------------------------------- cơ bản
  function nfc(text) {
    return text ? String(text).normalize('NFC') : '';
  }
  function normalizeWs(text) {
    return nfc(text).replace(WS_RE, ' ').replace(/^ +| +$/g, '');
  }
  function wsWords(text) {
    const norm = normalizeWs(text);
    return norm ? norm.split(' ') : [];
  }
  function isWs(ch) {
    return WS_ONE_RE.test(ch);
  }
  /* Độ dài theo ký tự Unicode (như len() của Python). */
  function cpLen(text) {
    return SURROGATE_RE.test(text) ? Array.from(text).length : text.length;
  }
  function cpSlice(text, count) {
    return SURROGATE_RE.test(text) ? Array.from(text).slice(0, count).join('') : text.slice(0, count);
  }
  /* Ký tự (code point) đứng ngay trước vị trí i. */
  function charBefore(text, i) {
    if (i >= 2) {
      const lo = text.charCodeAt(i - 1), hi = text.charCodeAt(i - 2);
      if (lo >= 0xdc00 && lo <= 0xdfff && hi >= 0xd800 && hi <= 0xdbff) return text.slice(i - 2, i);
    }
    return text.charAt(i - 1);
  }
  function charAt(text, i) {
    return String.fromCodePoint(text.codePointAt(i));
  }
  function isWordChar(ch) {
    return WORD_CHAR_RE.test(ch);
  }
  /* Bỏ ký tự không phải chữ/số ở hai đầu ("(An," -> "An"). */
  function stripPunct(word) {
    return word.replace(EDGE_PUNCT_RE, '');
  }
  function tokenizeCased(text) {
    const found = nfc(text).match(WORD_RE);
    if (!found) return [];
    for (let i = 0; i < found.length; i++) if (found[i].indexOf('’') >= 0) found[i] = found[i].replace(/’/g, "'");
    return found;
  }
  function tokenize(text) {
    return tokenizeCased(text).map((t) => t.toLowerCase());
  }
  function capitalizeFirst(text) {
    text = normalizeWs(text);
    if (!text) return text;
    const first = charAt(text, 0);
    return first.toUpperCase() + text.slice(first.length);
  }
  function truncate(text, maxChars) {
    text = normalizeWs(text);
    if (cpLen(text) <= maxChars) return text;
    let cut = cpSlice(text, maxChars);
    const space = cut.lastIndexOf(' ');
    if (space >= 0) cut = cut.slice(0, space);
    return cut.replace(/[,;:]+$/, '') + '…';
  }
  function roundHalfUp(value) {
    return Math.floor(value + 0.5);
  }
  function lastChar(word) {
    return word.length ? word.charAt(word.length - 1) : '';
  }

  /* Ký tự đầu của chuỗi ('' nếu chuỗi rỗng). */
  function firstChar(text) {
    return text ? charAt(text, 0) : '';
  }
  function decapitalize(text) {
    const first = firstChar(text);
    return first.toLowerCase() + text.slice(first.length);
  }
  function bareWord(word) {
    return stripPunct(word).toLowerCase();
  }
  function isNumber(word) {
    return NUMBER_RE.test(word);
  }

  // --------------------------------------------- số đọc bằng chữ -> chữ số
  const ONES = new Map([['không', 0], ['một', 1], ['mốt', 1], ['hai', 2], ['ba', 3], ['bốn', 4], ['tư', 4], ['năm', 5], ['lăm', 5],
    ['nhăm', 5], ['sáu', 6], ['bảy', 7], ['bẩy', 7], ['tám', 8], ['chín', 9]]);
  const POINTS = new Set(['phẩy', 'phảy', 'chấm']);
  const THOUSANDS = new Set(['nghìn', 'ngàn']);
  const SCALES = new Set(['mười', 'mươi', 'trăm', 'nghìn', 'ngàn', 'triệu', 'tỷ', 'tỉ']);
  const COUNTED = new Set(['quý', 'tháng', 'câu', 'phần', 'thứ', 'số', 'lớp', 'bài', 'trang', 'chương', 'mục', 'ngày']);
  const NOT_TENS = new Set(['mốt', 'lăm', 'nhăm', 'tư']);          // "tư mươi", "lăm mươi": không ai nói vậy
  const NOT_ALONE = new Set(['mốt', 'lăm', 'nhăm']);
  const AFTER_DIGITS = new Set(['nghìn', 'ngàn', 'trăm', 'mươi', 'triệu', 'tỷ', 'tỉ']);
  const NUMBER_TAIL = new Set([',', '.', ';', ':', '!', '?']);

  /* [giá trị, số từ] của số 10-99 bắt đầu tại i; không phải thì [-1, 0]. */
  function belowHundred(low, i) {
    const n = low.length;
    if (i >= n) return [-1, 0];
    const next = i + 1 < n ? low[i + 1] : '';
    if (low[i] === 'mười') {
      if (ONES.has(next) && next !== 'không' && next !== 'mốt' && next !== 'tư') {
        if (next === 'năm' || (i + 2 < n && low[i + 2] === 'mươi')) return [10, 1];   // "mười năm": mười năm trời, không phải 15
        return [10 + ONES.get(next), 2];
      }
      return [10, 1];
    }
    if (ONES.has(low[i]) && ONES.get(low[i]) >= 2 && !NOT_TENS.has(low[i])) {
      const tens = ONES.get(low[i]) * 10;
      if (next === 'mươi' || next === 'mười') {
        if (i + 2 < n && ONES.has(low[i + 2]) && low[i + 2] !== 'không' && low[i + 2] !== 'năm') return [tens + ONES.get(low[i + 2]), 3];
        return [tens, 2];
      }
      if (NOT_TENS.has(next)) return [tens + ONES.get(next), 2];
    }
    return [-1, 0];
  }
  function belowThousand(low, i) {
    const n = low.length;
    if (i + 1 < n && ONES.has(low[i]) && low[i + 1] === 'trăm') {
      const value = ONES.get(low[i]) * 100;
      const j = i + 2;
      if (j + 1 < n && (low[j] === 'linh' || low[j] === 'lẻ') && ONES.has(low[j + 1])) return [value + ONES.get(low[j + 1]), 4];
      const rest = belowHundred(low, j);
      if (rest[1] > 0) return [value + rest[0], 2 + rest[1]];
      if (j + 1 < n && ONES.has(low[j]) && ONES.has(low[j + 1]) && low[j + 1] !== 'năm') {
        return [value + 10 * ONES.get(low[j]) + ONES.get(low[j + 1]), 4];     // "không trăm hai hai"
      }
      return [value, 2];
    }
    return belowHundred(low, i);
  }
  /* Số từ của số điện thoại đọc rời từng chữ số, "không chín không chín một hai ba...", "một chín không không..."; không phải thì 0. */
  function phoneAt(low, i) {
    const n = low.length;
    const hotline = low[i] === 'một' && (low[i + 1] === 'chín' || low[i + 1] === 'tám') && low[i + 2] === 'không' && low[i + 3] === 'không';
    if (low[i] !== 'không' && !hotline) return 0;
    const most = low[i + 1] === 'hai' ? 11 : 10;      // máy bàn "không hai..." dài hơn di động một chữ số
    let j = i;
    while (j < n && ONES.has(low[j]) && !NOT_ALONE.has(low[j]) && j - i < most) j += 1;
    if (j < n && AFTER_DIGITS.has(low[j])) j -= 1;
    return j - i >= 7 ? j - i : 0;
  }
  /* "không chín": từng chữ số đọc rời; lặp lại là số điện thoại, không phải nói vấp. */
  function spelledDigits(words) { return words.every((word) => ONES.has(word)); }
  /* Số đọc bằng chữ bắt đầu tại i: [viết bằng chữ số, số từ]. Chỉ nhận khi chắc chắn là số: có "mươi", "trăm", "phẩy", "phần trăm"
     hoặc ít nhất ba chữ số đọc rời ("hai không hai hai"); "hai ba người", "năm nay" thì để nguyên. */
  function spokenNumber(low, i) {
    const n = low.length;
    const phone = phoneAt(low, i);
    if (phone > 0) return [low.slice(i, i + phone).map((word) => String(ONES.get(word))).join(''), phone];
    let [value, size] = belowThousand(low, i);
    if (size > 0 && i + size < n && THOUSANDS.has(low[i + size])) {
      const [rest, more] = belowThousand(low, i + size + 1);
      if (more > 0 && (rest >= 100 || low[i + size + 1] === 'không')) return [String(value * 1000 + rest), size + 1 + more];
      return [String(value), size];     // "năm mươi nghìn" -> "50 nghìn"
    }
    if (size === 0 && i + 1 < n && ONES.has(low[i]) && THOUSANDS.has(low[i + 1])) {
      const [rest, more] = belowThousand(low, i + 2);
      if (more > 0 && (rest >= 100 || low[i + 2] === 'không')) return [String(ONES.get(low[i]) * 1000 + rest), 2 + more];
      return ['', 0];
    }
    let text = size > 0 ? String(value) : '';
    if (size === 0) {
      let j = i;
      while (j < n && ONES.has(low[j]) && !NOT_ALONE.has(low[j]) && j - i < 6) j += 1;
      if (j < n && j > i && AFTER_DIGITS.has(low[j])) j -= 1;   // chữ số cuối thuộc về số đứng sau: "quý hai năm | hai nghìn..."
      if (j - i > 4 && i > 0 && low[i - 1] === 'năm' && low[i] === 'hai' && low[i + 1] === 'không') j = i + 4;   // "năm hai không hai sáu | ba bộ phận"
      const run = j - i;
      // "năm hai không hai hai": chữ "năm" là năm tháng; "quý một | hai không hai hai": "một" thuộc về "quý"
      if (run >= 4 && (low[i] === 'năm' || (run >= 5 && i > 0 && COUNTED.has(low[i - 1])))) return ['', 0];
      if (run === 3 && low.slice(i, j).indexOf('năm') >= 0) return ['', 0];            // "quý một năm hai..."
      const follow = j < n ? low[j] : '';
      const after = j + 1 < n ? low[j + 1] : '';
      if (run >= 3 || (run >= 1 && ((POINTS.has(follow) && (ONES.has(after) || after === 'mười')) || (follow === 'phần' && after === 'trăm')))) {
        if (run === 2 && low[i] === 'năm') return ['', 0];
        for (let k = i; k < j; k++) text += String(ONES.get(low[k]));
        size = run;
      }
    }
    if (size === 0) return ['', 0];
    let j = i + size;
    if (j + 1 < n && POINTS.has(low[j]) && (ONES.has(low[j + 1]) || low[j + 1] === 'mười')) {
      const [tail, size2] = belowHundred(low, j + 1);
      let more = size2, tailText;
      if (more === 0) {
        let k = j + 1;
        tailText = '';
        while (k < n && ONES.has(low[k]) && k - j <= 3 && !(k > j + 1 && low[k] === 'năm')) {
          tailText += String(ONES.get(low[k]));
          k += 1;
        }
        if (k < n && low[k] === 'năm' && tailText === '0') {
          tailText += '5';
          k += 1;
        }
        more = k - j - 1;
      } else {
        tailText = String(tail);
      }
      text += ',' + tailText;
      j += 1 + more;
    }
    if (j + 1 < n && low[j] === 'phần' && low[j + 1] === 'trăm') {
      text += '%';
      j += 2;
    }
    return [text, j - i];
  }
  /* "tăng sáu mươi mốt phẩy hai phần trăm" -> "tăng 61,2%", "quý một năm hai không hai hai" -> "quý một năm 2022". */
  function digitsForWords(text) {
    const words = wsWords(text);
    const low = words.map(bareWord);
    const out = [];
    let i = 0;
    while (i < words.length) {
      const [number, size] = ONES.has(low[i]) || low[i] === 'mười' ? spokenNumber(low, i) : ['', 0];
      if (size > 1) {
        const last = words[i + size - 1];
        let keep = last.length;
        while (keep > 0 && NUMBER_TAIL.has(last.charAt(keep - 1))) keep -= 1;
        out.push(number + last.slice(keep));
        i += size;
      } else {
        out.push(words[i]);
        i += 1;
      }
    }
    return out.join(' ');
  }

  // ----------------------------------------------------------- khớp cụm từ
  /* Từ đầu tiên -> các cụm (mỗi cụm là mảng từ), cụm dài xếp trước. */
  function buildIndex(phrases) {
    const index = new Map();
    let seq = 0;
    for (const parts of phrases) {
      if (!parts.length) continue;
      let bucket = index.get(parts[0]);
      if (!bucket) { bucket = []; index.set(parts[0], bucket); }
      bucket.push({ parts, seq: seq++ });
    }
    for (const bucket of index.values()) bucket.sort((a, b) => (b.parts.length - a.parts.length) || (a.seq - b.seq));
    return index;
  }
  /* Số từ của cụm dài nhất trong index khớp tại vị trí i (0 nếu không có). */
  function matchAt(words, i, index) {
    const bucket = index.get(words[i]);
    if (!bucket) return 0;
    const n = words.length;
    for (const item of bucket) {
      const parts = item.parts, size = parts.length;
      if (i + size > n) continue;
      let ok = true;
      for (let k = 1; k < size; k++) if (words[i + k] !== parts[k]) { ok = false; break; }
      if (ok) return size;
    }
    return 0;
  }
  function findPhrase(words, index) {
    for (let i = 0; i < words.length; i++) if (matchAt(words, i, index) > 0) return i;
    return -1;
  }
  function plainIndex(key) {
    return buildIndex(DATA[key].map((phrase) => phrase.split(' ')));
  }

  // --------------------------------------------------- gộp từ ghép tiếng Việt
  const PHRASES = (function () {
    const table = new Map();
    const seen = new Set();
    let seq = 0;
    for (const [phrases, stop] of [[DATA.vi_stop_phrases, true], [DATA.vi_lexicon, false]]) {
      for (const phrase of phrases) {
        if (seen.has(phrase)) continue;
        seen.add(phrase);
        const parts = phrase.split(' ');
        if (parts.length < 2) continue;
        let bucket = table.get(parts[0]);
        if (!bucket) { bucket = []; table.set(parts[0], bucket); }
        bucket.push({ parts, stop, seq: seq++ });
      }
    }
    for (const bucket of table.values()) bucket.sort((a, b) => (b.parts.length - a.parts.length) || (a.seq - b.seq));
    return table;
  })();

  /* Gộp các âm tiết thành từ theo từ điển (khớp dài nhất từ trái sang). Trả về {words, flags}: từ ghép trong từ điển
     là một từ nội dung, cụm hư từ ("chúng ta") là một từ không mang nội dung. */
  function segment(tokens) {
    const words = [], flags = [];
    const n = tokens.length;
    let i = 0;
    while (i < n) {
      const token = tokens[i];
      let size = 0, isStop = false;
      const bucket = PHRASES.get(token);
      if (bucket) {
        for (const item of bucket) {
          const parts = item.parts, length = parts.length;
          if (i + length > n) continue;
          let ok = true;
          for (let k = 1; k < length; k++) if (tokens[i + k] !== parts[k]) { ok = false; break; }
          if (ok) { size = length; isStop = item.stop; break; }
        }
      }
      if (size) {
        words.push(tokens.slice(i, i + size).join(' '));
        flags.push(!isStop);
        i += size;
      } else {
        words.push(token);
        flags.push(!STOPWORDS.has(token) && cpLen(token) > 1);
        i += 1;
      }
    }
    return { words, flags };
  }
  /* Chỉ mục khớp cụm ở mức TỪ (sau khi gộp từ ghép), để "cần" không khớp nhầm trong "cần thiết". */
  function segmentPhrases(phrases) {
    return buildIndex(phrases.map((phrase) => segment(phrase.split(' ')).words));
  }

  // ---------------------------------------------------------------- tách câu
  // lời dẫn sang ý mới
  const SHIFTS = plainIndex('topic_shifts');
  const ITEMS = plainIndex('topic_items');
  const NUMBERED = plainIndex('topic_numbered');
  const ORDINALS = plainIndex('topic_ordinals');
  const NUMBERS = plainIndex('topic_numbers');
  const SOFT_LEAD = new Set(DATA.topic_soft_lead);
  const CUE_HOLD = new Set(DATA.cue_hold);
  const YEAR_WORDS = new Set(['nay', 'ngoái', 'sau', 'trước', 'tới', 'học', 'mới', 'đó', 'ấy', 'này']);

  function compoundAt(bare, i) {
    return COMPOUNDS.has(bare[i - 1] + ' ' + bare[i]);
  }
  /* "ưu điểm thứ hai", "câu hỏi cuối cùng", "phần 2", "bước ba" bắt đầu tại i: số từ của cụm; không phải thì 0.
     Phải có danh từ đứng trước nên "thứ hai" (ngày trong tuần) không bị nhầm. */
  function itemAt(bare, i) {
    const n = bare.length;
    if (i > 0 && compoundAt(bare, i)) return 0;        // "chú ý | một chút", "kết quả": danh từ là đuôi của một từ ghép
    let size = matchAt(bare, i, ITEMS);
    if (size > 0 && i + size < n) {
      const more = matchAt(bare, i + size, ORDINALS);
      if (more > 0) return size + more;
    }
    size = matchAt(bare, i, NUMBERED);
    if (size > 0 && i + size < n) {
      const j = i + size;
      const more = matchAt(bare, j, NUMBERS);
      if (more > 0) {
        const end = j + more;
        if (end < n) {
          if (compoundAt(bare, end)) return 0;    // "ý một chút", "câu hai bên"
          if (bare[end - 1] === 'năm' && (YEAR_WORDS.has(bare[end]) || isNumber(bare[end]))) return 0;    // "bài năm ngoái", "phần năm 2026"
        }
        return size + more;
      }
    }
    return 0;
  }
  /* Lời dẫn chắc chắn sang ý mới bắt đầu tại i ("chuyển sang", "về phần", "câu hỏi thứ hai"): số từ; không có thì 0. */
  function shiftAt(bare, i) {
    const size = matchAt(bare, i, SHIFTS);
    if (size > 0 && !(i > 0 && compoundAt(bare, i))) return size;
    return itemAt(bare, i);
  }
  /* Chỗ nên cắt một câu quá dài: ngay trước lời dẫn sang ý, kể cả từ đệm đứng trước nó ("và cái | ưu điểm thứ hai"). */
  function shiftStarts(bare) {
    const n = bare.length;
    const starts = new Array(n).fill(false);
    let i = 0;
    while (i < n) {
      const size = shiftAt(bare, i);
      if (size === 0) { i += 1; continue; }
      let j = i;
      while (j > 0 && i - j < 3 && SOFT_LEAD.has(bare[j - 1])) j -= 1;
      starts[j] = true;
      i += size;
    }
    return starts;
  }

  // cắt câu nói dài
  const CLAUSE_WORDS = 28;        // câu ngắn hơn thì để nguyên
  const CLAUSE_REACH = 42;        // một mệnh đề dài nhất chừng này từ (chỉ khi không có chỗ nào cắt được)
  function scoreTable(key) {
    return new Map(Object.entries(DATA[key]));
  }
  const CLAUSE = {
    vi: { ends: scoreTable('clause_end'), starts: scoreTable('clause_start'), pairs: scoreTable('clause_start2') },
    en: { ends: scoreTable('clause_end_en'), starts: scoreTable('clause_start_en'), pairs: new Map() },
  };

  /* Chỗ cắt nằm giữa một cụm thời hạn ("thứ năm | tuần sau", "cuối | tuần này"): cắt ở đó là mất hạn chót. */
  function dueInside(bare) {
    const n = bare.length;
    const inside = new Array(n).fill(false);
    const offsets = [];
    let pos = 0;
    for (const word of bare) {
      offsets.push(pos);
      pos += word.length + 1;
    }
    const text = bare.join(' ');
    let k = 0;
    DUE_SPAN_RE.lastIndex = 0;
    let match;
    while ((match = DUE_SPAN_RE.exec(text)) !== null) {
      const start = match.index, stop = start + match[0].length;
      if (start === stop) { DUE_SPAN_RE.lastIndex = stop + 1; continue; }
      if ((start > 0 && isWordChar(charBefore(text, start))) || (stop < text.length && isWordChar(charAt(text, stop)))) continue;
      while (k < n && offsets[k] <= start) k += 1;
      while (k < n && offsets[k] < stop) {
        inside[k] = true;
        k += 1;
      }
    }
    return inside;
  }
  /* Hai từ hai bên vị trí i thuộc cùng một con số: "hai | không hai hai", "bốn | mươi", "sáu | phẩy ba phần trăm". */
  function sameNumber(bare, i) {
    const a = bare[i - 1], b = bare[i];
    if (!ONES.has(a) && !SCALES.has(a) && !POINTS.has(a)) return false;
    if (SCALES.has(b) || POINTS.has(b)) return true;
    if (b === 'phần' && i + 1 < bare.length && bare[i + 1] === 'trăm') return true;
    // "một không gian", "năm nay" không phải là số: cần một chữ số nữa ở sau, hoặc hàng ở ngay trước
    if (!ONES.has(b)) return false;
    return SCALES.has(a) || POINTS.has(a)
      || (i + 1 < bare.length && (ONES.has(bare[i + 1]) || SCALES.has(bare[i + 1]) || POINTS.has(bare[i + 1])));
  }
  /* Điểm "mở đầu mệnh đề" của từ tại i (xét cả cặp với từ sau). */
  function startScore(clause, bare, i) {
    let begin = clause.starts.get(bare[i]) || 0;
    if (i + 1 < bare.length) {
      const pair = clause.pairs.get(bare[i] + ' ' + bare[i + 1]);
      if (pair !== undefined && pair > begin) begin = pair;
    }
    return begin;
  }
  /* Điểm đặt chỗ ngắt trước từng từ: từ trước hay kết thúc mệnh đề ("ạ", "rồi"; không phải "của", "những"), từ sau hay mở
     đầu mệnh đề ("nhưng", "nếu"; không phải "này", "nhau"). Bảng điểm học từ văn bản có dấu câu. */
  function clauseScoresOf(words, bare, bonds) {
    const n = words.length;
    const clause = CLAUSE[detectLanguage(words.join(' '))];
    const shifts = shiftStarts(bare);
    const inside = dueInside(bare);
    const scores = new Array(n).fill(0);
    for (let i = 1; i < n; i++) {
      let value = (clause.ends.get(bare[i - 1]) || 0) + startScore(clause, bare, i);
      const last = lastChar(words[i - 1]);
      if (last === ',' || last === ';' || last === ':') value += 40;
      if (shifts[i]) value += 50;
      const joined = bare[i - 1] + ' ' + bare[i];
      if (PAIRS.has(joined) || (bonds && bonds.has(joined)) || sameNumber(bare, i)) value -= 60;
      if (inside[i]) value -= 300;
      scores[i] = value;
    }
    return scores;
  }
  function clauseScores(words) {
    return clauseScoresOf(words, words.map(bareWord), null);
  }
  /* Câu có trọn vẹn không: từ đầu có hay mở mệnh đề, từ cuối có hay kết mệnh đề (âm nhiều là câu bị cắt cụt). */
  function edgeScores(bare) {
    const n = bare.length;
    if (n === 0) return 0;
    const clause = CLAUSE[detectLanguage(bare.join(' '))];
    return startScore(clause, bare, 0) + (clause.ends.get(bare[n - 1]) || 0);
  }
  function clauseCost(size) {
    if (size < 4) return 60;
    if (size < 7) return 25;
    if (size <= 24) return 0;
    if (size <= CLAUSE_WORDS) return 3 * (size - 24);
    return 12 + 15 * (size - CLAUSE_WORDS);
  }
  const CUE_LEFT = 6;             // lời dẫn sang ý nằm giữa câu: phần trước nó phải đủ chừng này từ mới tách riêng

  /* Lời nói không dấu câu hay dính hai ý vào một câu: "...vừa sức với các bạn thôi | rồi bây giờ chúng mình sẽ sang phần hai".
     Câu có dấu phẩy, hai chấm là câu viết đã có người ngắt sẵn: để nguyên. */
  function splitAtCue(sentence, words, bare) {
    const n = words.length;
    if (n < CUE_LEFT + 4) return [sentence];
    for (let i = 0; i < n - 1; i++) {
      const last = lastChar(words[i]);
      if (last === ',' || last === ';' || last === ':') return [sentence];
    }
    const starts = shiftStarts(bare);
    const parts = [];
    let begin = 0;
    for (let i = CUE_LEFT; i < n - 3; i++) {
      // "ca đêm tạm chuyển sang khu lắp ráp": "chuyển sang" là việc đang nói, không phải lời dẫn sang ý khác
      if (starts[i] && i - begin >= CUE_LEFT && !CUE_HOLD.has(bare[i - 1])) {
        parts.push(words.slice(begin, i).join(' '));
        begin = i;
      }
    }
    parts.push(words.slice(begin).join(' '));
    return parts;
  }
  /* Tách một "câu" quá dài (thường do lời nói không có dấu câu) thành các mệnh đề ngắn hơn, chọn các chỗ ngắt cùng lúc
     cho cả câu (quy hoạch động) để không mệnh đề nào bị cắt cụt ở "là", "của", "những". */
  function splitLong(sentence, maxTokens, bonds) {
    const words = wsWords(sentence);
    const n = words.length;
    const bare = words.map(bareWord);
    if (n <= maxTokens) return splitAtCue(sentence, words, bare);
    const scores = clauseScoresOf(words, bare, bonds);
    const costs = [];
    for (let size = 0; size <= CLAUSE_REACH; size++) costs.push(clauseCost(size));
    const best = new Array(n + 1).fill(0);
    const back = new Array(n + 1).fill(0);
    for (let end = 1; end <= n; end++) {
      let found = false;
      const reach = Math.min(end, CLAUSE_REACH);
      for (let size = 1; size <= reach; size++) {
        const i = end - size;
        const value = best[i] + costs[size] + (i > 0 ? 20 - scores[i] : 0);
        if (!found || value < best[end]) {
          best[end] = value;
          back[end] = i;
          found = true;
        }
      }
    }
    const cuts = [];
    for (let j = n; j > 0; j = back[j]) cuts.push(j);
    cuts.reverse();
    const parts = [];
    let start = 0;
    for (const end of cuts) {
      parts.push(words.slice(start, end).join(' '));
      start = end;
    }
    return parts;
  }

  // nối các câu vừa nhận dạng thành bản ghi, giữ lại chỗ nghỉ lâu: [phần trăm so với nhịp thường, ít nhất bao nhiêu giây, tỉ lệ]
  const PAUSE_LONG = [200, 0.5, 8];       // nghỉ rất lâu: gấp 2 lần nhịp thường của người nói, chỉ 8% số chỗ nghỉ dài nhất
  const PAUSE_MID = [140, 0.3, 25];       // nghỉ lâu hơn thường
  const PAUSE_USUAL = 0.35;               // nhịp nghỉ giữa hai câu khi chưa đủ số liệu
  const BACKCHANNEL = new Set(DATA.backchannel);

  function pauseLimit(ordered, usual, rule) {
    const [percent, floor, share] = rule;
    let limit = Math.max(floor, usual * percent / 100);
    if (ordered.length >= 12) limit = Math.max(limit, ordered[ordered.length - 1 - Math.floor(ordered.length * share / 100)]);
    return limit;
  }
  /* items: [[câu, số giây im lặng ngay trước câu đó; 0 nếu không biết]]. Trả về bản ghi: nghỉ lâu hơn thường thì xuống dòng, nghỉ
     rất lâu thì cách một dòng trống. Mốc so là nhịp nghỉ của chính người nói trong bản ghi này. Mẩu một, hai từ bị rời ra vì
     người nói kéo dài giọng ("Đầu." "Tiên." "Thì chúng ta...") được nối vào câu sau; glue = false: bộ nhận dạng tự biết dấu câu,
     không cần nối. */
  function joinUtterances(items, glue) {
    const glued = [];
    let carry = '';
    let carryGap = 0;
    for (const item of items) {
      let text = normalizeWs(item[0]);
      let gap = item[1];
      if (!text) continue;
      if (carry) {
        text = carry + ' ' + decapitalize(text);
        gap = Math.max(gap, carryGap);
        carry = '';
      }
      const words = text.split(' ');
      if (glue !== false && words.length <= 2 && !BACKCHANNEL.has(words.map(bareWord).join(' '))) {
        carry = text.replace(/\.+$/, '');
        carryGap = gap;
        continue;
      }
      glued.push([text, gap]);
    }
    if (carry) glued.push([carry + '.', carryGap]);
    const known = [];
    for (let k = 1; k < glued.length; k++) if (glued[k][1] > 0) known.push(glued[k][1]);
    known.sort((a, b) => a - b);
    let usual = PAUSE_USUAL;
    if (known.length >= 8) usual = Math.max(0.1, known[Math.floor(known.length / 2)]);
    else if (known.length) usual = Math.max(usual, known[0]);     // vài câu mà câu nào cũng cách nhau lâu: đó là nhịp nói, không phải sang ý
    const veryLong = pauseLimit(known, usual, PAUSE_LONG);
    const longer = pauseLimit(known, usual, PAUSE_MID);
    let out = '';
    for (let k = 0; k < glued.length; k++) {
      const gap = glued[k][1];
      if (k > 0) out += gap >= veryLong ? '\n\n' : (gap >= longer ? '\n' : ' ');
      out += glued[k][0];
    }
    return out;
  }

  /* Bỏ khoảng trắng hai đầu, không đụng tới bên trong. */
  function normalizeEdges(text) {
    let start = 0, end = text.length;
    while (start < end && isWs(text.charAt(start))) start++;
    while (end > start && isWs(text.charAt(end - 1))) end--;
    return text.slice(start, end);
  }
  /* Tách theo dấu kết câu (. ! ? …) có khoảng trắng theo sau và theo dấu xuống dòng. Kèm mỗi câu là chỗ ngăn trước nó:
     0 cùng dòng, 1 xuống dòng, 2 có dòng trống (người nói nghỉ lâu, hoặc người viết sang đoạn mới). */
  function splitWithGaps(text) {
    const out = [];
    const n = text.length;
    let start = 0, i = 0, lines = 0;
    while (i < n) {
      const ch = text.charAt(i);
      let cut = -1;
      if (ch === '\n') {
        cut = i;
      } else if (SENT_END.has(ch) && i + 1 < n && isWs(text.charAt(i + 1))) {
        cut = i + 1;
        if (ch === '.') {
          // "TP. Hồ Chí Minh", "Mr. An": dấu chấm của chữ viết tắt không kết câu
          let j = i;
          while (j > start) {
            const prev = charBefore(text, j);
            if (!ALPHA_ONLY_RE.test(prev)) break;
            j -= prev.length;
          }
          if (ABBREVIATIONS.has(text.slice(j, i).toLowerCase()) && (j === start || !isWordChar(charBefore(text, j)))) cut = -1;
        }
      }
      if (cut < 0) { i++; continue; }
      const piece = normalizeEdges(text.slice(start, cut));
      if (piece) {
        out.push([piece, out.length ? Math.min(2, lines) : 0]);
        lines = 0;
      }
      i = cut;
      while (i < n && isWs(text.charAt(i))) {
        if (text.charAt(i) === '\n') lines += 1;
        i++;
      }
      start = i;
    }
    const piece = normalizeEdges(text.slice(start));
    if (piece) out.push([piece, out.length ? Math.min(2, lines) : 0]);
    return out;
  }

  const TAIL_CUES = plainIndex('topic_tail_cues');
  const TAIL_FILL = plainIndex('topic_tail_fill');
  const TAIL_REACH = 8;
  /* Vị trí bắt đầu của lời dẫn bị rớt lại ở cuối câu ("... này | tiếp theo là"); không có thì trả về độ dài câu. */
  function cueTail(bare) {
    const n = bare.length;
    for (let i = Math.max(0, n - TAIL_REACH); i < n; i++) {
      const size = matchAt(bare, i, TAIL_CUES);
      if (size === 0 || (i > 0 && compoundAt(bare, i))) continue;
      let pos = i + size;
      while (pos < n) {
        const step = matchAt(bare, pos, TAIL_CUES) || matchAt(bare, pos, TAIL_FILL);
        if (step === 0) break;
        pos += step;
      }
      // "ngày thứ hai", "bài tiếp theo": không có "là, về, thì" theo sau thì đó là phần của câu trước
      if (pos === n && i + size < n) return i;
    }
    return n;
  }
  /* Hạ chữ hoa đầu câu khi nối vào sau lời dẫn, trừ tên riêng nhiều chữ hoa ("Hà Nội", "FPT"). */
  function lowerFirst(text) {
    const words = text.split(' ');
    const rest = words[0].slice(firstChar(words[0]).length);
    if (rest !== rest.toLowerCase()) return text;
    if (words.length > 1) {
      const next = firstChar(words[1]);
      if (next !== next.toLowerCase()) return text;
    }
    return decapitalize(text);
  }

  const MEND_SCORE = -35;         // điểm đặt chỗ ngắt thấp hơn mức này thì dấu chấm ở đó gần như chắc chắn là nhầm

  /* Cặp âm tiết hầu như luôn đi liền nhau trong chính bài này ("nước hoa", "xuân quỳnh"): coi như một từ, không cắt ở giữa. */
  function findBonds(low) {
    const single = new Map();
    const pairs = new Map();
    for (const words of low) {
      for (let i = 0; i < words.length; i++) {
        bump(single, words[i], 1);
        if (i > 0 && !STOPWORDS.has(words[i - 1]) && !STOPWORDS.has(words[i])) bump(pairs, words[i - 1] + ' ' + words[i], 1);
      }
    }
    const out = new Set();
    for (const [pair, count] of pairs) {
      const [a, b] = pair.split(' ');
      if (count >= 2 && a && b && count * 5 >= Math.min(single.get(a), single.get(b))) out.add(pair);
    }
    return out;
  }
  /* Máy nhận dạng chấm câu theo chỗ người nói ngừng, nên có khi chấm vào giữa một từ vì họ ngập ngừng: "về cái thiết. Kế của
     đa số", "một cái công. Ty ở bên ngoài". Nối lại, và bỏ luôn quãng dừng ở đó: dừng giữa chừng một từ không phải là sang ý.
     Chỉ làm với lời nói chưa có dấu phẩy; văn bản người gõ giữ nguyên. */
  function mend(raws, low, bonds) {
    let total = 0, commas = 0;
    for (const raw of raws) {
      for (const word of wsWords(raw[0])) {
        total += 1;
        if (lastChar(word) === ',') commas += 1;
      }
    }
    if (commas * 200 >= total) return raws;
    const out = [];
    for (let k = 0; k < raws.length; k++) {
      const [raw, gap] = raws[k];
      if (k === 0 || !low[k - 1].length || !low[k].length || lastChar(raws[k - 1][0]) !== '.') {
        out.push([raw, gap]);
        continue;
      }
      const left = low[k - 1], right = low[k];
      const a = left[left.length - 1], b = right[0];
      const joined = a + ' ' + b;
      let broken = false;
      if (!HONORIFICS.has(a) && !HONORIFICS.has(b)) {
        const taken = (left.length > 1 && PAIRS.has(left[left.length - 2] + ' ' + a)) || (right.length > 1 && PAIRS.has(b + ' ' + right[1]));
        broken = (!taken && (PAIRS.has(joined) || bonds.has(joined))) || sameNumber([a].concat(right.slice(0, 2)), 1);
      }
      if (!broken && shiftAt(right, 0) === 0) {
        const around = left.slice(Math.max(0, left.length - 3)).concat(right.slice(0, 3));
        broken = clauseScoresOf(around, around, null)[Math.min(3, left.length)] <= MEND_SCORE;
      }
      if (broken) {
        const before = out[out.length - 1];
        out[out.length - 1] = [before[0].slice(0, -1) + ' ' + lowerFirst(raw), before[1]];
      } else {
        out.push([raw, gap]);
      }
    }
    return out;
  }
  /* Tách một lượt nói; các đoạn trong spans (lời giao việc) giữ nguyên vẹn, phần còn lại tách như thường. */
  function splitTurn(turn, spans, maxTokens, bonds) {
    if (!spans.length) return splitLong(turn, maxTokens, bonds);
    const words = wsWords(turn);
    const parts = [];
    let begin = 0;
    for (const [start, end] of spans) {
      if (start > begin) parts.push(...splitLong(words.slice(begin, start).join(' '), maxTokens, bonds));
      parts.push(words.slice(start, end).join(' '));
      begin = end;
    }
    if (begin < words.length) parts.push(...splitLong(words.slice(begin).join(' '), maxTokens, bonds));
    return parts;
  }
  /* Các câu của bản ghi, mỗi câu kèm chỗ ngăn trước nó (0, 1, 2 như splitWithGaps). findSpans(các lượt nói) trả các đoạn không được
     cắt ngang trong từng lượt nói: [[từ vị trí nào, tới vị trí nào]]. */
  function splitSentencesWithGaps(text, maxTokens, findSpans) {
    const limit = maxTokens === undefined ? CLAUSE_WORDS : maxTokens;
    let raws = splitWithGaps(text || '');
    const low = raws.map((raw) => wsWords(raw[0]).map(bareWord));
    const bonds = findBonds(low);
    raws = mend(raws, low, bonds);
    const pieces = [];
    let carry = '';
    let carryGap = 0;
    for (let k = 0; k < raws.length; k++) {
      let [raw, gap] = raws[k];
      if (carry) {
        raw = carry + ' ' + lowerFirst(raw);
        gap = Math.max(gap, carryGap);
        carry = '';
      }
      if (k + 1 < raws.length) {
        const words = wsWords(raw);
        const at = cueTail(words.map(bareWord));
        if (at < words.length) {
          carry = words.slice(at).join(' ').replace(/\.+$/, '');
          carryGap = 0;
          if (at === 0) {
            carryGap = gap;
            continue;
          }
          raw = words.slice(0, at).join(' ') + '.';
        }
      }
      pieces.push([raw, gap]);
    }
    const sentences = [];
    const spans = findSpans ? findSpans(pieces.map((piece) => piece[0])) : null;
    for (let k = 0; k < pieces.length; k++) {
      let gap = pieces[k][1];
      for (const part of splitTurn(pieces[k][0], spans ? spans[k] : [], limit, bonds)) {
        if (!part) continue;
        sentences.push([part, gap]);
        gap = 0;
      }
    }
    return sentences;
  }
  function splitSentences(text, maxTokens) {
    return splitSentencesWithGaps(text, maxTokens).map((pair) => pair[0]);
  }

  // ------------------------------------------------------------ câu đã phân tích
  /* gap: chỗ ngăn trước câu: 0 cùng dòng, 1 xuống dòng, 2 có dòng trống. */
  function makeSentence(idx, text, gap) {
    const cased = tokenizeCased(text);
    const tokens = cased.map((t) => t.toLowerCase());
    const seg = segment(tokens);
    const content = [];
    for (let i = 0; i < seg.words.length; i++) if (seg.flags[i]) content.push(seg.words[i]);
    return {
      idx, text, cased, tokens, words: seg.words, flags: seg.flags, content, cset: new Set(content), ntok: tokens.length,
      score: 0, question: false, greeting: false, decision: false, action: false, owner: '', due: '', hasNumber: false,
      repeat: false, gap,
    };
  }
  function analyzeSentences(text, findSpans) {
    const sentences = splitSentencesWithGaps(nfc(text), CLAUSE_WORDS, findSpans).map((pair, i) => makeSentence(i, pair[0], pair[1]));
    // câu lặp lại nguyên văn: chỉ tính lần đầu
    const seen = new Set();
    for (const sentence of sentences) {
      const key = sentence.tokens.join(' ');
      if (seen.has(key)) sentence.repeat = true;
      else seen.add(key);
    }
    return sentences;
  }
  function containsWords(words, parts) {
    const size = parts.length;
    if (size === 0) return false;
    for (let i = 0; i + size <= words.length; i++) {
      let ok = true;
      for (let k = 0; k < size; k++) if (words[i + k] !== parts[k]) { ok = false; break; }
      if (ok) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- từ khóa
  function newStats() {
    return { count: new Map(), first: new Map(), parts: new Map(), standalone: new Map(), proper: new Map(), order: 0 };
  }
  function statsAdd(stats, parts) {
    const phrase = parts.join(' ');
    if (stats.count.has(phrase)) {
      stats.count.set(phrase, stats.count.get(phrase) + 1);
    } else {
      stats.count.set(phrase, 1);
      stats.first.set(phrase, stats.order);
      stats.parts.set(phrase, parts);
      stats.order += 1;
    }
  }
  function bump(map, key, by) {
    map.set(key, (map.get(key) || 0) + by);
  }
  /* Đếm từ đơn, cụm 2 và 3 từ nội dung đứng liền nhau trong cùng một câu (không vượt qua hư từ). */
  function keyphraseStats(sentences) {
    const stats = newStats();
    for (const sentence of sentences) {
      const words = sentence.words, flags = sentence.flags;
      const n = words.length;
      // từ dính liền với từ trước nó, cụm từ khóa không được cắt ở đó: "máy pha cà | phê", "phê | cũ"
      const tied = words.map((word, i) => i > 0 && PAIRS.has(words[i - 1] + ' ' + word));
      let offset = 0;
      for (let i = 0; i < n; i++) {
        const word = words[i];
        const size = word.split(' ').length;
        // "chị lan", "anh hùng": âm tiết ngay sau từ xưng hô là tên người, không phải chủ đề
        const named = i > 0 && size === 1 && HONORIFICS.has(words[i - 1]);
        if (flags[i] && !named) {
          statsAdd(stats, [word]);
          let left = i > 0 ? flags[i - 1] : false;
          const right = i + 1 < n ? flags[i + 1] : false;
          if (left && i > 1 && HONORIFICS.has(words[i - 2]) && words[i - 1].indexOf(' ') < 0) left = false;
          if (!left && !right) bump(stats.standalone, word, 1);
          if (offset > 0 && UPPER_START_RE.test(sentence.cased[offset])) bump(stats.proper, word, 1);
          if (right && !tied[i]) {
            if (!tied[i + 2]) statsAdd(stats, [word, words[i + 1]]);
            if (i + 2 < n && flags[i + 2] && !tied[i + 3]) statsAdd(stats, [word, words[i + 1], words[i + 2]]);
          }
        }
        offset += size;
      }
    }
    return stats;
  }
  /* Chọn cụm từ khóa: ưu tiên cụm lặp lại, bỏ mảnh vụn nằm trọn trong cụm dài hơn, bỏ từ quá chung chung.
     exclude: các từ không được làm từ khóa (tên người tham gia, tên người phụ trách). */
  function pickKeywords(stats, title, language, limit, exclude) {
    if (!stats.count.size || limit <= 0) return [];
    const vietnamese = String(language || '').toLowerCase().indexOf('vi') === 0;
    const count = stats.count;
    exclude = exclude || new Set();
    const nested = new Set();
    for (const [phrase, parts] of stats.parts) {
      const size = parts.length;
      if (size < 2 || count.get(phrase) < 2) continue;
      const subs = [[parts[0]], [parts[size - 1]]];
      if (size === 3) subs.push([parts[1]], [parts[0], parts[1]], [parts[1], parts[2]]);
      for (const sub of subs) {
        const key = sub.join(' ');
        if (count.has(key) && count.get(phrase) * 5 >= count.get(key) * 4) nested.add(key);
      }
    }
    // âm tiết lẻ hầu như chỉ xuất hiện trong vài cụm hai từ ("pha" trong "pha sáng", "pha tối"): nhường cho các cụm đó
    const covered = new Map();
    for (const [phrase, parts] of stats.parts) {
      if (parts.length === 2 && count.get(phrase) >= 2) for (const part of parts) bump(covered, part, count.get(phrase));
    }
    for (const [word, total] of covered) {
      if (word.indexOf(' ') < 0 && count.has(word) && total * 5 >= count.get(word) * 4) nested.add(word);
    }
    const titleWords = title ? segment(tokenize(title)).words : [];
    const candidates = [];
    const fallback = [];
    for (const [phrase, parts] of stats.parts) {
      const size = parts.length;
      const times = count.get(phrase);
      let allGeneric = true, excluded = false;
      for (const part of parts) {
        if (!GENERIC.has(part)) allGeneric = false;
        if (exclude.has(part)) excluded = true;
      }
      if (allGeneric || excluded) continue;
      let score;
      if (size === 1) {
        const compound = phrase.indexOf(' ') >= 0;
        if (!compound && cpLen(phrase) <= 2) continue;
        const proper = stats.proper.get(phrase) || 0;
        if (times < 2) {
          if (compound || proper > 0) fallback.push({ first: stats.first.get(phrase), phrase });
          continue;
        }
        if (vietnamese && !compound && proper === 0) {
          if ((stats.standalone.get(phrase) || 0) * 3 < times) continue;
          if (times < 3 && !ASCII_RE.test(phrase)) continue;
        }
        score = times * (compound ? 1.3 : 1.0);
        if (proper > 0) score *= 1.2;
      } else {
        if (times < 2 || PHRASE_EDGE_STOP.has(parts[0]) || PHRASE_EDGE_STOP.has(parts[size - 1])) continue;
        score = times * (1.0 + 0.5 * (size - 1));
      }
      if (nested.has(phrase)) continue;
      if (titleWords.length && containsWords(titleWords, parts)) score *= 1.3;
      candidates.push({ score, first: stats.first.get(phrase), phrase });
    }
    candidates.sort((a, b) => (b.score - a.score) || (a.first - b.first));
    const chosen = [];
    const used = new Set();
    for (const cand of candidates) {
      const parts = stats.parts.get(cand.phrase);
      let clash = false;
      for (const part of parts) if (used.has(part)) { clash = true; break; }
      if (!clash) {
        // không lấy cả cụm lẫn cụm con của nó ("đặt lịch" và "phần đặt lịch")
        for (const other of chosen) {
          const otherParts = stats.parts.get(other);
          if (containsWords(parts, otherParts) || containsWords(otherParts, parts)) { clash = true; break; }
        }
      }
      if (clash) continue;
      chosen.push(cand.phrase);
      for (const part of parts) {
        if (parts.length === 1 || (!nested.has(part) && !GENERIC.has(part))) used.add(part);
      }
      if (chosen.length >= limit) return chosen;
    }
    if (chosen.length < 3) {
      fallback.sort((a, b) => a.first - b.first);
      for (const item of fallback) {
        if (used.has(item.phrase) || nested.has(item.phrase)) continue;
        chosen.push(item.phrase);
        used.add(item.phrase);
        if (chosen.length >= Math.min(limit, 5)) break;
      }
    }
    return chosen;
  }

  // ------------------------------------------------------------ chấm điểm câu
  function scoreSentences(sentences, stats, keywords) {
    let maxCount = 0;
    for (const [phrase, parts] of stats.parts) {
      if (parts.length === 1 && stats.count.get(phrase) > maxCount) maxCount = stats.count.get(phrase);
    }
    const keywordParts = [];
    for (const k of keywords) if (stats.parts.has(k)) keywordParts.push(stats.parts.get(k));
    for (const sentence of sentences) {
      if (sentence.ntok < 4 || maxCount === 0) { sentence.score = 0; continue; }
      let total = 0;
      for (const word of sentence.content) total += (stats.count.get(word) || 0) / maxCount;
      for (const parts of keywordParts) if (containsWords(sentence.words, parts)) total += 0.8;
      sentence.score = total / Math.sqrt(sentence.ntok);
    }
  }

  // ----------------------------------------------------------- nhận ngôn ngữ
  const VI_LETTERS = new Set(Array.from('ăâđêôơưĂÂĐÊÔƠƯ'));
  function detectLanguage(text, fallback) {
    let letters = 0, vietnamese = 0, seen = 0;
    for (const ch of text) {
      if (seen >= 4000) break;
      seen += 1;
      if (ALPHA_ONLY_RE.test(ch)) {
        letters += 1;
        const cp = ch.codePointAt(0);
        if (VI_LETTERS.has(ch) || (cp >= 0x1ea0 && cp <= 0x1ef9)) vietnamese += 1;
      }
    }
    if (letters === 0) return fallback || 'vi';
    return vietnamese * 50 >= letters ? 'vi' : 'en';
  }
  function resolveLanguage(language, text) {
    const lang = String(language || '').replace(WS_EDGES_RE, '').toLowerCase();
    if (lang.indexOf('vi') === 0) return 'vi';
    if (lang.indexOf('en') === 0) return 'en';
    return detectLanguage(text);
  }

  // =============================================== chia bản ghi thành từng ý (app/outline.py)
  /* Một ranh giới giữa hai câu được coi là chỗ sang ý mới khi cộng các dấu hiệu lại thì "đáng" hơn là nói tiếp:
       1. từ ngữ: hai bên dùng vốn từ khác nhau (mô hình của Utiyama & Isahara 2001, giải bằng quy hoạch động nên các ranh
          giới được chọn cùng lúc cho cả bài, không phải xét từng chỗ một);
       2. quãng dừng: người nói nghỉ lâu hơn hẳn nhịp thường của chính họ (bản ghi mang theo dưới dạng xuống dòng, dòng trống);
       3. lời dẫn sang ý: "tiếp theo", "về phần...", "vấn đề thứ hai"...;
       4. lời nói tiếp ý cũ: "vì vậy", "điều này", "nó"... thì gần như chắc chắn chưa sang ý mới.
     Không dấu hiệu nào là bắt buộc: bản ghi không có quãng dừng (dán văn bản vào) vẫn chia được bằng các dấu hiệu còn lại.
     Mọi phép tính dùng số nguyên (log làm tròn theo UNIT) để hai bản cho cùng kết quả tuyệt đối. */
  const UNIT = 4096;          // 1 đơn vị log tự nhiên
  const CAP = 240;            // một ý dài nhất chừng này câu
  const STEM = 6;             // từ không dấu dài hơn chừng này chữ cái thì so theo phần đầu ("organize", "organization")
  const CUE_REACH = 12;       // lời dẫn sang ý phải nằm trong chừng này từ đầu câu
  // trọng số các dấu hiệu (đơn vị log), chỉnh trên lời nói thật; ý nghĩa từng mục: xem WEIGHTS trong outline.py
  const WEIGHTS = {
    split: 0.6, short: 12.0, blank: 3.0, line: 1.5, main: 5.0, shift: 3.0, ask: 5.0, open: 3.0, sub: 0.0, agenda: -3.0,
    answer: -1.5, cont: -5.0,
  };
  const LEAST = 60;           // số từ tối thiểu nên có của một ý

  const OPENERS = plainIndex('topic_openers');
  const CONTINUERS = plainIndex('topic_continuers');
  const LEAD = plainIndex('lead_fillers');
  const FIRST_ITEM = plainIndex('topic_first');
  const ASK_LEADS = plainIndex('topic_ask_leads');
  const ASK_ENDS = plainIndex('topic_ask_ends');
  const ASKED = plainIndex('topic_questions');
  const DENIALS = new Set(DATA.topic_ask_denials);
  const BARE_FIRST = plainIndex('topic_bare_first');
  const BARE_NEXT = plainIndex('topic_bare_next');
  const MAIN_ITEMS = new Set(DATA.topic_main_items);
  const LOOSE_ITEMS = new Set(DATA.topic_loose_items);

  function ilog(value) {
    return Math.floor(Math.log(value) * UNIT + 0.5);
  }
  function weightOf(key) {
    return Math.trunc(WEIGHTS[key] * UNIT);
  }
  /* Các từ tách theo khoảng trắng, viết thường, bỏ dấu câu dính ở hai đầu. */
  function bareWords(text) {
    return wsWords(text).map(bareWord).filter((w) => w);
  }
  /* Vị trí từ đầu tiên không phải từ đệm ("à", "rồi", "thì"). */
  function stripLead(bare) {
    let i = 0;
    for (let round = 0; round < 4; round++) {
      if (i >= bare.length) break;
      const size = matchAt(bare, i, LEAD);
      if (size === 0) break;
      i += size;
    }
    return i;
  }
  /* Người nói tự nêu câu hỏi để vào ý: "vậy thì nhược điểm của X là gì", "thế nào là X", "có nên mua X hay không". "Thế nên..." là nói
     tiếp ý cũ, "vậy thì không có vấn đề gì" là câu phủ định: đều không phải câu hỏi. */
  function asks(bare) {
    const n = bare.length;
    const start = n ? matchAt(bare, 0, ASK_LEADS) : 0;
    if (start >= n) return false;
    if (matchAt(bare, start, ASKED) > 0) return true;
    if (start === 0 || matchAt(bare, 0, CONTINUERS) > start) return false;
    for (let i = start + 1; i < Math.min(n, start + 20); i++) {
      if (matchAt(bare, i, ASK_ENDS) > 0 && !(bare[i] === 'gì' && bare.slice(Math.max(0, i - 4), i).some((word) => DENIALS.has(word)))) return true;
    }
    return false;
  }
  /* Các dấu hiệu ở đầu câu, cộng dồn được: "shift" (chuyển sang, còn về), "ask" (tự hỏi để vào ý), "open" (mở câu bằng "tiếp theo",
     "về..."); hoặc "cont" (mở câu bằng lời nói tiếp ý cũ: "vì vậy", "nó"). */
  function cuesOf(bare) {
    const n = bare.length;
    const cues = [];
    for (let i = 0; i < Math.min(n, CUE_REACH); i++) {
      if (matchAt(bare, i, SHIFTS) > 0 && !(i > 0 && compoundAt(bare, i))) {
        cues.push('shift');
        break;
      }
    }
    if (asks(bare)) cues.push('ask');
    let i = 0;
    for (let round = 0; round < 4; round++) {
      if (i >= n) break;
      if (matchAt(bare, i, OPENERS) > 0) {
        cues.push('open');
        break;
      }
      if (matchAt(bare, i, CONTINUERS) > 0) {
        if (!cues.length) cues.push('cont');
        break;
      }
      const size = matchAt(bare, i, LEAD);
      if (size === 0) break;
      i += size;
    }
    return cues;
  }
  /* Mục của một liệt kê nêu ở đầu câu: [danh từ, có phải mục đầu tiên]. "cái ưu điểm thứ hai là..." -> ["ưu điểm", false];
     "thứ hai là..." không có danh từ thì dùng chữ "thứ". */
  function itemOf(bare) {
    const n = bare.length;
    for (let i = 0; i < Math.min(n, CUE_REACH); i++) {
      const size = itemAt(bare, i);
      if (size === 0) continue;
      let noun = matchAt(bare, i, ITEMS);
      if (noun === 0 || noun >= size) noun = matchAt(bare, i, NUMBERED);
      return [bare.slice(i, i + noun).join(' '), matchAt(bare, i + noun, FIRST_ITEM) > 0];
    }
    const start = stripLead(bare);
    if (start < n) {
      if (matchAt(bare, start, BARE_FIRST) > 0) return ['thứ', true];
      if (matchAt(bare, start, BARE_NEXT) > 0) return ['thứ', false];
    }
    return ['', false];
  }
  /* Số mục đánh số nêu trong cùng một câu: "phần một đọc, phần hai trả lời câu hỏi, cuối cùng là phần ba" -> 3. */
  function itemsInside(bare) {
    let count = 0;
    let i = 0;
    while (i < bare.length) {
      const size = itemAt(bare, i);
      if (size > 0) count += 1;
      i += size || 1;
    }
    return count;
  }
  /* Dấu hiệu trước từng câu, xét cả bài. Một liệt kê trải gần hết bài ("vấn đề thứ nhất... thứ tư") thì mỗi mục là một ý lớn
     ("main"); liệt kê gọn trong một đoạn ("ưu điểm thứ hai", "câu hỏi thứ ba") thì mục sau vẫn thuộc ý đang nói ("sub").
     Mục lục đọc ở đầu bài ("bài gồm ba phần: một là..., hai là...") không phải là chỗ sang ý. */
  function topicCues(sentences) {
    const n = sentences.length;
    const cues = [];
    const items = [];
    for (let i = 0; i < n; i++) {
      const bare = bareWords(sentences[i].text);
      if (itemsInside(bare) >= 3) {
        cues.push(['agenda']);
        continue;
      }
      cues.push(cuesOf(bare));
      const [noun, first] = itemOf(bare);
      if (noun) items.push({ at: i, noun, first });
    }
    // gom các mục liền nhau thành từng liệt kê
    const runs = [];
    let kind = '';
    for (const item of items) {
      const loose = LOOSE_ITEMS.has(item.noun);
      if (!runs.length || item.first || (!loose && kind && item.noun !== kind)) {
        runs.push([]);
        kind = '';
      }
      if (!loose) kind = item.noun;
      runs[runs.length - 1].push(item);
    }
    for (const run of runs) {
      const firstAt = run[0].at, lastAt = run[run.length - 1].at;
      const wide = run.length >= 2 && (lastAt - firstAt) * 2 >= n;
      const agenda = run.length >= 2 && firstAt * 5 < n && lastAt - firstAt <= 2 * run.length && n >= 12;
      for (const item of run) {
        const i = item.at;
        if (agenda) cues[i] = ['agenda'];
        else if (wide || MAIN_ITEMS.has(item.noun)) cues[i] = ['main'];
        else if (item.first) cues[i] = cues[i].filter((c) => c !== 'cont' && (c !== 'open' || i * 5 < n));
        else cues[i] = ['sub'];
      }
    }
    for (let i = 1; i < n; i++) if (sentences[i - 1].question) cues[i].push('answer');
    return cues;
  }
  /* Các từ dùng để so vốn từ giữa hai đoạn: từ nội dung (bỏ từ quá chung) và các cặp từ nội dung đứng liền nhau. */
  function cohesionWords(sentence) {
    const out = [];
    let previous = '';
    for (let k = 0; k < sentence.words.length; k++) {
      let word = sentence.words[k];
      if (!sentence.flags[k] || GENERIC.has(word)) {
        previous = '';
        continue;
      }
      if (word.length > STEM && word.indexOf(' ') < 0 && ASCII_RE.test(word)) word = word.slice(0, STEM);
      out.push(word);
      if (previous) out.push(previous + '_' + word);
      previous = word;
    }
    return out;
  }
  /* costs[i][k]: giá gộp các câu i..i+k vào một ý, càng dùng lại từ của nhau thì càng rẻ. Kèm log của tổng số từ. */
  function topicCosts(units) {
    const n = units.length;
    const ids = new Map();      // từ -> số thứ tự, để đếm bằng mảng số cho nhanh trên điện thoại
    let total = 0;
    const coded = units.map((unit) => unit.map((word) => {
      let id = ids.get(word);
      if (id === undefined) { id = ids.size; ids.set(word, id); }
      total += 1;
      return id;
    }));
    const size = ids.size;
    const logs = [0];
    for (let value = 1; value < total + size + 3; value++) logs.push(ilog(value));
    const freq = new Int32Array(size);
    const costs = [];
    for (let i = 0; i < n; i++) {
      freq.fill(0);
      let count = 0, saved = 0;
      const row = [];
      for (let j = i; j < Math.min(n, i + CAP); j++) {
        for (const id of coded[j]) {
          const seen = freq[id];
          saved += (seen + 1) * logs[seen + 2] - seen * logs[seen + 1];
          freq[id] = seen + 1;
          count += 1;
        }
        // chỉ tính một nửa: từ trong lời nói lặp theo cụm nên bằng chứng từ ngữ luôn bị thổi phồng so với lời dẫn, quãng dừng
        row.push(count ? Math.floor((count * logs[count + size] - saved) / 2) : 0);
      }
      costs.push(row);
    }
    return [costs, logs[Math.max(2, total)]];
  }
  /* Giá đặt ranh giới trước từng câu: giá chung trừ đi các dấu hiệu sang ý mới, cộng thêm dấu hiệu nói tiếp. */
  function boundaryPrices(gaps, cues, logTotal) {
    const n = gaps.length;
    const base = Math.floor(WEIGHTS.split * logTotal + 0.5);
    const said = cues.map((list) => list.reduce((sum, cue) => sum + weightOf(cue), 0));
    const price = new Array(n).fill(0);
    for (let i = 1; i < n; i++) {
      let cost = base - said[i];
      if (gaps[i] >= 2) cost -= weightOf('blank');
      else if (gaps[i] === 1) cost -= weightOf('line');
      // lời dẫn kéo sang câu sau: "có những ưu điểm gì? | Đầu tiên về ưu điểm..."
      if (said[i] > 0 && i + 1 < n && said[i + 1] > 0) cost -= Math.floor(said[i + 1] / 2);
      price[i] = cost;
    }
    return price;
  }
  /* Cộng giá phạt vào các ý quá ngắn (dưới LEAST từ). sizes: số từ của từng câu. */
  function addShortCosts(costs, sizes) {
    const whole = weightOf('short');
    for (let i = 0; i < costs.length; i++) {
      let count = 0;
      for (let k = 0; k < costs[i].length; k++) {
        count += sizes[i + k];
        if (count >= LEAST) break;
        costs[i][k] += Math.floor(whole * (LEAST - count) / LEAST);
      }
    }
  }
  /* Cách chia rẻ nhất: vị trí câu mở đầu của từng ý (luôn bắt đầu bằng 0). */
  function bestSplit(costs, price) {
    const n = costs.length;
    const best = new Array(n + 1).fill(Infinity);
    const back = new Array(n + 1).fill(0);
    best[0] = 0;
    for (let i = 0; i < n; i++) {
      const start = best[i] + price[i];
      const row = costs[i];
      for (let k = 0; k < row.length; k++) {
        const value = start + row[k];
        if (value < best[i + k + 1]) {
          best[i + k + 1] = value;
          back[i + k + 1] = i;
        }
      }
    }
    const cuts = [];
    for (let j = n; j > 0;) {
      j = back[j];
      cuts.push(j);
    }
    return cuts.reverse();
  }
  /* Cách chia rẻ nhất với đúng `pieces` ý. */
  function bestSplitInto(costs, price, pieces) {
    const n = costs.length;
    let previous = new Array(n + 1).fill(Infinity);
    previous[0] = 0;
    const backs = [];
    for (let round = 0; round < pieces; round++) {
      const current = new Array(n + 1).fill(Infinity);
      const back = new Array(n + 1).fill(0);
      for (let i = 0; i < n; i++) {
        if (previous[i] === Infinity) continue;
        const start = previous[i] + price[i];
        const row = costs[i];
        for (let k = 0; k < row.length; k++) {
          const value = start + row[k];
          if (value < current[i + k + 1]) {
            current[i + k + 1] = value;
            back[i + k + 1] = i;
          }
        }
      }
      backs.push(back);
      previous = current;
    }
    if (previous[n] === Infinity) return bestSplit(costs, price);   // dài quá CAP * pieces câu: đành để nguyên cách chia mịn hơn
    const cuts = [];
    let j = n;
    for (let k = pieces - 1; k >= 0; k--) {
      j = backs[k][j];
      cuts.push(j);
    }
    return cuts.reverse();
  }
  /* Bảng giá của cả bài: chia thành các ý, rồi chia lại được sau khi bỏ một ranh giới. */
  function makeSplitter(sentences, cues) {
    const [costs, logTotal] = topicCosts(sentences.map(cohesionWords));
    addShortCosts(costs, sentences.map((s) => s.ntok));
    return { n: sentences.length, costs, price: boundaryPrices(sentences.map((s) => s.gap), cues, logTotal) };
  }
  /* Vị trí câu mở đầu của từng ý, số ý nằm trong khoảng cho trước. */
  function splitTopics(splitter, atLeast, atMost) {
    if (splitter.n === 0) return [];
    const most = Math.min(atMost, splitter.n);
    if (most < 2) return [0];
    const cuts = bestSplit(splitter.costs, splitter.price);
    if (cuts.length > most) return bestSplitInto(splitter.costs, splitter.price, most);
    if (cuts.length < Math.min(atLeast, most)) return bestSplitInto(splitter.costs, splitter.price, Math.min(atLeast, most));
    return cuts;
  }

  // ------------------------------------------------------------ đặt tên cho ý
  const NAMERS = plainIndex('topic_namers');
  const NAME_SKIP = plainIndex('topic_name_skip');
  const NAME_STOPS = plainIndex('topic_name_stops');
  const NAME_QUESTION_ENDS = plainIndex('topic_question_ends');
  const WHAT_ABOUT = plainIndex('topic_what_about');
  const WHAT_ENDS = plainIndex('topic_what_ends');
  const NAME_TAIL = new Set(DATA.topic_name_tail);
  const OPENING = plainIndex('topic_opening');
  const CLOSING = plainIndex('topic_closing');
  const NAME_HEADS = new Set(DATA.topic_name_heads);
  const NAME_BAD = new Set(DATA.topic_name_bad);
  const DIGIT_WORDS = new Set(['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'bẩy', 'tám', 'chín', 'mười', 'mốt', 'tư', 'lăm']);
  const ABOUT_LEAD = new Set(['đó', 'thì', 'còn', 'rồi', 'và', 'à', 'ờ', 'ừ', 'vâng', 'dạ', 'ok', 'thế', 'vậy', 'tiếp', 'theo', 'đầu', 'tiên',
    'nữa', 'hai', 'ba', 'tư', 'thứ', 'chút', 'riêng', 'cuối', 'cùng']);
  const NAME_BREAK = new Set([',', ';', ':', '.', '!', '?']);
  const NAME_WORDS = 8;       // tên lấy từ lời dẫn dài nhất chừng này từ
  const NAME_REACH = 18;      // lời dẫn phải nằm trong chừng này từ đầu câu
  const NAME_CHARS = 48;

  function plainJoin(words) {
    return words.map(stripPunct).join(' ');
  }
  /* Tên dùng được phải có ít nhất một từ nội dung không quá chung ("vấn đề", "phần" thì không nói lên gì). */
  function goodName(text) {
    if (NAME_BAD.has(text.toLowerCase())) return '';
    const seg = segment(tokenize(text));
    for (let k = 0; k < seg.words.length; k++) {
      if (seg.flags[k] && !GENERIC.has(seg.words[k]) && cpLen(seg.words[k]) > 1) return truncate(capitalizeFirst(text), NAME_CHARS);
    }
    return '';
  }
  /* Cụm từ gọi tên ý bắt đầu tại j: bỏ các từ dẫn còn lại ("cái", "phần thứ hai", "là"), lấy tới từ dừng đầu tiên. */
  function takeName(words, low, j) {
    const n = words.length;
    while (j < n) {
      const step = matchAt(low, j, NAMERS) || matchAt(low, j, NAME_SKIP);
      if (step === 0) break;
      j += step;
    }
    let end = j;
    while (end < n && (end - j < NAME_WORDS || (end - j < NAME_WORDS + 4 && DIGIT_WORDS.has(low[end]) && DIGIT_WORDS.has(low[end - 1])))) {
      // từ dừng, trừ khi nó là nửa sau của một từ ghép ("thực | hiện") hay chữ số ("hai | không | hai hai")
      if (matchAt(low, end, NAME_STOPS) > 0 && !(end > j && (compoundAt(low, end)
          || (low[end] === 'không' && DIGIT_WORDS.has(low[end - 1]) && end + 1 < n && DIGIT_WORDS.has(low[end + 1]))))) break;
      end += 1;
      if (NAME_BREAK.has(lastChar(words[end - 1]))) break;
    }
    while (end > j && NAME_TAIL.has(low[end - 1])) end -= 1;
    if (end === j) return '';
    if (end - j === 1 && low[j].indexOf(' ') < 0) {
      // một âm tiết thì chưa thành tên: lấy lại danh từ vừa bỏ ("phần đọc"), không có thì thôi
      if (j > 0 && NAME_HEADS.has(low[j - 1])) return capitalizeFirst(low[j - 1] + ' ' + stripPunct(words[j]));
      if (cpLen(low[j]) < 5) return '';
    }
    return goodName(plainJoin(words.slice(j, end)));
  }
  /* Tên ý mà chính người nói nêu ra ở đầu câu:
       "tiếp theo là về kết quả kinh doanh quý 1 thì..."      -> "Kết quả kinh doanh quý 1"
       "vấn đề thứ hai mình muốn nói là chi phí vận chuyển"   -> "Chi phí vận chuyển"
       "thế thì nhược điểm của nước hoa chiết là gì"          -> "Nhược điểm của nước hoa chiết"
       "vậy có nên mua nước hoa chiết hay không"              -> "Có nên mua nước hoa chiết"
     Không nêu rõ thì trả về chuỗi rỗng. */
  function announcedName(text) {
    const words = wsWords(text).filter((w) => stripPunct(w));
    const low = words.map(bareWord);
    const n = words.length;
    const reach = Math.min(n, NAME_REACH);
    // câu hỏi người nói tự nêu
    for (let i = 0; i < reach; i++) {
      const size = matchAt(low, i, ASKED);
      if (size > 0) {
        let end = i + size;
        while (end < n && end - i < 11 && matchAt(low, end, NAME_QUESTION_ENDS) === 0 && low[end] !== 'thì' && low[end] !== 'vậy' && low[end] !== 'ạ') {
          end += 1;
          const last = lastChar(words[end - 1]);
          if (last === '?' || last === ',' || last === '.' || last === ';') break;
        }
        if (end - i > size && end - i < 11) {
          const name = goodName(plainJoin(words.slice(i, end)));
          if (name) return name;
        }
      }
      if (i > 1 && low[i - 1] === 'là' && low[i] === 'gì') {
        let start = 0;
        while (start < i - 1) {
          const step = matchAt(low, start, LEAD);
          if (step === 0) break;
          start += step;
        }
        if (start < i - 1 && (low[start] === 'còn' || low[start] === 'từ' || low[start] === 'cái')) start += 1;
        if (i - 1 - start >= 2 && i - 1 - start <= 9 && itemAt(low, start) === 0) {
          const name = goodName(plainJoin(words.slice(start, i - 1)));
          if (name) return name;
        }
      }
    }
    for (let i = 0; i < Math.min(n, 4); i++) {
      const size = matchAt(low, i, WHAT_ABOUT);
      if (size === 0) continue;
      for (let j = i + size + 1; j < Math.min(n, i + size + 10); j++) {
        if (matchAt(low, j, WHAT_ENDS) === 0) continue;
        const name = goodName(plainJoin(words.slice(i + size, j)));
        if (name) return name;
        break;
      }
      break;
    }
    let i = 0;
    while (i < reach) {
      let size = itemAt(low, i);
      if (size > 0) {
        // "điểm thứ hai (mà mình muốn nói tới) là ...": tên nằm sau chữ "là"
        for (let j = i + size; j < Math.min(n, i + size + 10); j++) {
          if (low[j] !== 'là' && low[j] !== 'về') continue;
          const name = takeName(words, low, j + 1);
          if (name) return name;
          break;
        }
        i += size;
        continue;
      }
      size = matchAt(low, i, NAMERS);
      if (size === 0 && low[i] === 'về' && (i === 0 || ABOUT_LEAD.has(low[i - 1]))) size = 1;   // "về quản trị công ty thì...", nhưng không phải "quay về nhà"
      if (size > 0) {
        const name = takeName(words, low, i + size);
        if (name) return name;
        i += size;
        continue;
      }
      i += 1;
    }
    return '';
  }

  const PHRASE_WORDS = 6;
  const INNER = new Set(DATA.phrase_inner);
  const HEADS = new Set(DATA.phrase_heads);
  const WEAK = new Set(DATA.phrase_weak);
  const OPEN_END = new Set(DATA.phrase_open_end);

  /* Đếm các cụm 2 đến PHRASE_WORDS âm tiết đứng liền nhau: hai đầu là từ nội dung, giữa cụm được có "của", "đến", "và"...;
     không cắt đôi từ ghép ("mâu thuẫn giữa các biên tập | viên"). */
  function phraseCounts(sentences) {
    const counts = new Map();
    for (const s of sentences) {
      const raw = wsWords(s.text);
      const low = raw.map(bareWord);
      const n = low.length;
      const pairs = [], ok = [];
      for (let i = 0; i < n; i++) pairs.push(i + 1 < n && PAIRS.has(low[i] + ' ' + low[i + 1]));
      for (let i = 0; i < n; i++) {
        const w = low[i];
        const bound = pairs[i] || (i > 0 && pairs[i - 1]);      // "tư duy": "tư" ở đây không phải là số bốn
        ok.push(w !== '' && !STOPWORDS.has(w) && !isNumber(w) && (!DIGIT_WORDS.has(w) || bound));
      }
      for (let i = 0; i < n; i++) {
        if (!ok[i] || (i > 0 && pairs[i - 1] && !pairs[i])) continue;
        let phrase = low[i];
        for (let j = i + 1; j < Math.min(n, i + PHRASE_WORDS); j++) {
          if (NAME_BREAK.has(lastChar(raw[j - 1]))) break;
          // "kế hoạch ra mắt": "ra" thuộc từ "ra mắt" nên vẫn nằm trong cụm
          if (!ok[j] && !INNER.has(low[j]) && !(pairs[j] && ok[j + 1])) break;
          phrase += ' ' + low[j];
          if (ok[j] && !(pairs[j] && !pairs[j - 1]) && (!OPEN_END.has(low[j]) || pairs[j - 1])) bump(counts, phrase, 1);
        }
      }
    }
    return counts;
  }
  /* Độ "thành cụm" theo C-value (Frantzi & Ananiadou 2000): cụm càng dài và càng hay gặp càng cao, trừ đi những lần nó chỉ là một
     mảnh của cụm dài hơn ("phát huy tác" trong "phát huy tác dụng" thì bằng 0). */
  function phraseValues(counts) {
    const inside = new Map();
    for (const [phrase, count] of counts) {
      if (count < 2) continue;
      const words = phrase.split(' ');
      const size = words.length;
      for (let i = 0; i < size - 1; i++) {
        for (let j = i + 2; j <= size; j++) {
          if (j - i === size) continue;
          const part = words.slice(i, j).join(' ');
          if (!counts.has(part)) continue;
          let entry = inside.get(part);
          if (!entry) { entry = [0, 0]; inside.set(part, entry); }
          entry[0] += count;
          entry[1] += 1;
        }
      }
    }
    const values = new Map();
    for (const [phrase, count] of counts) {
      if (count < 2) continue;
      const weight = ilog(phrase.split(' ').length);
      const entry = inside.get(phrase);
      values.set(phrase, entry ? Math.max(0, Math.floor(weight * (count * entry[1] - entry[0]) / entry[1])) : weight * count);
    }
    return values;
  }
  /* Ghép lại danh từ chỉ loại hầu như luôn đi trước cụm: "đường đến trường" -> "con đường đến trường". */
  function withHead(phrase, sentences) {
    const words = phrase.split(' ');
    const size = words.length;
    let total = 0;
    const before = new Map();
    for (const s of sentences) {
      const low = bareWords(s.text);
      for (let i = 0; i + size <= low.length; i++) {
        let same = true;
        for (let k = 0; k < size; k++) if (low[i + k] !== words[k]) { same = false; break; }
        if (!same) continue;
        total += 1;
        if (i > 0 && HEADS.has(low[i - 1])) bump(before, low[i - 1], 1);
      }
    }
    for (const [head, count] of before) if (count * 4 >= total * 3) return head + ' ' + phrase;
    return phrase;
  }
  function nameWords(phrase) {
    return segment(tokenize(phrase)).words;
  }
  /* Cụm từ riêng của một ý: thành cụm, hay nhắc ở đây mà ít nhắc ở các ý khác. */
  function phraseName(part, whole, names, taken, floor) {
    const counts = phraseCounts(part);
    const opening = ' ' + part.slice(0, 2).map((s) => bareWords(s.text).join(' ')).join(' ') + ' ';
    const often = new Map();
    for (const s of part) for (const word of s.content) bump(often, word, 1);
    let best = '', bestValue = 0;
    for (const [phrase, base] of phraseValues(counts)) {
      if (WEAK.has(phrase) || NAME_BAD.has(phrase) || base <= 0) continue;
      let fresh = false, real = false, person = false;
      const words = nameWords(phrase);
      for (const word of words) {
        if (names.has(word)) person = true;
        if (GENERIC.has(word) || STOPWORDS.has(word) || WEAK.has(word)) continue;
        real = true;
        if (!taken.has(word)) fresh = true;
      }
      if (!fresh || !real || person) continue;
      const here = counts.get(phrase);
      let value = Math.floor(base * here / Math.max(here, whole.get(phrase) || 0));
      if (opening.indexOf(' ' + phrase + ' ') >= 0) value = Math.floor(value * 13 / 10);
      // hòa điểm thì nghiêng về cụm có từ hay nhắc hơn
      for (const word of words) if (!GENERIC.has(word)) value += 8 * Math.min(12, often.get(word) || 0);
      if (value > bestValue) { best = phrase; bestValue = value; }
    }
    if (bestValue < Math.max(floor, Math.floor(2 * ilog(2) * 8 / 10))) return '';   // gần như không nhắc lại, hoặc ý nào cũng nhắc
    return capitalizeFirst(withHead(best, part));
  }
  /* Từ khóa riêng của ý này (dùng khi không có cụm nhiều âm tiết nào nổi bật). taken: từ đã nằm trong tên bài, tên ý khác. */
  function distinctiveName(part, total, language, names, taken) {
    const local = keyphraseStats(part);
    const early = new Set();
    for (const s of part.slice(0, 2)) for (const word of s.content) early.add(word);
    let best = '', bestValue = 0;
    for (const phrase of pickKeywords(local, '', language, 12, names)) {
      const parts = local.parts.get(phrase);
      let fresh = false;
      for (const word of parts) if (!taken.has(word) && !GENERIC.has(word)) fresh = true;
      if (!fresh || WEAK.has(phrase) || NAME_BAD.has(phrase)) continue;
      const here = local.count.get(phrase);
      // một âm tiết thì phải nhắc nhiều mới đáng làm tên ("lương"), "mil" thì không
      if (parts.length === 1 && phrase.indexOf(' ') < 0 && ((here < 4 && !ASCII_RE.test(phrase)) || cpLen(phrase) < 4)) continue;
      const everywhere = total.count.has(phrase) ? total.count.get(phrase) : here;
      let value = here * here / Math.max(here, everywhere) * (1.0 + 0.4 * (parts.length - 1));
      for (const word of parts) if (early.has(word)) { value *= 1.3; break; }
      if (value > bestValue) { best = phrase; bestValue = value; }
    }
    return best ? capitalizeFirst(best) : '';
  }
  const TALK_SENTENCES = 20;      // từ chừng này câu trở lên là một bài nói, một cuộc họp thật sự chứ không phải ghi chú
  const TITLE_SHARE = 3;          // tên bài chỉ lấy cụm từ nổi bật từ một phần ba cụm nổi bật nhất trở lên
  function plainLines(sentences) {
    return sentences.map((s) => ' ' + bareWords(s.text).join(' ') + ' ');
  }
  /* Chia bài làm bốn phần bằng nhau: cụm từ có mặt từ ba phần trở lên thì là chuyện nói suốt bài. */
  function runsThrough(phrase, lines) {
    const quarters = new Set();
    lines.forEach((line, i) => { if (line.indexOf(' ' + phrase + ' ') >= 0) quarters.add(Math.floor(i * 4 / lines.length)); });
    return quarters.size >= 3;
  }
  /* Tên bài khi người nói không nêu chủ đề và người dùng không đặt tên: cụm từ nổi bật nhất trong các cụm nói suốt bài ("Nước hoa
     chiết"). Cụm chỉ nằm gọn một chỗ là tên của một ý chứ không phải chủ đề chung; cả bài chỉ có những cụm như vậy thì ghép vài cụm
     nổi bật nhất theo thứ tự nói: "Máy pha cà phê, nhân viên thu ngân, thẻ tích điểm". */
  function mainPhrase(sentences, names) {
    let found = [];
    const counts = phraseCounts(sentences);
    for (const [phrase, value] of phraseValues(counts)) {
      if (WEAK.has(phrase) || NAME_BAD.has(phrase) || counts.get(phrase) < 3) continue;
      let real = false, person = false;
      for (const word of nameWords(phrase)) {
        if (names.has(word)) person = true;
        if (!GENERIC.has(word) && !STOPWORDS.has(word) && !WEAK.has(word)) real = true;
      }
      if (real && !person && value > 0) found.push({ value, order: found.length, phrase });
    }
    if (!found.length) return '';
    found.sort((a, b) => b.value - a.value || a.order - b.order);
    const top = found[0].value;
    found = found.filter((item) => item.value * TITLE_SHARE >= top);
    const lines = plainLines(sentences);
    for (const item of found) if (runsThrough(item.phrase, lines)) return capitalizeFirst(withHead(item.phrase, sentences));
    const picked = [];
    const taken = new Set();
    for (const item of found) {
      const words = nameWords(item.phrase);
      if (picked.length === 3 || words.some((word) => taken.has(word))) continue;
      picked.push({ order: item.order, text: withHead(item.phrase, sentences) });
      for (const word of words) taken.add(word);
    }
    if (picked.length < 2 && sentences.length < TALK_SENTENCES) return '';
    picked.sort((a, b) => a.order - b.order);
    return capitalizeFirst(picked.map((item) => item.text).join(', '));
  }
  /* Chủ đề chung, thứ mà tên nhánh không nên nói lại. Tên bài chỉ là vài ý ghép lại ("Máy pha cà phê, thẻ tích điểm") hoặc trùng tên
     một ý nằm gọn một chỗ thì không phải chủ đề chung: nhánh nói về ý đó vẫn phải được mang tên ấy, không thì cả ý bị nhập vào ý bên cạnh. */
  function themeOf(title, sentences) {
    if (title.indexOf(', ') >= 0) return '';
    const phrase = bareWords(title).join(' ');
    const lines = plainLines(sentences);
    let times = 0;
    for (const line of lines) if (line.indexOf(' ' + phrase + ' ') >= 0) times += 1;
    return times >= 3 && !runsThrough(phrase, lines) ? '' : title;
  }
  /* Tên nhánh chỉ nói lại tên bài: "Chuyển kho hàng sang địa điểm" dưới gốc "Chuyển kho hàng sang địa điểm mới". Nhắc lại một
     phần nhỏ thì được: "Kế hoạch quý bốn" dưới gốc "Tình hình doanh thu quý ba và kế hoạch quý bốn". */
  function repeatsTitle(name, title) {
    const short = bareWords(name).join(' ');
    const whole = bareWords(title).join(' ');
    return short !== '' && (' ' + whole + ' ').indexOf(' ' + short + ' ') >= 0 && short.split(' ').length * 2 > whole.split(' ').length;
  }
  function countPhrases(part, index) {
    let count = 0;
    for (const s of part) if (findPhrase(s.tokens, index) >= 0) count += 1;
    return count;
  }
  /* Các ý của một cách chia, kèm tên. kind: "opening", "closing" hoặc ""; given: tên do chính người nói nêu ra. */
  function nameTopics(sentences, cues, cuts, whole, stats, title, language, names) {
    const n = sentences.length;
    const topics = cuts.map((start, k) => ({ start, end: k + 1 < cuts.length ? cuts[k + 1] : n, name: '', kind: '', given: false }));
    const taken = new Set();
    if (wsWords(title).length <= 4) {
      // tên bài ngắn ("Nước hoa chiết"): nhánh "Nước hoa" không nói thêm được gì
      for (const word of nameWords(title)) if (!STOPWORDS.has(word)) taken.add(word);
    }
    const used = new Set();
    // tên người nói nêu ra trong hai câu đầu của ý được giữ trước, tên app tự đặt phải tránh trùng
    for (let k = 0; k < topics.length; k++) {
      const topic = topics[k];
      if (k === 0 && topics.length > 2 && topic.end * 4 <= n && countPhrases(sentences.slice(0, Math.min(3, topic.end)), OPENING) > 0) {
        topic.kind = 'opening';
        if (topic.end >= 20) {
          // mở bài dài mà có nội dung riêng rõ rệt ("Môn thi đầu tiên") thì gọi theo nội dung
          topic.name = phraseName(sentences.slice(0, topic.end), whole, names, taken, 4 * UNIT);
          if (topic.name) topic.kind = '';
        }
        continue;
      }
      for (let i = topic.start; i < Math.min(topic.start + 2, topic.end); i++) {
        if (cues[i].indexOf('agenda') >= 0) break;
        const name = digitsForWords(announcedName(sentences[i].text));
        if (name && !used.has(name.toLowerCase()) && !repeatsTitle(name, title)) {
          topic.name = name;
          topic.given = true;
          used.add(name.toLowerCase());
          for (const word of nameWords(name)) taken.add(word);
          break;
        }
      }
    }
    for (let k = 0; k < topics.length; k++) {
      const topic = topics[k];
      if (topic.name || topic.kind) continue;
      const part = sentences.slice(topic.start, topic.end);
      if (k === topics.length - 1 && k > 1 && countPhrases(part, CLOSING) > 0) {
        topic.kind = 'closing';
        continue;
      }
      topic.name = phraseName(part, whole, names, taken, 0);
      if (!topic.name || repeatsTitle(topic.name, title)) topic.name = distinctiveName(part, stats, language, names, taken);
      if (repeatsTitle(topic.name, title)) topic.name = '';
      for (const word of nameWords(topic.name)) taken.add(word);
    }
    return topics;
  }
  /* Các ý theo đúng thứ tự nói, đã có tên và không trùng tên. Đoạn nào không tìm ra tên thì chưa phải là một ý: nhập nó vào ý
     bên cạnh, qua phía ranh giới yếu hơn. */
  function outline(sentences, stats, title, language, names, atLeast, atMost) {
    const cues = topicCues(sentences);
    const splitter = makeSplitter(sentences, cues);
    const whole = phraseCounts(sentences);
    title = themeOf(title, sentences);
    let cuts = splitTopics(splitter, atLeast, atMost);
    let topics = nameTopics(sentences, cues, cuts, whole, stats, title, language, names);
    while (topics.length > atLeast) {
      let weak = -1;
      for (let k = 0; k < topics.length; k++) {
        if (topics[k].name || topics[k].kind) continue;
        for (const at of [k, k + 1]) {
          if (at > 0 && at < topics.length && (weak < 0 || splitter.price[cuts[at]] > splitter.price[cuts[weak]])) weak = at;
        }
      }
      if (weak < 0) break;
      cuts = cuts.filter((_, k) => k !== weak);
      topics = nameTopics(sentences, cues, cuts, whole, stats, title, language, names);
    }
    return topics;
  }

  // =================================================================== phân tích
  const DECISION = segmentPhrases(DATA.decision_cues);
  const ACTION_STRONG = segmentPhrases(DATA.action_strong);
  const ACTION_WEAK = segmentPhrases(DATA.action_weak);
  const ASSIGN_VERBS_SEG = segmentPhrases(DATA.assign_verbs);
  const GREETING = segmentPhrases(DATA.greeting_cues);
  const INTRO = segmentPhrases(DATA.intro_cues);
  const CONCLUSION = segmentPhrases(DATA.conclusion_cues);
  const IMPORTANCE = segmentPhrases(DATA.importance_cues);
  const QUESTION_STARTS = segmentPhrases(DATA.question_starts);
  const QUESTION_ENDS = segmentPhrases(DATA.question_ends);
  const NEGATIONS = new Set(DATA.negations);
  const OWNER_VERBS = plainIndex('owner_verbs');
  const MODALS = plainIndex('modals');
  const ORG_UNITS = plainIndex('org_units');
  const UNIT_TRADES = new Set(DATA.unit_trades);              // "tổ may", "tổ ủi": tên tổ trùng với động từ
  const SUBJECTS = plainIndex('subject_pronouns');
  const DELEGATION = plainIndex('delegation_cues');
  const TRAIL = plainIndex('trail_particles');
  const DECISION_SUBJECTS = plainIndex('decision_subjects');
  const DECISION_VERBS = plainIndex('decision_verbs');
  const DECISION_LEAD = plainIndex('decision_lead');
  const TOPIC_INTRO = plainIndex('topic_intro');
  const TITLE_SKIP = new Set(DATA.title_skip);
  const TITLE_VAGUE = plainIndex('title_vague');
  const ORG_SUFFIXES = new Set(DATA.org_suffixes);
  const DONE_MARKERS = new Set(DATA.done_markers);
  const PENDING_NEAR = new Set(DATA.pending_near);
  const PENDING_FAR = new Set(DATA.pending_far);
  const AGREEMENT_FOLLOWERS = new Set(DATA.agreement_followers);
  const METRIC_UNITS = new Set(DATA.metric_units);
  const GAP_WORDS = new Set(DATA.gap_words);
  const NOT_NAMES = new Set(DATA.not_names);
  const NOT_NAMES_AFTER_HONORIFIC = new Set(DATA.not_names_after_honorific);
  const STUTTER = new Set(DATA.stutter_words);
  const DUE_PREPOSITIONS = new Set(DATA.due_prepositions);
  const DELEGATION_FILLERS = new Set(DATA.delegation_fillers);
  const TASK_LEADS = new Set(DATA.task_leads);
  const GIVEN_NAMES = new Set(DATA.given_names);
  const HONOR_NAMES = new Set(DATA.honor_names);
  const BARE_NAMES = new Set(DATA.bare_names);
  const ASSIGN_LEADS = new Set(DATA.assign_leads);
  const ASSIGN_LEAD_AT = plainIndex('assign_leads');
  const ASSIGN_FILLERS = plainIndex('assign_fillers');
  const ASSIGN_HANDOVER = plainIndex('assign_handover');
  const ASSIGN_VERBS = plainIndex('assign_verbs');
  const ASSIGN_PAST = plainIndex('assign_past');
  const ASSIGN_ENDINGS = new Set(DATA.assign_endings);
  const ASSIGN_NOT_BEFORE = new Set(DATA.assign_not_before);
  const DUE_TAIL = new Set(DATA.due_tail);
  const TRAIL_WORDS = new Set(DATA.trail_particles);
  const ASSIGN_SOFT = new Set(DATA.assign_soft);
  const ASSIGN_FAVOR_AFTER = new Set(DATA.assign_favor_after);
  const ASSIGN_AND = new Set(DATA.assign_and);
  const ASSIGN_OPEN = plainIndex('assign_open');
  const ASSIGN_TRAITS = plainIndex('assign_traits');
  const ASSIGN_FIRST = plainIndex('assign_first');
  const ASSIGN_TAKE = plainIndex('assign_take');
  const ASSIGN_SELF_TALK = plainIndex('assign_self_talk');
  const ASSIGN_PROPOSE = plainIndex('assign_propose');
  const ASSIGN_HABIT = plainIndex('assign_habit');
  const DUE_FIX = plainIndex('due_fix');
  const DUE_PAST_HEADS = new Set(DATA.due_past_heads);
  const PAST_HOI = new Set(DATA.past_hoi);
  const FAVOR_QUESTIONS = plainIndex('favor_questions');
  const EMBEDDED_QUESTIONS = plainIndex('embedded_questions');
  const SETTLE_OPEN = plainIndex('settle_open');
  const SETTLE_MARKS = plainIndex('settle_marks');
  const SETTLE_SUBJECTS = plainIndex('settle_subjects');
  const SETTLE_VERBS = new Set(DATA.settle_verbs);
  const SETTLE_LATER = plainIndex('settle_later');
  // người được gọi tên rồi giao việc: "bình ơi em...", không phải người nói tự xưng "chị lan ơi em..."
  const CALLED_PRONOUNS = new Set(['em', 'bạn', 'cậu', 'con', 'cháu', 'ông', 'bà', 'mày', 'mi']);
  const ASSIGN_ROLES = plainIndex('assign_roles');
  const ASSIGN_EVERYONE = plainIndex('assign_everyone');
  const ASSIGN_REQUEST = plainIndex('assign_request');
  const TOPIC_HEADS = plainIndex('topic_heads');
  const ASSIGN_HONORIFICS = new Set(DATA.honorifics.concat(DATA.assign_honorifics));
  const ASSIGN_TELL = new Set(DATA.assign_tell);
  const ASSIGN_NOT_AFTER = new Set(DATA.assign_not_after);
  const ASSIGN_MOTION = new Set(DATA.assign_motion);
  const ASSIGN_FAVOR = new Set(DATA.assign_favor);
  const TOPIC_BLANK = new Set(DATA.topic_blank);
  const ORDINAL_HEADS = new Set(DATA.ordinal_heads);
  // người nhờ: "giúp anh", "hộ em"
  const ASKERS = new Set(['anh', 'chị', 'em', 'tôi', 'mình', 'tui', 'cô', 'chú', 'bác', 'thầy', 'sếp', 'với', 'tớ', 'con', 'cháu']);
  // đang nói trong buổi họp "hôm nay", "tuần này" thì có thể là việc vừa làm, chưa chắc là hạn
  const GOES_ON = new Set(['nên', 'thì', 'là', 'rồi', 'vì']);
  const PRAISE = new Set(['lắm', 'quá', 'ghê', 'dữ']);
  const NOT_OR_ASK = new Set(['không', 'hông', 'chưa']);
  const BEFORE_NOT = new Set(['tôi', 'tui', 'mình', 'em', 'anh', 'chị', 'bác', 'cô', 'chú', 'con', 'cháu', 'nó', 'họ', 'ta', 'thì', 'mà', 'nếu', 'vẫn', 'cũng', 'còn', 'là']);
  const WITH_WHOM = new Set(['cho', 'với', 'của', 'cùng']);
  const TOLD_AFTER = new Set(['khỏi', 'nên', 'mà', 'giờ', 'chứ', 'đó', 'đấy']);
  const IF_AGREED = new Set(['nếu', 'khi', 'để', 'đợi', 'chờ', 'miễn', 'nào', 'phải', 'chưa', 'không']);   // "đợi | cả nhà đồng ý hết": chưa chốt
  const HERE = new Set(['này', 'ni', 'nớ', 'đó', 'ấy', 'đấy']);
  const SAID_SO = new Set(['cách', 'giá', 'ngày', 'mẫu', 'kiểu', 'mức', 'phương']);
  const TOPIC_STOPS = new Set(['thì', 'để', 'mà', 'là', 'rồi', 'có', 'bị', 'thấy', 'nghe', 'bảo', 'nói']);
  const SOMEONE = new Set(['người', 'thợ', 'họ', 'ổng', 'bả', 'tụi', 'mấy']);   // "giao hậu nghen | kêu người ta lại trám chỗ xì"
  const NUMBER_ENDS = new Set(['mươi', 'mười', 'mốt', 'một', 'hai', 'ba', 'bốn', 'tư', 'lăm', 'nhăm', 'năm', 'sáu', 'bảy', 'tám', 'chín']);
  const NOW_TIMES = new Set(['hôm nay', 'bữa nay', 'sáng nay', 'trưa nay', 'tuần này', 'hôm ni', 'bữa ni', 'sáng ni', 'trưa ni', 'tuần ni']);
  const NICELY = new Set(['ngon', 'đẹp', 'giỏi', 'khéo', 'hay', 'dở', 'siêng', 'thương']);
  const BRISKLY = new Set(['lẹ', 'nhanh', 'chậm', 'kỹ', 'sạch', 'khỏe', 'chăm']);
  const SO_MUCH = new Set(['thiệt', 'thật', 'ghê', 'lắm', 'quá', 'dữ']);
  const ON_AND_ON = new Set(['hoài', 'mãi', 'miết']);
  const NOT_ON = new Set(['cho', 'với', 'và', 'của', 'nhờ', 'giao', 'gặp', 'khuyến', 'bên', 'là']);      // "gửi cho hoài", "khuyến mãi"
  const PART_OF_DAY = new Set(['sáng', 'trưa', 'chiều', 'tối', 'đêm', 'khuya', 'hôm', 'bữa', 'ngày']);
  const HEARD_THEN = new Set(['xong', 'chứ', 'kẻo', 'trước', 'sáng', 'trưa', 'chiều', 'tối', 'mai', 'mốt', 'làm', 'chậm', 'trễ', 'hạn']);
  const RULE_START = new Set(['cấm', 'ai', 'mỗi', 'không', 'khỏi', 'bỏ', 'phải', 'chỉ']);
  const ROUNDS = new Set(['chuyến', 'đợt', 'vụ', 'mùa', 'khóa', 'buổi', 'ca', 'kỳ', 'lứa']);
  // từ đệm giữa tên và việc mà không phải lời yêu cầu: "đạt tự lên danh sách"
  const QUIET_FILLERS = new Set(['tự', 'cứ']);
  // lời gọi đứng sau cùng, bỏ đi mới thấy câu hỏi: "... chưa ạ", "... được không anh"
  const ADDRESSED = new Set(['ạ', 'anh', 'chị', 'em', 'bác', 'cô', 'chú', 'thầy', 'sếp', 'mọi người', 'các bạn', 'cả nhà', 'bác sĩ']);
  const THIRD_PERSON = new Set(['nó', 'họ', 'ổng', 'bả', 'ảnh', 'chỉ', 'cổ', 'chúng']);
  const DAY_PARTS = new Set(['tiếng', 'giờ', 'phút', 'ngày', 'tuần', 'tháng', 'bữa', 'hôm', 'lần', 'buổi']);
  const COUNTS = new Set(['một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín', 'mười', 'mỗi', 'vài', 'mấy']);
  const COMING = new Set(['tới', 'sau', 'này', 'nay', 'mai', 'mốt', 'ni']);
  const LATE_WORDS = new Set(['trễ', 'muộn', 'chậm', 'ngay', 'luôn']);
  const OFF_WORDS = new Set(['nghỉ', 'về', 'thôi']);
  const WAIT_WORDS = new Set(['chờ', 'đợi', 'chịu']);
  const THINK_WORDS = new Set(['nghĩ', 'thấy']);
  const TRAVEL_BY = new Set(['bằng', 'xe', 'tàu', 'theo']);
  const SETTLED_ENDS = new Set(['đi', 'luôn', 'thôi', 'vậy', 'liền']);
  const AS_FOLLOWS = new Set(['thế này', 'như sau', 'như này', 'như vầy']);
  const SPEAKERS = new Set(['em', 'anh', 'chị', 'tôi', 'mình', 'tớ', 'tui']);
  // "lên kế hoạch cho tuần sau": thời gian là nội dung việc, bỏ đi thì câu cụt
  const DUE_IS_OBJECT = new Set(['cho', 'của', 'về', 'với', 'bữa']);
  const DECISION_PAST = plainIndex('decision_past');
  const DECISION_OTHERS = plainIndex('decision_others');
  const DECISION_PLAIN = plainIndex('decision_cues');
  const DECISION_NOW = new Set(DATA.decision_now);
  const DUE_RE = new RegExp(DATA.due_patterns.map((p) => '(?:' + p + ')').join('|'), 'g');
  const DUE_ONLY_RE = new RegExp('^(?:' + DUE_RE.source + ')$');
  const DUE_SPAN_RE = new RegExp(DUE_RE.source, 'g');   // riêng cho splitLong: không dùng chung lastIndex với findDue
  // từ đứng ngay trước cụm thời gian cho biết đó là hạn chót ("hạn là cuối tuần", "chậm nhất thứ sáu")
  const DEADLINE_WORDS = new Set(DATA.due_prepositions.concat(['hạn', 'chót', 'deadline', 'nhất']));
  const ORDINAL_DAYS = new Set(['thứ hai', 'thứ ba', 'thứ tư', 'thứ năm', 'thứ sáu', 'thứ bảy']);
  const TERMINAL = new Set(['.', ',', ';', ':', '…', ' ']);
  const CLOSERS = new Set(['"', "'", '”', '’', ')', ']', '»']);
  const CLAUSE_END = new Set([',', ';', ':', '.']);
  const TITLE_END = new Set([',', ';', '.', '!', '?', ':']);
  const DECISION_LINKS = new Set(['là', 'rằng', 'việc', 'that']);
  const SENT_TAIL = new Set(['.', '!', '?', '…']);

  const TURN_END = new Map(Object.entries(DATA.turn_end));
  const TURN_START = new Map(Object.entries(DATA.turn_start));
  const TURN_OPEN = new Set(DATA.turn_open);
  const TURN_NOT_START = new Set(DATA.turn_not_start);       // ngay trước tên người thì đó không phải đầu lượt nói mới: "các anh", "đưa bố xem"
  const TURN_BEFORE_CALL = new Set(DATA.turn_before_call);   // cuối câu, trước lời gọi: "một bao đó | anh", "soạn rồi | anh"
  const DUE_CLOSERS = new Set(DATA.due_closers);
  const AGREED_TAIL = new Set(DATA.agreed_tail);
  const TURN_PHRASES = plainIndex('turn_phrases');            // mở đầu một lượt nói khác: "ai có ý kiến gì nữa không"
  const CLAUSE_MARKS = new Set(DATA.clause_marks);
  const FAVOR_PEOPLE = plainIndex('favor_people');            // "giúp | nhà trường", "giùm | tụi em"
  const NUMBER_UNITS = new Set(DATA.number_units);            // "trước ba mươi | phút": số lượng, không phải ngày ba mươi
  const PLACE_BEFORE = new Set(DATA.place_before);            // "đưa bé xuống | phòng y tế": nơi đến, không phải người nhận việc
  const AGREERS = plainIndex('agreers');                      // "ai cũng | ưng hết rồi", "anh em | nhứt trí rồi"
  const AGREE_VERBS = plainIndex('agree_verbs');
  const FOR_ALL = plainIndex('rule_cues');                    // "ai tạm ứng | cũng phải làm trên phần mềm"
  const OR_ELSE = plainIndex('or_else');                      // "dán nhãn vô nhé hiếu | không có ngày lấy nhầm"
  const MAI_NAMES = new Set(DATA.mai_names);                  // "mai lan", "mai hương": tên đôi; còn "mai lộc gọi mối sườn" là ngày mai
  const NOT_HEARD_BEFORE = new Set(DATA.not_heard_before);    // "khó nghe", "để nghe": nghe thật; còn "chiều thứ tư nghe" là "nhé"
  const HEARD_AFTER = new Set(DATA.heard_after);
  const CLAUSE_SOFT_MARKS = new Set(DATA.clause_soft_marks);
  const NAME_GOES_ON = new Set(DATA.name_goes_on);            // sau tên người mà là những từ này thì người đó là chủ ngữ của câu sau
  const OBJECT_VERBS = plainIndex('assign_object_verbs');     // động từ cần một người đứng sau: "nhắc | kế toán chuyển tiền"
  const DUE_GOES_ON = new Set(DATA.due_goes_on);              // đứng sau hạn chót mà việc vẫn chưa hết: "trong tuần này | rồi gửi cho anh"
  const BACK_HEADS = new Set(DATA.back_heads);                // "phía sau", "cửa trước": "sau", "trước" không thuộc về hạn chót
  const TOPIC_MAIN_HEADS = new Set(DATA.topic_main_heads);
  // sau "thôi", "vậy" mà là những từ này thì chắc là lời chốt: "thôi khỏi mướn", "vậy từ mùng một ..."
  const SETTLE_FIRM = new Set(['không', 'hông', 'khỏi', 'từ']);
  const LOOK_AGAIN = new Set(['hỏi', 'xem', 'coi', 'tính', 'báo', 'làm', 'đọc', 'lấy']);   // "để em hỏi thêm hai chỗ khác", "để em xem lại hợp đồng" là nhận việc
  const STILL_SETTLING = new Set(['mà', 'vì', 'do', 'tại', 'cho', 'là', 'thì', 'và', 'đâu', 'ạ', 'các', 'mọi']);
  const SINCE_THEN = new Set(['mà', 'tới', 'đến', 'rồi', 'giờ']);
  const SETTLE_NOT_WORK = new Set(['họp', 'tiếp', 'bàn', 'nghe', 'bắt']);
  const CONDITIONS = new Set(['nếu', 'hễ', 'lỡ', 'nhỡ']);
  const HANDING = new Set(['giao', 'phân', 'là', 'cử', 'chỉ', 'ủy', 'uỷ']);   // "giao cho", "phân công", "là phần của", "chỉ định"
  // "còn" ở đây là "vẫn còn", không phải lời chuyển ý
  const BEFORE_STILL = new Set(['xem', 'coi', 'chỉ', 'vẫn', 'đang', 'không', 'chưa', 'là', 'cũng', 'mà', 'hỏi', 'nếu']);
  const DOERS = new Set([...HONORIFICS, ...SPEAKERS, 'người', 'khách', 'họ', 'nó', 'ai', 'ta', 'tụi', 'bọn', 'mình']);
  const NEXT_DAYS = new Set(['bữa', 'hôm', 'ngày', 'tháng', 'năm']);
  const VERB_TAIL = new Set(['lại', 'thêm', 'luôn', 'ngay']);
  const WORK_REACH = 40;       // một lời giao việc dài nhất chừng này từ
  const WORK_LOOK = 16;        // nhìn chừng này từ để biết ở đây có ai được giao việc không
  const WORK_LEFT = 4;         // phần thừa ngắn hơn chừng này từ thì không tách thành câu riêng
  const TURN_BREAK = 25;       // điểm ranh giới từ mức này trở lên thì chắc là đã sang lượt nói khác
  const TOPIC_WORDS = 12;      // phần nêu việc đứng trước tên ("danh sách học sinh khối tám thì cô yến lập") dài hơn mức này là một câu khác
  const MAX_SUMMARY = 12, MAX_DECISIONS = 6, MAX_ACTIONS = 12, SUMMARY_CHARS = 180, ITEM_CHARS = 160, LEAF_CHARS = 80, TITLE_CHARS = 60;

  function dedupe(items, key) {
    const seen = new Set();
    const out = [];
    for (const item of items) {
      const k = normalizeWs(String(key ? key(item) : item)).toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(item);
    }
    return out;
  }

  // ----------------------------------------------------------- làm gọn câu
  /* Bỏ dấu chấm, phẩy... ở cuối (giữ ? và !). */
  function stripTerminal(text) {
    let end = text.length;
    while (end > 0 && TERMINAL.has(text.charAt(end - 1))) end--;
    return text.slice(0, end);
  }
  /* Bỏ từ đệm của lời nói ở đầu/cuối câu ("à thì", "nhé mọi người"), gộp từ nói vấp, viết hoa chữ đầu. */
  function cleanSentence(sentence) {
    const words = wsWords(sentence);
    const n = words.length;
    if (n === 0) return '';
    const low = words.map((w) => stripPunct(w).toLowerCase());
    let start = 0;
    for (let round = 0; round < 6; round++) {
      const size = matchAt(low, start, LEAD);
      if (size === 0 || start + size >= n) break;
      // "thế giới", "là do"...: âm tiết trông như từ đệm nhưng thật ra mở đầu một từ ghép
      if (size === 1 && COMPOUNDS.has(low[start] + ' ' + low[start + 1])) break;
      start += size;
    }
    let end = n;
    const last = words[n - 1];
    let k = last.length;
    while (k > 0 && SENT_TAIL.has(last.charAt(k - 1))) k--;
    const tail = last.slice(k);
    for (let round = 0; round < 3; round++) {
      let cut = 0;
      for (const size of [3, 2, 1]) {
        const i = end - size;
        if (i < start + 3) continue; // chừa lại ít nhất ba từ
        if (matchAt(low, i, TRAIL) === size) { cut = size; break; }
      }
      if (cut === 0) break;
      end -= cut;
    }
    const kept = words.slice(start, end);
    if (end < n) kept[kept.length - 1] = kept[kept.length - 1].replace(/[,;:]+$/, '') + tail;
    const out = [];
    let previous = '';
    for (const word of kept) {
      const bare = stripPunct(word).toLowerCase();
      if (out.length && bare && bare === previous && STUTTER.has(bare) && stripPunct(out[out.length - 1]) === out[out.length - 1]) continue;
      out.push(word);
      previous = bare;
    }
    return capitalizeFirst(out.join(' '));
  }

  // ---------------------------------------------------------------- hạn chót
  /* Cụm thời gian có dấu hiệu hạn chót ("trước thứ năm", "vào ngày 20", "hạn là cuối tuần"), khác một mốc kể chuyện
     ("hôm nay mình họp"). */
  function markedDue(low, start, found) {
    if (DUE_PREPOSITIONS.has(found.split(' ')[0])) return true;
    const before = wsWords(low.slice(0, start)).map(stripPunct);
    if (before.length && before[before.length - 1] === 'là') before.pop();
    return before.length > 0 && DEADLINE_WORDS.has(before[before.length - 1]);
  }
  /* "lớp thứ hai", "vòng thứ ba": số thứ tự, không phải ngày trong tuần. */
  function counted(before) {
    const words = wsWords(before);
    return words.length > 0 && ORDINAL_HEADS.has(stripPunct(words[words.length - 1]));
  }
  /* "vũ lo vụ định vị nghen | thứ hai là xe chạy": ngay sau lời nhờ thì "thứ hai" là ngày, không phải số thứ tự. */
  function afterSoft(before) {
    const words = wsWords(before);
    return words.length > 0 && ASSIGN_SOFT.has(stripPunct(words[words.length - 1]));
  }
  /* Mốc thời gian chỉ để kể, không phải hạn: "hôm thứ hai em soi rồi", "từ lúc chín giờ tối", "chủ nhật nào cũng phải đi". */
  function toldTime(low, start, end) {
    const before = wsWords(low.slice(0, start));
    const after = wsWords(low.slice(end));
    if (after.length && stripPunct(after[0]) === 'nào') return true;
    const last = before.length ? stripPunct(before[before.length - 1]) : '';
    const found = low.slice(start, end);
    if (last === 'từ' && after.length && SINCE_THEN.has(stripPunct(after[0]))) return true;   // "em gửi họ từ thứ năm mà chưa thấy trả lời"
    if ((found === 'hôm nay' || found === 'bữa nay' || found === 'hôm ni' || found === 'bữa ni') && COUNTS.has(last)
        && !(before.length > 1 && matchAt([stripPunct(before[before.length - 2])], 0, ORG_UNITS) > 0)) return true;   // "kêu rột rột ba bữa nay rồi"; còn "giao cho tổ hai | hôm nay"
    if (found === 'mai' && ASSIGN_HONORIFICS.has(last)) return true;   // "chị mai anh gọi lại": Mai là tên người
    const tail = found.slice(found.lastIndexOf(' ') + 1);
    if (DUE_PAST_HEADS.has(last) && !COMING.has(tail)) return true;
    return last === 'từ' && found.includes(' giờ') && tail !== 'mai';
  }
  /* Hạn chót trong câu: cụm thời gian đầu tiên có dấu hiệu hạn chót, không có thì cụm thời gian đầu tiên. Người nói tự sửa
     ("thứ ba à quên thứ tư tuần tới") thì lấy mốc sau. */
  function findDue(sentence) {
    const text = normalizeWs(sentence);
    const low = text.toLowerCase();
    const same = low.length === text.length;
    const times = [];
    DUE_RE.lastIndex = 0;
    let match;
    while ((match = DUE_RE.exec(low)) !== null) {
      const start = match.index, end = start + match[0].length;
      if (start === end) { DUE_RE.lastIndex = end + 1; continue; }
      if (start > 0 && isWordChar(charBefore(low, start))) continue;
      if (end < low.length && isWordChar(charAt(low, end))) continue;
      const found = match[0];
      if (ORDINAL_DAYS.has(found) && (start === 0 || (low.slice(end, end + 3) === ' là' && !afterSoft(low.slice(0, start)))
          || counted(low.slice(0, start)))) continue;
      if (toldTime(low, start, end)) continue;
      times.push([start, end, markedDue(low, start, found)]);
    }
    if (!times.length) return tomorrow(text);
    let k = Math.max(0, times.findIndex((time) => time[2]));
    if (low.startsWith('lúc ', times[k][0])) {   // "đoàn xuống lúc tám giờ nên phải dọn xong | trước bảy rưỡi"
      const before = times.findIndex((time, i) => i > k && low.startsWith('trước ', time[0]));
      if (before > 0) k = before;
    }
    while (k + 1 < times.length) {
      const between = wsWords(low.slice(times[k][1], times[k + 1][0])).map(stripPunct);
      if (!between.length || between.length > 4 || findPhrase(between, DUE_FIX) < 0) break;
      k += 1;
    }
    return (same ? text : low).slice(times[k][0], times[k][1]);
  }

  // ----------------------------------------------------- giao việc bằng miệng
  /* Các từ viết thường đã bỏ dấu câu; "nghe" cuối lời dặn ("chiều thứ tư nghe", "trước buổi tập tới nghe quý") đọc như "nhé". */
  function spokenLow(words) {
    const low = words.map(bareWord);
    const n = low.length;
    for (let i = 3; i < n; i++) {
      if (low[i] !== 'nghe' || NOT_HEARD_BEFORE.has(low[i - 1])) continue;
      let told = false;   // "kể chuyện cho con nít nghe"; còn "giao cho my nghe" là "giao cho My nhé"
      for (let k = Math.max(1, i - 5); k < i; k++) if (low[k] === 'cho' && !(low[k - 1] === 'giao' || low[k - 1] === 'nhường' || low[k - 1] === 'chia')) told = true;
      if (told) continue;
      if (i + 1 === n || HEARD_AFTER.has(low[i + 1]) || HEARD_THEN.has(low[i + 1]) || isGivenName(low[i + 1])) low[i] = 'nhé';
    }
    return low;
  }
  /* Bỏ từ bị lặp do nói vấp: "thôi để em em qua lấy" thành "thôi để em qua lấy"; giữ "chú chú ý" và chỗ có dấu câu. */
  function unstutter(text) {
    return text.split('\n').map((line) => {
      const words = line.split(' ');
      const bare = words.map(bareWord);
      return words.filter((word, i) => !(i > 0 && bare[i] && bare[i] === bare[i - 1] && STUTTER.has(bare[i]) && stripPunct(words[i - 1]) === words[i - 1]
        && !(i + 1 < words.length && PAIRS.has(bare[i] + ' ' + bare[i + 1])))).join(' ');
    }).join('\n');
  }
  /* "... nghen | kêu người ta lại trám chỗ xì": vẫn là việc của người vừa được giao. */
  function asksSomeone(low, i) {
    return i + 2 < low.length && (ASSIGN_TELL.has(low[i]) || low[i] === 'nhờ') && SOMEONE.has(low[i + 1]);
  }
  /* Ngay sau tên là việc phải làm: "viết bài", "đi xem mẫu", "xuống kho kiểm tra". */
  function verbFollows(low, j) {
    const n = low.length;
    if (j >= n) return false;
    if (matchAt(low, j, ASSIGN_VERBS) > 0) return true;
    if (ASSIGN_MOTION.has(low[j])) for (let k = j + 1; k < Math.min(j + 4, n); k++) if (matchAt(low, k, ASSIGN_VERBS) > 0) return true;
    return false;
  }
  /* Bỏ "thì", "sẽ", "nhớ", "giúp" đứng giữa tên và việc: [vị trí mới, có lời yêu cầu hay không]. */
  function skipFillers(low, from) {
    let j = from, asked = false;
    while (j < low.length) {
      const size = matchAt(low, j, ASSIGN_FILLERS);
      if (size === 0) break;
      if (!GAP_WORDS.has(low[j]) && !QUIET_FILLERS.has(low[j])) asked = true;
      j += size;
    }
    return [j, asked];
  }
  /* Số từ của cụm thời hạn bắt đầu đúng ở vị trí i (0 nếu không có). Một câu bị hỏi đi hỏi lại nhiều lần nên nhớ kết quả theo từng mảng từ
     (các mảng này không đổi sau khi tạo). */
  const DUE_KNOWN = new WeakMap();
  function dueAt(low, i) {
    let known = DUE_KNOWN.get(low);
    if (known === undefined) DUE_KNOWN.set(low, known = []);
    if (known[i] === undefined) {
      known[i] = 0;
      for (let size = Math.min(7, low.length - i); size > 0; size--) {
        const after = i + size;
        if (!DUE_ONLY_RE.test(low.slice(i, after).join(' ')) || (after < low.length && NUMBER_UNITS.has(low[after]) && NUMBER_ENDS.has(low[after - 1]))) continue;   // "báo trước ba mươi | phút"
        // "phun khử khuẩn từ chiều thứ bảy rồi": việc đã xong
        if (!(i > 0 && low[i > 1 && PART_OF_DAY.has(low[i - 1]) ? i - 2 : i - 1] === 'từ' && low[after] === 'rồi' && !(low[after - 1] === 'sau' || low[after - 1] === 'tới' || low[after - 1] === 'mai' || low[after - 1] === 'mốt'))) known[i] = size;
        break;
      }
    }
    return known[i];
  }
  /* Hạn nói rõ là hạn: "trước thứ sáu", "trong tuần này". */
  function isMarked(due) {
    return due !== '' && DUE_PREPOSITIONS.has(wsWords(due)[0].toLowerCase());
  }
  /* Bỏ lời mở đầu: "thôi", "còn", "ngay tối nay", "trước thứ sáu thì": [vị trí mới, có mốc thời gian ở đầu hay không]. */
  function maiName(low, i) { return low[i] === 'mai' && MAI_NAMES.has(low[i + 1]); }
  /* "mai lộc gọi mối sườn": "mai" là ngày mai; "mai lan", "mai hương" là tên đôi. */
  function maiThenName(low, i) {
    return i + 2 < low.length && low[i] === 'mai' && GIVEN_NAMES.has(low[i + 1]) && !MAI_NAMES.has(low[i + 1]) && verbFollows(low, skipFillers(low, i + 2)[0]);
  }
  /* Hạn là chữ "mai" trần đứng ngay trước tên người được giao; không có thì ''. */
  function tomorrow(text) {
    const words = wsWords(text);
    const low = words.map(bareWord);
    let i = 0;
    while (i < low.length) {
      const size = matchAt(low, i, ASSIGN_LEAD_AT) || matchAt(low, i, ASSIGN_OPEN);
      if (size === 0) break;
      i += size;
    }
    return maiThenName(low, i) ? stripPunct(words[i]) : '';
  }
  function skipLeads(low) {
    const n = low.length;
    let lead = 0, timed = false;
    while (lead < n) {
      let size = matchAt(low, lead, ASSIGN_LEAD_AT) || matchAt(low, lead, ASSIGN_OPEN);
      if (size === 0 && !timed) {   // "sáng mai lan gửi báo giá", "trước thứ sáu thì phòng kế toán nộp..."
        size = dueAt(low, lead);
        if ((low[lead] === 'mai' && lead + 1 < n && ASSIGN_HONORIFICS.has(low[lead + 1])) || maiThenName(low, lead)) size = 1;   // "mai anh tuấn qua lấy mẫu", "mai lộc gọi mối sườn"
        if (size > 0 && lead + size + 3 <= n) timed = true;
        else size = 0;
      }
      if (size === 0) break;
      lead += size;
    }
    return [lead, timed];
  }
  /* Hết lời giao việc, phần sau chỉ là giải thích: "lên sửa máy lạnh trước mười giờ nha | khách về là phải mát rồi".
     keepDue: thời hạn nói ngay sau đó vẫn thuộc lời giao việc: "lo vụ định vị nghen thứ hai | là xe chạy rồi". */
  function requestEnd(low, keepDue) {
    const n = low.length;
    for (let k = 3; k < n - 3; k++) {
      if (!ASSIGN_SOFT.has(low[k])) continue;
      const at = ASKERS.has(low[k + 1]) ? k + 2 : k + 1;
      if (verbFollows(low, skipFillers(low, at)[0]) || asksSomeone(low, at)) continue;
      const after = k + 1 + (keepDue ? dueAt(low, k + 1) : 0);
      if (after === k + 1 || (after < n && !verbFollows(low, skipFillers(low, after)[0]))) return after;
    }
    return n;
  }
  /* Chuyện đã xong ("... rồi anh"), lời phủ nhận ("... có thay cái gì đâu"), chuyện vẫn thường làm. */
  function isOver(all) {
    const low = all.slice(0, requestEnd(all, false));
    let end = low.length;
    while (end > 1 && (TRAIL_WORDS.has(low[end - 1]) || ASSIGN_SOFT.has(low[end - 1]))) end -= 1;
    if (end > 3 && low[end - 2] === 'còn' && low[end - 1] === 'gì') end -= 2;   // "phun khử khuẩn ... từ chiều thứ bảy rồi còn gì"
    if (findPhrase(low, ASSIGN_HABIT) >= 0) return true;   // "bình thường thì mình nộp báo cáo vào thứ hai"
    let last = end - 1;
    if (last > 0 && ASKERS.has(low[last])) last -= 1;
    if (low[last] === 'rồi' || (low[last] === 'đâu' && low.includes('có'))) return true;
    for (let i = 1; i < end - 1; i++) {   // "bác cả xem ngày rồi bác ấy bảo ...": kể tiếp chuyện đã làm
      if (low[i] === 'rồi' && (THIRD_PERSON.has(low[i + 1]) || (i + 2 < end && HONORIFICS.has(low[i + 1]) && low[i + 2] === 'ấy'))) return true;
    }
    return false;
  }
  /* "gọi hỏi hàng hoài", "phải gọi mãi": than phiền; không phải "gửi chị hoài", "khuyến mãi". */
  function onAndOn(low, i) { return i > 0 && ON_AND_ON.has(low[i]) && !NOT_ON.has(low[i - 1]) && !ASSIGN_HONORIFICS.has(low[i - 1]); }
  /* Lời khen, lời kể: "hân với thy tập bài mở màn nghe hay lắm", "thầy tâm cho mượn hội trường lớn rồi khỏi tốn tiền thuê",
     "bà năm nấu ngon mà", "khách gọi hỏi hàng hoài", "gọi từ sáng tới giờ". */
  function justTold(low, at, stop) {
    let end = stop;
    while (end - 1 > at && (low[end - 1] === 'luôn' || low[end - 1] === 'vậy' || low[end - 1] === 'á' || low[end - 1] === 'hà')) end -= 1;
    if (PRAISE.has(low[end - 1]) || low[end - 1] === 'nè') return true;
    for (let i = at + 1; i < end; i++) {
      const word = low[i];
      const after = i + 1 < end ? low[i + 1] : '';
      if (onAndOn(low, i)) return true;
      if ((NICELY.has(word) && (after === 'mà' || SO_MUCH.has(after))) || (BRISKLY.has(word) && SO_MUCH.has(after)) || (word === 'quên' && after === 'cả')) return true;
      if ((word === 'tới' || word === 'đến') && after === 'giờ' && low.slice(Math.max(at, i - 4), i).includes('từ')) return true;
      if ((word === 'chẳng' || word === 'chả' || word === 'không' || word === 'hông' || word === 'hổng') && after === 'ai'
          && !(low[i - 1] === 'để' || low[i - 1] === 'kẻo' || low[i - 1] === 'cho')) return true;
    }
    for (let i = at + 1; i < end - 1; i++) {
      if ((low[i] === 'rồi' && TOLD_AFTER.has(low[i + 1])) || (low[i] === 'mà' && THIRD_PERSON.has(low[i + 1]))) return true;
    }
    return false;
  }
  /* Chỗ nhắc mốc đã qua: "hôm qua", "hồi tháng trước", "từ hôm mồng hai" (-1 nếu không có). */
  function pastAt(low, due) {
    let rest = low;
    const parts = bareParts(due);
    for (let i = 0; parts.length && i + parts.length <= low.length; i++) {   // "báo cáo tuần trước thứ sáu": bỏ hạn "trước thứ sáu" thì không còn "tuần trước"
      if (parts.every((part, k) => low[i + k] === part)) {
        rest = low.slice(0, i).concat(parts.map(() => ''), low.slice(i + parts.length));
        break;
      }
    }
    const at = findPhrase(rest, ASSIGN_PAST);
    for (let i = 0; i < rest.length - 1; i++) {   // "hồi tết mình qua đó", không phải "phản hồi em"
      if (at >= 0 && i >= at) break;
      if (rest[i] === 'hồi' && PAST_HOI.has(rest[i + 1]) && (i === 0 || !PAIRS.has(rest[i - 1] + ' hồi'))) return i;
    }
    return at;
  }

  /* Người hay bộ phận nhận việc đứng ở vị trí i: [số từ, nhãn, loại]; không có thì [0, '', '']. Bộ nhận dạng viết tên bằng chữ thường nên
     phải nhận bằng danh sách tên gọi, không dựa vào chữ hoa. Loại "guess": tên lạ đứng sau xưng hô, chưa chắc là tên. */
  function spokenName(bare, low, i, honor, participants, asked) {
    const n = low.length;
    let size = 0, label = '';
    for (const name of participants) {
      const parts = bareParts(name);
      for (const at of (honor >= 0 ? [honor, i] : [i])) {
        const after = at + parts.length;
        if (after > i && after - i > size && after <= n && parts.every((part, k) => low[at + k] === part)
            && !(after < n && COMPOUNDS.has(low[after - 1] + ' ' + low[after]))) {   // "chi nhánh hà nội": "chi" không phải người tên Chi
          size = after - i;
          label = name;
        }
      }
    }
    if (size > 0) return [size, label, 'participant'];
    if (!low[i]) return [0, '', ''];   // dấu câu đứng riêng: "… ơi gửi giúp em"
    const prefix = honor >= 0 ? bare[honor] + ' ' : '';
    size = matchAt(low, i, ASSIGN_ROLES);
    if (size > 0) {
      label = bare.slice(i, i + size).join(' ');
      if (i + size < n && GIVEN_NAMES.has(low[i + size]) && (i + size + 1 >= n || !PAIRS.has(low[i + size] + ' ' + low[i + size + 1]))) {
        label += ' ' + capitalizeFirst(bare[i + size]);   // "bác sĩ hùng"
        size += 1;
      }
      return [size, prefix ? prefix + label : capitalizeFirst(label), 'org'];
    }
    if (honor < 0) {
      size = matchAt(low, i, ASSIGN_EVERYONE);
      if (size > 0) return [size, capitalizeFirst(bare.slice(i, i + size).join(' ')), 'all'];
    }
    const paired = i + 1 < n && PAIRS.has(low[i] + ' ' + low[i + 1]);   // "trung tâm", "thành lập": một từ hai tiếng, không phải tên người
    for (size = 2; size >= 1; size--) {
      if (i + size > n) continue;
      let ok = GIVEN_NAMES.has(low[i]) || (honor >= 0 && HONOR_NAMES.has(low[i])) || (i + 1 < n && low[i + 1] === 'ơi');
      if (size === 2) ok = (GIVEN_NAMES.has(low[i]) || maiName(low, i)) && (GIVEN_NAMES.has(low[i + 1]) || low[i + 1] === 'anh') && !(paired && honor < 0);
      else if (ok && !GIVEN_NAMES.has(low[i]) && (NOT_NAMES.has(low[i]) || STOPWORDS.has(low[i]) || HONORIFICS.has(low[i]))) {
        ok = honor >= 0 && HONOR_NAMES.has(low[i]);
      }
      const last = i + size - 1;
      if (ok && last + 1 < n && PAIRS.has(low[last] + ' ' + low[last + 1])) ok = false;
      if (ok) return [size, prefix + bare.slice(i, i + size).map(capitalizeFirst).join(' '), 'name'];
    }
    if (honor < 0 && BARE_NAMES.has(low[i]) && !paired && verbFollows(low, i + 1)) return [1, capitalizeFirst(bare[i]), 'guess'];   // "thơ thay giùm chị mấy bình hoa nha"
    if (honor < 0) {
      const unit = matchAt(low, i, ORG_UNITS);
      if (unit > 0) {
        const named = (count) => [count, capitalizeFirst(bare.slice(i, i + count).join(' ')), 'org'];
        const role = matchAt(low, i + unit, ASSIGN_ROLES);
        if (role > 0) return named(unit + role);   // "bên tạp vụ", "phòng kế toán"
        if (i + unit + 1 < n && UNIT_TRADES.has(low[i + unit]) && low[i + unit + 1] !== 'lại'   // "tổ may", "giao tổ ủi"; còn "đội sơn lại tường" thì "sơn" là việc
            && (asked || low[i + unit + 1] === 'ơi' || verbFollows(low, skipFillers(low, i + unit + 1)[0]))) return named(unit + 1);
        if (i + unit < n && COUNTS.has(low[i + unit])   // "nhóm hai"
            && (asked || low[i + unit + 1] === 'ơi' || verbFollows(low, skipFillers(low, i + unit + 1)[0]))) return named(unit + 1);
        if (i + unit + 1 < n && PAIRS.has(low[i + unit] + ' ' + low[i + unit + 1])   // "đội an toàn", "tổ bảo trì"
            && (asked || low[i + unit + 2] === 'ơi' || verbFollows(low, skipFillers(low, i + unit + 2)[0]))) return named(unit + 2);
        for (let more = 1; more <= 3; more++) {
          const j = i + unit + more;
          if (j >= n || NOT_NAMES.has(low[j - 1]) || HONORIFICS.has(low[j - 1]) || STOPWORDS.has(low[j - 1])) break;
          if (verbFollows(low, skipFillers(low, j)[0]) && !COMPOUNDS.has(low[j - 1] + ' ' + low[j])) return named(unit + more);
        }
      }
    } else if (!paired && cpLen(low[i]) >= 2 && ALPHA_ONLY_RE.test(low[i]) && !NOT_NAMES.has(low[i]) && !STOPWORDS.has(low[i])
        && !ASSIGN_HONORIFICS.has(low[i]) && !GENERIC.has(low[i]) && (asked || !NOT_NAMES_AFTER_HONORIFIC.has(low[i]))
        && matchAt(low, i, ASSIGN_VERBS) === 0 && matchAt(low, i, ASSIGN_FILLERS) === 0) {
      return [1, prefix + capitalizeFirst(bare[i]), 'guess'];
    }
    return [0, '', ''];
  }

  /* Những chỗ có thể nêu người nhận việc: [vị trí, hết phần nêu việc đứng trước, có lời nhờ hay giao].
     "danh sách thì | cô yến lập", "nhờ | thầy dũng làm", "việc sơn tủ để | bác thắng lo", "phần này | tuấn kiểm tra". */
  function assignmentStarts(low, lead) {
    const n = low.length;
    const starts = [[lead, lead, false]];
    const named = lead < n && matchAt(low, lead, TOPIC_HEADS) > 0;
    for (let p = lead; p < n - 1; p++) {
      const cue = matchAt(low, p, ASSIGN_REQUEST);
      if (cue > 0 && !(p > lead && PAIRS.has(low[p - 1] + ' ' + low[p]))) {
        if (ASSIGN_TELL.has(low[p]) && p > lead) continue;   // "anh tuấn bảo lan gửi": kể lại lời người khác
        // "gửi sớm để lan kiểm tra": mục đích, không phải giao việc
        if (low[p] === 'để' && p > lead && (p - lead > TOPIC_WORDS || (!named && !GAP_WORDS.has(low[p - 1])))) continue;
        starts.push([p + cue, p, true]);
      } else if (low[p] === 'thì' && p > lead && (p - lead > 1 || (!STOPWORDS.has(low[lead]) && !NOT_NAMES.has(low[lead])))) {
        starts.push([p + 1, p, false]);   // "poster thì my vẽ"
      } else if (low[p] === 'do' && p - lead >= 2) {
        starts.push([p + 1, p, false]);   // "phần âm thanh do | khoa phụ trách"
      } else if (p - lead >= 2 && named && p - lead <= TOPIC_WORDS && !ASSIGN_NOT_BEFORE.has(low[p - 1]) && !PAIRS.has(low[p - 1] + ' ' + low[p])) {
        const unit = matchAt(low, p, ORG_UNITS) > 0 && !PAIRS.has(low[p] + ' ' + low[p + 1]);
        // "phần khảo sát | nhóm hai làm"; không cắt "môi | trường", "bên | an phát"
        if (ASSIGN_HONORIFICS.has(low[p]) || unit || (GIVEN_NAMES.has(low[p]) && matchAt(low, p - 1, ORG_UNITS) === 0)) starts.push([p, p, false]);
      }
    }
    return starts;
  }

  /* Có lời nhờ: câu kết bằng "nhé", "giúp", "giùm chị"; hoặc "nha", "giúp", "hộ", "đi" đứng sau việc ("dán giúp cái biển cảnh báo",
     "my vẽ nha gửi bản nháp vào nhóm", "lên danh sách đi cuối tuần này đưa bố xem"). */
  function isPolite(low, at, end) {
    const n = low.length;
    if (ASSIGN_ENDINGS.has(low[n - 1]) || ASSIGN_ENDINGS.has(low[end - 1])
        || (end > 1 && ASKERS.has(low[end - 1]) && ASSIGN_FAVOR.has(low[end - 2]))) return true;
    for (let k = at + 1; k < n; k++) {
      if (ASSIGN_SOFT.has(low[k])) return true;
      if (low[k] === 'đi' && (k + 1 === n || low[k + 1] === 'để' || dueAt(low, k + 1) > 0)) return true;
      if (ASSIGN_FAVOR.has(low[k]) && k + 1 < n && (ASKERS.has(low[k + 1]) || ASSIGN_FAVOR_AFTER.has(low[k + 1]) || matchAt(low, k + 1, FAVOR_PEOPLE) > 0)
          && !PAIRS.has(low[k - 1] + ' ' + low[k]) && !PAIRS.has(low[k] + ' ' + low[k + 1])) return true;
    }
    return false;
  }
  /* Giữa tên và việc có lời giải thích vì sao giao cho người này; trả chỗ việc bắt đầu, không có thì -1.
     "chị nhàn | giữ sổ thì chị | đi nhắc từng nhà", "hậu | rành điện con | tháo ra coi", "quỳnh | ở hiện trường từ đầu thì | theo luôn vụ này". */
  function afterReason(low, j, honor) {
    const n = low.length;
    const trait = matchAt(low, j, ASSIGN_TRAITS) > 0;
    for (let p = j + 2; p < Math.min(j + 12, n - 1); p++) {
      const linked = low[p] === 'thì' || low[p] === 'nhờ';
      let k = linked ? p + 1 : p;
      const again = honor >= 0 ? low[k] === low[honor] : CALLED_PRONOUNS.has(low[k]);
      if (!((trait && (linked || again)) || (linked && again))) continue;
      k = skipFillers(low, again ? k + 1 : k)[0];
      if (verbFollows(low, k)) return k;
    }
    return -1;
  }
  /* Giữa tên và việc có lời chen: [chỗ việc bắt đầu, lời chen từ đâu, tới đâu]; không tìm ra việc thì [-1, 0, 0].
     "anh chiến chịu khó | hai tiếng | đo nhiệt độ", "cô hoa | khéo tay | cô trang trí", "hà ơi | cái báo giá | em gửi lại". */
  function pastAside(low, j, honor, called) {
    const n = low.length;
    let size = dueAt(low, j);
    if (size === 0 && low[j] === 'mai') size = 1;   // "nhắn tuấn | mai | đem cái thang qua"
    if (size === 0 && j + 1 < n && COUNTS.has(low[j]) && DAY_PARTS.has(low[j + 1])) size = 2;
    if (size > 0) {
      const k = skipFillers(low, j + size)[0];
      if (verbFollows(low, k)) return [k, 0, 0];
    }
    for (let p = j + 1; p < Math.min(j + 10, n - 1); p++) {
      if (honor >= 0 ? low[p] !== low[honor] : !(called && CALLED_PRONOUNS.has(low[p]))) continue;
      const k = skipFillers(low, p + 1)[0];
      if (!verbFollows(low, k)) continue;
      let until = p;
      while (until > j && GAP_WORDS.has(low[until - 1])) until -= 1;
      return called && until - j >= 2 ? [k, j, until] : [k, 0, 0];
    }
    return [-1, 0, 0];
  }
  /* Việc nói trước, gọi tên ở cuối: "in lại toàn bộ nhãn cho tôi nhé | nhung | chậm nhất thứ hai", "hỏi bên thiết kế đi | kiệt".
     Trả [người, loại, chỗ việc bắt đầu, chỗ gọi tên từ đâu tới đâu]. */
  function namedLast(bare, low, lead, participants) {
    const n = low.length;
    const at = skipFillers(low, lead)[0];
    if (!verbFollows(low, at)) return ['', '', -1, [0, 0]];
    for (let p = at + 2; p < n; p++) {
      const before = low[p - 1];
      if (!(ASSIGN_SOFT.has(before) || before === 'đi' || before === 'ạ' || ASSIGN_FAVOR.has(before)
            || (before === 'với' && (ASSIGN_FAVOR.has(low[p - 2]) || (p >= 3 && ASSIGN_FAVOR.has(low[p - 3]))))
            || (ASKERS.has(before) && !ASSIGN_HONORIFICS.has(before) && (ASSIGN_FAVOR.has(low[p - 2]) || low[p - 2] === 'cho')))) continue;
      let i = p, honor = -1;
      if (ASSIGN_HONORIFICS.has(low[i]) && i + 1 < n && matchAt(low, i, ASSIGN_ROLES) === 0) { honor = i; i += 1; }
      const [size, label, kind] = spokenName(bare, low, i, honor, participants, true);
      if (size === 0 || kind === 'guess' || kind === 'all') continue;
      let after = i + size;
      if (after < n && low[after] === 'ơi') after += 1;
      if (after < n && !(TRAIL_WORDS.has(low[after]) || ASSIGN_SOFT.has(low[after]) || DEADLINE_WORDS.has(low[after])
                         || LATE_WORDS.has(low[after]) || dueAt(low, after) > 0)) continue;   // "gửi cho anh bình xem": chưa hết câu
      return [label, kind, at, [p, after]];
    }
    return ['', '', -1, [0, 0]];
  }

  const NO_ASSIGNMENT = ['', '', -1, false, [0, 0], [0, 0]];
  /* Giao việc bằng miệng: "lan viết lại bài trước thứ sáu", "bình ơi em liên hệ khách", "nhờ thầy dũng làm phiếu đề xuất",
     "danh sách học sinh thì cô yến lập", "in lại nhãn cho tôi nhé nhung". Trả [người nhận, loại, vị trí việc bắt đầu, chắc chắn,
     phần nêu việc đứng trước tên, chỗ gọi tên nằm giữa hay sau việc]. settled: đã biết câu này giao việc cho ai, chỉ cần tìm chỗ việc bắt đầu. */
  function spokenAssignment(sentence, participants, settled) {
    const words = wsWords(sentence);
    const n = words.length;
    if (n < 4) return NO_ASSIGNMENT;
    const bare = words.map(stripPunct);
    const low = spokenLow(words);
    let end = n;
    while (end > 1 && TRAIL_WORDS.has(low[end - 1])) end -= 1;
    const due = findDue(sentence);
    if (isOver(low)) return NO_ASSIGNMENT;
    const past = pastAt(low, due);
    const [lead, timed] = skipLeads(low);
    const dated = due !== '' && !(timed && NOW_TIMES.has(due.toLowerCase()));   // "sáng nay anh tuấn gửi báo giá": có thể là chuyện đã làm
    for (const [at, until, asked] of assignmentStarts(low, lead)) {
      let i = at, honor = -1;
      if (i < n && ASSIGN_HONORIFICS.has(low[i]) && matchAt(low, i, ASSIGN_ROLES) === 0) { honor = i; i += 1; }   // "bác sĩ": "bác" không phải xưng hô
      if (i >= n) continue;
      const found = spokenName(bare, low, i, honor, participants, asked);
      const kind = found[2];
      let label = found[1];
      if (found[0] === 0) continue;
      let j = i + found[0];
      while (j + 2 < n && ASSIGN_AND.has(low[j])) {   // "lan và tuấn", "anh hùng với chị mai"
        let k = j + 1, second = -1;
        if (ASSIGN_HONORIFICS.has(low[k]) && matchAt(low, k, ASSIGN_ROLES) === 0) { second = k; k += 1; }
        const [more, other, otherKind] = spokenName(bare, low, k, second, participants, asked);
        if (more === 0 || otherKind === 'guess' || otherKind === 'all') break;
        label = label + ' ' + bare[j] + ' ' + other;
        j = k + more;
      }
      const called = j < n && low[j] === 'ơi';
      if (called) {
        j += 1;
        if (j < n && (HONORIFICS.has(low[j]) || CALLED_PRONOUNS.has(low[j]))) {
          if (honor >= 0 ? low[j] !== low[honor] : !CALLED_PRONOUNS.has(low[j])) return NO_ASSIGNMENT;   // "chị lan ơi em gửi rồi": người nói tự xưng
          j += 1;
        }
      }
      const skipped = skipFillers(low, j);
      j = skipped[0];
      const told = skipped[1];
      const rest = low.slice(j);
      if (asked && low[at - 1] === 'nhờ' && (rest.includes('mà') || rest.includes('nên'))) continue;   // "nhờ anh tuấn hỗ trợ mà xong sớm": kể công
      let topic = [lead, until];
      while (topic[1] > lead && (DELEGATION_FILLERS.has(low[topic[1] - 1]) || SPEAKERS.has(low[topic[1] - 1]))) topic = [lead, topic[1] - 1];   // "phần này thì em | nhờ anh tuấn"
      const named = matchAt(low, lead, TOPIC_HEADS) > 0 || (until > lead && (GAP_WORDS.has(low[until - 1]) || low[until] === 'là'));
      const least = low[until] === 'thì' ? 1 : 2;
      if (topic[1] - lead < least || topic[1] - lead > TOPIC_WORDS || (asked && !named && n - j >= 2)) topic = [0, 0];   // "mình gửi file rồi | nhờ tuấn gọi lại": phần trước là câu khác
      const later = afterReason(low, j, honor);
      if (later >= 0) j = later;
      if (until < at && low[until] === 'do' && matchAt(low, j, ASSIGN_HANDOVER) === 0) continue;   // "lỗi này do tuấn làm sai"
      if (!verbFollows(low, j) && (!asked || ASSIGN_TELL.has(low[until]))) {
        const [k, left, right] = pastAside(low, j, honor, called);
        if (k >= 0) {
          j = k;
          if (right > left && topic[1] === 0) topic = [left, right];
        }
      }
      if (!verbFollows(low, j)) {
        if (past >= 0) return NO_ASSIGNMENT;
        const handed = asked && low[until] !== 'để' && !ASSIGN_TELL.has(low[until]) && kind !== 'guess';
        if (!handed || (j < n && ((ASSIGN_NOT_AFTER.has(low[j]) && dueAt(low, j) === 0) || CLAUSE_END.has(lastChar(words[j - 1]))))) continue;   // "giao cho Bình, Lan sẽ hỗ trợ": phần sau là việc của người khác
        while (j < n && (ASSIGN_SOFT.has(low[j]) || TRAIL_WORDS.has(low[j]))) j += 1;   // "tin xăng dầu là phần của ban kinh tế nhé | có giá mới thì đẩy lên"
        if (n - j < 2 && topic[1] === 0) continue;
        return [label, kind, j, true, topic, [0, 0]];
      }
      const verb = matchAt(low, j, ASSIGN_VERBS);
      if (verb > 0 && j + verb < n && (low[j + verb] === 'là' || low[j + verb] === 'rằng' || (low[j + verb] === 'lại' && low[j + verb + 1] === 'là'))) {
        return NO_ASSIGNMENT;   // "anh tú báo là chiều nay mưa": thuật lại lời nói
      }
      if (low[j] === 'xin' && OFF_WORDS.has(low[j + 1])) return NO_ASSIGNMENT;   // "bé nhi xin nghỉ từ mùng tám": báo nghỉ
      if ((low[j] === 'báo' || low[j] === 'nhắn') && verb === 1) {
        const size = j + 1 < n ? dueAt(low, j + 1) : 0;
        if (size > 0 && end - (j + 1 + size) >= 2) return NO_ASSIGNMENT;   // "bên điện lực báo thứ bảy này cúp điện"
      }
      const polite = isPolite(low, j, end);
      // "hôm qua lan gửi báo giá"; còn "kiểm lại lô nhập hôm mồng ba đi nhé", "file hôm qua tâm nhớ chép hết tối nay nhé" vẫn là giao việc
      if (past >= 0 && !settled && (past < j || !(polite || isMarked(due))) && !(past < at && told && polite && dated)) return NO_ASSIGNMENT;
      if (matchAt(low, j, ASSIGN_PROPOSE) > 0 && !(called || asked || polite)) continue;   // "chị lan đề xuất chuyển ngân sách": góp ý, không phải nhận việc
      if (kind === 'guess' && honor < 0 && !(asked || polite || called || isMarked(due) || matchAt(low, j, ASSIGN_HANDOVER) > 0)) continue;   // "thọ phụ trách hồ sơ", "thọ soạn hồ sơ trước thứ sáu" thì nhận
      if (kind === 'org' && low[i] === 'bên' && matchAt(low, i + 1, ASSIGN_ROLES) === 0
          && !(asked || polite || called || told || isMarked(due))) continue;   // "bên tỉnh đoàn gửi giấy mời dự hội trại ngày mười chín": tin từ bên ngoài
      const handover = matchAt(low, j, ASSIGN_HANDOVER);
      // "khoa lo phần âm thanh" là nhận việc; "lan lo không kịp" là lo lắng
      const takes = handover > 0 && (low[j] !== 'lo' || matchAt(low, j + 1, TOPIC_HEADS) > 0);
      if (handover > 0 && verbFollows(low, j + handover)) j += handover;   // "em phụ trách liên hệ nhà cung cấp": việc là "liên hệ nhà cung cấp"
      if (n - j < 2 && topic[1] === 0) continue;
      let sure = called || ((asked || polite) && kind !== 'all') || (told && honor >= 0);
      if (!sure && dated && (isMarked(due) || !justTold(low, j, end))) sure = kind !== 'all' || !NOW_TIMES.has(due.toLowerCase());
      if (!sure && takes) sure = kind !== 'all';
      if (!(sure || settled) && justTold(low, j, end)) continue;
      // "các bạn", "mọi người" kèm phần nói trước thường là lời dẫn trong bài nói ("nếu hay thì các bạn theo dõi nhé")
      if (!(sure || settled) && (kind === 'guess' || (kind === 'all' && !((asked || polite) && topic[1] === 0)) || (at > lead && until === at))) {
        continue;   // chỉ có tên lạ, hay "cái máy anh tuấn mua": chưa đủ dấu hiệu giao việc
      }
      return [label, kind === 'guess' ? 'name' : kind === 'all' ? 'org' : kind, j, sure, topic, [0, 0]];
    }
    const [label, kind, at, gap] = namedLast(bare, low, lead, participants);
    return label && (past < 0 || past > at) ? [label, kind, at, true, [0, 0], gap] : NO_ASSIGNMENT;
  }

  /* Người nói tự nhận việc: "để tôi gọi thợ", "hồ sơ thì tui ráng làm cho xong trong tối nay", "cái đó em nhận". Không biết là ai nên
     chỉ trả [chỗ việc bắt đầu, phần nêu việc đứng trước]; không phải thì [-1, [0, 0]]. */
  function selfAssignment(sentence) {
    const none = [-1, [0, 0]];
    const low = spokenLow(wsWords(sentence));
    const n = low.length;
    if (n < 4) return none;
    let end = n;
    while (end > 1 && TRAIL_WORDS.has(low[end - 1])) end -= 1;
    const due = findDue(sentence);
    if (isOver(low) || pastAt(low, due) >= 0) return none;
    let lead = skipLeads(low)[0];
    if (low[lead] === 'cứ' && low[lead + 1] === 'để') lead += 1;   // "cứ để tui chích thuốc"
    const named = lead < n && matchAt(low, lead, TOPIC_HEADS) > 0;
    for (let p = lead; p < n - 2; p++) {
      const offered = low[p] === 'để';
      let k;
      if (offered || (low[p] === 'thì' && p > lead)) k = p + 1;
      else if (p === lead || (named && p - lead >= 2) || dueAt(low, p) > 0) k = p;   // "ủng thì tôi biết chỗ bán | chiều mai tôi qua lấy"
      else continue;
      k += dueAt(low, k);   // "thì tối nay tôi gọi điện"
      const first = matchAt(low, k, ASSIGN_FIRST);
      if (first === 0) continue;
      let j = skipFillers(low, k + first)[0];
      if (offered && low[k + first] === 'nhờ') j = k + first;   // "để chị | nhờ cô bạn dịch cho"
      const take = matchAt(low, j, ASSIGN_TAKE);
      if (take > 0) {
        const again = matchAt(low, j + take, ASSIGN_FIRST);
        const next = skipFillers(low, j + take + again)[0];
        if (again > 0 && verbFollows(low, next)) j = next;   // "em nhận em làm cái form đăng ký"
        else if (verbFollows(low, j + take)) j += take;
      } else if (!(offered && n - j >= 4 && (ASSIGN_TELL.has(low[j]) || low[j] === 'nhờ'))   // "để chị kêu bên xử lý nước qua đo"
          && !(p > lead && low[j] === 'lên' && (j + 1 >= end || dueAt(low, j + 1) > 0))   // "bảng lương thì để em lên trong tuần này"
          && (!verbFollows(low, j) || matchAt(low, j, ASSIGN_PROPOSE) > 0)) continue;   // "em đề xuất chuyển ngân sách": góp ý
      const rest = low.slice(j);
      const dated = due !== '' && (!NOW_TIMES.has(due.toLowerCase()) || rest.includes('luôn') || rest.includes('ngay'));
      const helps = low[end - 1] === 'cho';   // "để em hỏi giá lại cho"
      const will = low.slice(k + first, j).includes('sẽ');   // "anh sẽ làm việc với bên cung cấp"
      const talking = matchAt(low, j, ASSIGN_SELF_TALK);   // "để em xem", "để mình nói thêm"; "làm việc với khách" thì không
      const talk = talking > 0 && talking >= matchAt(low, j, ASSIGN_VERBS)
        && !(LOOK_AGAIN.has(low[j]) && j + 2 < n && (low[j + 1] === 'lại' || low[j + 1] === 'thêm' || low[j + 1] === 'giá'));
      if (!(offered || take > 0 || dated || will) || (talk && !dated && take === 0 && !helps)) continue;
      if (!(offered || take > 0 || will) && low.slice(j, j + 4).includes('thấy')) continue;   // "sáng thứ năm em mở ra thấy nó lên bốn mươi độ": kể lại
      let until = p;
      while (until > lead && (low[until - 1] === 'thì' || low[until - 1] === 'thôi' || low[until - 1] === 'cứ')) until -= 1;
      const here = until > lead && HERE.has(low[until - 1]) && !verbFollows(low, lead);   // "năm con đó | để tui chích thuốc"; còn "gửi cái này để em kiểm tra" là mục đích
      const whole = take > 0 && matchAt(low, j, ASSIGN_HANDOVER) >= end - j - (helps ? 1 : 0);   // "ruộng dưới để tui lo", "khăn bàn để em lo cho"
      const kept = until - lead >= 1 && until - lead <= TOPIC_WORDS && (named || here || until < p || low[p] === 'thì' || dueAt(low, p) > 0 || whole);
      if (offered && p > lead && !kept && !helps) continue;   // "gửi sớm để em kiểm tra": mục đích
      if (!kept && n - j < 2) continue;
      return [j, kept ? [lead, until] : [0, 0]];
    }
    return none;
  }

  /* Tên có trong danh sách tên gọi, không phải từ lạ đứng sau xưng hô ("gửi lại anh | file thiết kế"). */
  function isKnownName(who) {
    const parts = bareParts(who);
    const last = parts[parts.length - 1];
    return GIVEN_NAMES.has(last) || HONOR_NAMES.has(last);
  }
  /* "bị ép giá hoài | lấy đâu ra mà trả": "hoài" đứng sau một câu thì không phải tên người, trừ khi được gọi "hoài ơi". */
  function onlyAdverb(low, p) { return p > 0 && low[p] === 'hoài' && low[p + 1] !== 'ơi'; }
  /* Ngay trước p là động từ cần một người đứng sau: "nhắc | kế toán chuyển tiền", "liên hệ | bảo vệ xin mở cửa", "làm việc | với bên
     vận chuyển": người này không phải người nhận việc. */
  function takesPerson(low, p) {
    for (let size = 1; size < 4; size++) if (p >= size && matchAt(low, p - size, OBJECT_VERBS) === size) return true;
    return false;
  }
  /* Nhiều việc nói liền trong một câu: "lan viết bài trước thứ sáu | còn tuấn thì gọi cho khách"; hoặc câu nói trước dính vào lời giao việc:
     "vậy là chỉ đủ hai tuần | bạn ngọc lập đề nghị mua dầu hôm nay". Trả [[đoạn, người, hạn]]; cả câu chỉ là một việc thì trả []. */
  function splitAssignments(sentence, participants) {
    const words = wsWords(sentence);
    const n = words.length;
    const low = spokenLow(words);
    const heads = new Set(participants.map((name) => bareParts(name)[0]).filter((part) => part));
    const whole = spokenAssignment(sentence, participants);
    const lead = skipLeads(low)[0];
    const parts = [];
    let begin = 0, owner = '';
    for (let p = 4; p < n - 3; p++) {
      // p <= lead: "chiều thứ sáu này | anh phong đứng lớp", phía trước chỉ là hạn
      if (p - begin < 4 || p <= lead || ASSIGN_NOT_BEFORE.has(low[p - 1]) || ASSIGN_HONORIFICS.has(low[p - 1]) || ASSIGN_LEADS.has(low[p - 1])) continue;
      if (onlyAdverb(low, p)) continue;
      const led = ASSIGN_LEADS.has(low[p]) || ASSIGN_HONORIFICS.has(low[p]);
      const unit = matchAt(low, p, ORG_UNITS) > 0 || matchAt(low, p, ASSIGN_ROLES) > 0;
      if (!led && !unit && !GIVEN_NAMES.has(low[p]) && !heads.has(low[p])) continue;
      // "liên hệ trung | tâm kiểm định", "xuân | quỳnh chọn đề tài", "tổ | bảo vệ dán"
      if (PAIRS.has(low[p - 1] + ' ' + low[p]) || (!led && (GIVEN_NAMES.has(low[p - 1]) || matchAt(low, p - 1, ORG_UNITS) > 0))) continue;
      if (takesPerson(low, p)) continue;
      const [who, kind, , sure, topic] = spokenAssignment(words.slice(p).join(' '), participants);
      if (!who || (kind === 'name' && !isKnownName(who))) continue;
      const before = words.slice(begin, p).join(' ');
      const head = locateOwner(before, participants)[0] || spokenAssignment(before, participants)[0];
      if (head) {
        // tên trần không có "còn", "anh" đứng trước: chỉ tách khi việc trước đã nói trọn ("... trước thứ sáu | tuấn gọi cho khách"),
        // kẻo "nhờ | tuấn kiểm tra" bị coi là hai việc
        const closed = TRAIL_WORDS.has(low[p - 1]) || ASSIGN_ENDINGS.has(low[p - 1]);
        if (!closed && (!led || (kind === 'org' && !ASSIGN_LEADS.has(low[p])))) {
          const due = findDue(before);
          if (!due || !before.toLowerCase().endsWith(due.toLowerCase())) continue;
        }
        parts.push([before, head, findDue(before)]);
      } else if (begin > 0 || !sure || topic[1] > 0 || (whole[0] && whole[4][1] > 0)) {
        continue;   // phần đứng trước là tên việc ("phần in ấn quý ba tuấn lo nhé"), không phải câu khác
      }
      begin = p;
      owner = who;
    }
    if (begin === 0) return [];
    const rest = words.slice(begin).join(' ');
    parts.push([rest, owner, findDue(rest)]);
    return parts;
  }

  // ------------------------------------------------- tìm lời giao việc trong lượt nói dài, trước khi cắt câu
  function isGivenName(word) { return GIVEN_NAMES.has(word) || HONOR_NAMES.has(word); }
  /* Điểm ranh giới giữa hai lượt nói bị dính liền: điểm cắt câu thường, cộng thêm cho lời nói miệng ("... nghen | ...", "... | dạ ..."). */
  /* Từ đứng trước hay kết thúc một lượt nói, nhưng ở đây câu còn tiếp: "bận quá | nên ...", "dài quá | để anh cắt bớt",
     "là tôi không | đồng ý đâu". */
  function turnGoesOn(low, i) {
    const last = low[i - 1];
    if (GOES_ON.has(low[i]) || (PRAISE.has(last) && (low[i] === 'để' || low[i] === 'mà'))) return true;
    return NOT_OR_ASK.has(last) && i >= 2 && BEFORE_NOT.has(low[i - 2]) && !TURN_START.has(low[i])
      && !(i >= 3 && (WITH_WHOM.has(low[i - 3]) || ASSIGN_FAVOR.has(low[i - 3])));
  }
  function turnScores(words, low) {
    const scores = clauseScores(words);
    const n = low.length;
    for (let i = 1; i < n; i++) {
      let bonus = (turnGoesOn(low, i) ? 0 : TURN_END.get(low[i - 1]) || 0) + (TURN_START.get(low[i]) || 0);
      if (i + 1 < n && TURN_OPEN.has(low[i] + ' ' + low[i + 1])) bonus += 25;
      const someone = ASSIGN_HONORIFICS.has(low[i]) && i + 1 < n && isGivenName(low[i + 1]);
      if (i >= 2 && ASKERS.has(low[i - 1]) && !isGivenName(low[i])) {
        if (ASSIGN_SOFT.has(low[i - 2]) || TURN_END.has(low[i - 2]) || TURN_BEFORE_CALL.has(low[i - 2])) bonus += 30;   // "... nha em | ...", "... không bác | ..."
        else if (someone && (low[i - 2] === 'cho' || ASSIGN_FAVOR.has(low[i - 2]))) bonus += 30;   // "... từng cái khóa cho tui | ông hải kể ..."
      }
      if (matchAt(low, i, TURN_PHRASES) > 0 && !BEFORE_STILL.has(low[i - 1])) bonus += 30;   // "... mời thầy hiệu trưởng phát biểu | ai có ý kiến gì nữa không"
      if (low[i] === 'còn' && BEFORE_STILL.has(low[i - 1])) bonus -= 40;   // "hỏi thủ kho xem | còn bao nhiêu bao"
      if (low[i] === 'rồi' && verbFollows(low, skipFillers(low, i + 1)[0])) bonus -= 30;   // "chia ca với nhau | rồi báo lại": vẫn là một việc
      for (let size = 1; size < 5; size++) {   // "... đứng ra đảm nhận | giá thì nhất trí", "... không sến đâu | tiền lời thì gửi hết"
        if (i + size < n && low[i + size] === 'thì') {
          if (!STOPWORDS.has(low[i]) && !NOT_NAMES.has(low[i]) && (size === 1 || matchAt(low, i, TOPIC_HEADS) > 0)) bonus += 15;
          break;
        }
      }
      scores[i] += bonus;
    }
    return scores;
  }
  /* Hạn nói nối sau lời nhờ: "nhé | trước thứ bảy phải có", "nhé | chậm nhất là thứ hai tuần sau", "nghen | xong trong tuần này". */
  function pastDue(low, from, stop) {
    let e = from;
    for (;;) {
      let i = e;
      while (i < stop && i - e < 4 && (DUE_TAIL.has(low[i]) || DUE_PREPOSITIONS.has(low[i]) || low[i] === 'phải') && dueAt(low, i) === 0) i += 1;
      const size = i < stop ? dueAt(low, i) : 0;
      if (size === 0 || i + size > stop) return e;
      e = i + size;
      const fix = e < stop ? matchAt(low, e, DUE_FIX) : 0;
      if (fix > 0 && e + fix < stop && dueAt(low, e + fix) > 0) {   // "thứ ba | à quên thứ tư tuần tới"
        e += fix;
        continue;
      }
      while (e < stop && DUE_CLOSERS.has(low[e])) e += 1;
      return e;
    }
  }
  /* Giờ giấc: "bốn giờ", "mười một giờ", "7 giờ". */
  function clockAt(low, i) {
    for (let size = 1; size < 3; size++) {
      if (i + size < low.length && low[i + size] === 'giờ') {
        for (let k = i; k < i + size; k++) if (!COUNTS.has(low[k]) && !isNumber(low[k])) return 0;
        return size + 1;
      }
    }
    return 0;
  }
  /* Lời tán thành nói ngay sau lời chốt: "bỏ mục đấy luôn nhé | mọi người tán thành cả rồi", "... hết cho mái ấm | ai cũng đồng ý hết rồi hen". */
  function agreedEnd(low, e, stop) {
    for (let i = e; i < Math.min(e + 6, stop); i++) {
      const all = allAgreed(low, i);
      if (all > 0) return Math.min(i + all, stop);
      const size = matchAt(low, i, DECISION_PLAIN) || (low[i] === 'tán' ? 2 : 0);
      if (size > 0) {
        let after = i + size;
        while (after < stop && AGREED_TAIL.has(low[after])) after += 1;
        return after > i + size ? after : e;
      }
    }
    return e;
  }
  /* Chỗ ranh giới tốt nhất phía trước end, để thử lại với đoạn ngắn hơn: phần sau có thể là câu của người khác. */
  function trimEnd(low, turn, at, end, least) {
    let best = -1;
    for (let k = at + 3; k < end; k++) {
      if (turn[k] >= least && (best < 0 || turn[k] >= turn[best]) && low[k - 1] !== 'nghe' && pastDue(low, k, end) === k) best = k;
    }
    return best;
  }
  /* Ở p có từ chốt dài size từ ("nhất trí", "thống nhất"): [nội dung chốt bắt đầu từ đâu, hết lời tán thành ở đâu].
     "| giá thì nhất trí xe máy năm nghìn" thì nội dung nằm sau, số thứ hai là 0; "| ở sảnh thôi các bác nhất trí rồi nhé" thì nằm trước. */
  function cueStart(low, turn, p, size) {
    let after = p + size;
    while (after < low.length && AGREED_TAIL.has(low[after])) after += 1;
    const agreed = after > p + size;
    const first = Math.max(0, p - (agreed ? 24 : 10));
    const last = agreed ? p - 8 : p;
    let best = first;
    for (let q = first; q <= last; q++) if (q > 0 && (turn[q] >= turn[best] || (best === 0 && first > 0))) best = q;
    if (first === 0 && best > 0 && turn[best] < 5) best = 0;
    return [best, agreed ? after : 0];
  }
  /* Hết các động từ mở đầu việc: "gọi điện hỏi | giá", "kiểm tra lại | máy in". */
  function verbEnd(low, at) {
    let j = at;
    while (j < low.length) {
      const size = matchAt(low, j, ASSIGN_VERBS) || (ASSIGN_MOTION.has(low[j]) || VERB_TAIL.has(low[j]) ? 1 : 0);
      if (size === 0) break;
      j += size;
    }
    return j;
  }
  /* Từ e là câu khác: "... bảng chung cuối tuần này | mấy bữa nay trời mưa"; còn "... tuần này rồi gửi", "... tối nay cho khách" thì chưa hết. */
  function closes(low, turn, e, stop) {
    if (e >= stop) return true;
    if (DUE_GOES_ON.has(low[e]) || dueAt(low, e) > 0) return false;
    if ((COUNTS.has(low[e]) || isNumber(low[e])) && !NEXT_DAYS.has(low[e + 1])) return false;   // "đặt bàn tối nay | mười hai người"
    if (turn[e] < 8 && verbFollows(low, skipFillers(low, e)[0])) return false;
    for (let i = e; i < Math.min(e + 7, stop); i++) {   // "canh con nước ba mươi này | xả thêm lần nữa nha"
      if (TURN_START.has(low[i]) || low[i] === 'thì' || turn[i] >= TURN_BREAK || (i > e && ASSIGN_HONORIFICS.has(low[i])) || GIVEN_NAMES.has(low[i])) break;
      if (ASSIGN_SOFT.has(low[i])) return false;
    }
    return true;
  }
  /* Hạn nói sau lời giải thích: "lọc lại danh sách giùm tui | còn chín bài thôi | thứ sáu đưa tui coi": hết hạn ở đâu; không có thì e. */
  function lateDue(low, turn, e, stop) {
    for (let i = e + 1; i < Math.min(e + 8, stop); i++) {
      if (low[i] === 'thì' || low[i] === 'dạ' || low[i] === 'vâng' || low[i] === 'ừ' || turn[i] >= TURN_BREAK || GIVEN_NAMES.has(low[i])) break;
      const size = dueAt(low, i);
      if (size > 0) {
        const after = i + size;
        const asked = after >= stop || DUE_CLOSERS.has(low[after]) || verbFollows(low, skipFillers(low, after)[0]);
        return asked && !NOW_TIMES.has(low.slice(i, after).join(' ')) ? after : e;
      }
    }
    return e;
  }
  /* Lời giao việc có việc bắt đầu ở at thì hết ở đâu, không quá stop. settled: lời chốt, trong đó mốc thời gian không phải chỗ hết. */
  function workEnd(low, turn, at, stop, settled) {
    let k = at + 1, due = at;
    while (k < stop) {
      if (ASSIGN_SOFT.has(low[k]) || low[k] === 'ạ' || (low[k] === 'đi' && (k + 1 === stop || dueAt(low, k + 1) > 0
          || (turn[k + 1] >= 12 && !verbFollows(low, k) && !verbFollows(low, k + 1))))) {
        let e = k + 1;
        if (e < stop && ASKERS.has(low[e]) && !(e + 1 < stop && isGivenName(low[e + 1]))) e += 1;   // "nhé anh", "nha em"
        e = pastDue(low, e, stop);
        let again = skipFillers(low, e)[0];
        again += clockAt(low, again);   // "chốt sáng thứ bảy nhé | bốn giờ xuất phát"
        if (again < stop && (verbFollows(low, again) || asksSomeone(low, again))) {   // "my vẽ nha | gửi bản nháp vô nhóm trước tối chủ nhật"
          k = again + 1;
          continue;
        }
        return e;
      }
      if (settled && low[k] === 'nữa' && k + 1 < stop && !STILL_SETTLING.has(low[k + 1]) && !ASSIGN_SOFT.has(low[k + 1]) && !AGREED_TAIL.has(low[k + 1])) {
        return k + 1;   // "thôi mình không thuê bên đó nữa | để em hỏi thêm hai chỗ khác"
      }
      if (k > at + 2 && turn[k] >= TURN_BREAK && pastDue(low, k, stop) === k) return k;
      const size = k > at + 2 ? matchAt(low, k, DECISION_PLAIN) : 0;
      if (size > 0) {   // "... đứng ra đảm nhận | giá thì nhất trí xe máy năm nghìn"
        const e = cueStart(low, turn, k, size)[0];
        if (e > at + 1 && turn[e] >= 0) return e;
      }
      let whom = 0;
      if (!settled && ASSIGN_FAVOR.has(low[k]) && k + 1 < stop && !PAIRS.has(low[k - 1] + ' ' + low[k])) {
        whom = matchAt(low, k + 1, FAVOR_PEOPLE) || (ASKERS.has(low[k + 1]) ? 1 : 0);
      }
      if (whom > 0 && k + whom < stop && !(k + 1 + whom < stop && isGivenName(low[k + 1 + whom]))) {
        let e = k + 1 + whom;   // "tưới cây giúp anh | em thấy vậy là hợp lý"; còn "soạn giùm chị | mấy câu trả lời" thì chưa hết
        while (e < stop && (ASSIGN_SOFT.has(low[e]) || low[e] === 'với' || low[e] === 'luôn' || low[e] === 'ạ'
          || (low[e] === 'cái' && (e + 1 === stop || ASSIGN_SOFT.has(low[e + 1]))))) e += 1;
        e = pastDue(low, e, stop);
        const again = skipFillers(low, e)[0];
        if (ASSIGN_SOFT.has(low[e - 1]) && again < stop && (verbFollows(low, again) || asksSomeone(low, again))) {
          k = again + 1;   // "vy nhắn anh khôi giùm anh nha | xin ảnh bản phối đầy đủ"
          continue;
        }
        if ((k > verbEnd(low, at) || (e < stop && TURN_START.has(low[e]))) && closes(low, turn, e, stop)) {
          const shut = due > at || ASSIGN_SOFT.has(low[e - 1]) || (e < stop && turn[e] >= TURN_BREAK);   // "... giúp em nhé | hôm trước họ hứa thứ hai có"
          return shut ? e : lateDue(low, turn, e, stop);
        }
      }
      const dated = dueAt(low, k);
      if (dated > 0) {
        due = Math.max(due, k + dated);
        const e = pastDue(low, k, stop);
        if (!settled && e >= k + dated && closes(low, turn, e, stop)) return e;
      }
      k += 1;
    }
    if (stop - at > CLAUSE_WORDS || stop < low.length) {   // không thấy chỗ hết rõ ràng: lấy ranh giới tốt nhất, nhưng giữ hạn chót
      const e = trimEnd(low, turn, Math.min(Math.max(at, due - 3), stop), stop, 8);
      if (e > 0) return e;
    }
    return stop;
  }
  /* Ở p có "giao cho", "là phần của" mà sau tên người không còn việc gì: "| hồ sơ thầu giao cho chú sáu nhé | năm ngoái mình làm hơi vội". */
  function handedAt(words, low, turn, p, participants) {
    const n = low.length, none = [-1, -1, -1, ''];
    let i = p + matchAt(low, p, ASSIGN_REQUEST);
    if (i === p || i >= n || !HANDING.has(low[p])) return none;
    let honor = -1;
    if (ASSIGN_HONORIFICS.has(low[i]) && i + 1 < n && matchAt(low, i, ASSIGN_ROLES) === 0) { honor = i; i += 1; }
    const [size, , kind] = spokenName(low, low, i, honor, participants, true);
    if (size === 0 || kind === 'guess' || kind === 'all') return none;
    let end = i + size;
    while (end < n && (ASSIGN_SOFT.has(low[end]) || TRAIL_WORDS.has(low[end]) || ASSIGN_FAVOR.has(low[end])
      || (ASKERS.has(low[end]) && (ASSIGN_SOFT.has(low[end - 1]) || ASSIGN_FAVOR.has(low[end - 1]))))) end += 1;
    end = pastDue(low, end, Math.min(n, end + WORK_REACH));
    if (ASSIGN_SOFT.has(low[end - 1]) && asksSomeone(low, end)) end = workEnd(low, turn, end, Math.min(n, end + WORK_REACH), false);   // "giao hậu nghen | kêu người ta lại trám chỗ xì trong tháng này"
    let best = -1, value = -1000;
    for (let q = Math.max(0, p - TOPIC_WORDS); q < p - 1; q++) {
      const found = spokenAssignment(words.slice(q, end).join(' '), participants);
      if (found[0] && found[3] && q + found[4][1] === p) {
        const head = q + found[4][0];
        const score = (q === 0 ? 40 : turn[q]) + (TOPIC_MAIN_HEADS.has(low[head]) ? 50 : matchAt(low, head, TOPIC_HEADS) > 0 ? 35 : 0);
        if (score >= value) { best = q; value = score; }
      }
    }
    return best >= 0 ? [best, best, end, 'give'] : none;
  }
  /* Ở p có người được giao việc: [p, chỗ việc bắt đầu, hết lời giao việc, loại]; không thì [-1, -1, -1, '']. Loại "maybe": "giàn giáo mặt sau
     thì đội an toàn đi kiểm lại", có thể chỉ là lời kể, chỉ nhận khi cả bản ghi là một cuộc họp đang chia việc. */
  function givenAt(words, low, turn, p, participants) {
    const n = low.length, none = [-1, -1, -1, ''];
    const handed = handedAt(words, low, turn, p, participants);
    if (handed[0] >= 0 && (handed[2] >= n || !verbFollows(low, skipFillers(low, handed[2])[0]))) return handed;
    let look = Math.min(n, p + WORK_LOOK);
    let who = '', kind = '', j = -1, topic = [0, 0], gap = [0, 0];
    for (let round = 0; round < 4; round++) {
      [who, kind, j, , topic, gap] = spokenAssignment(words.slice(p, look).join(' '), participants);
      if (who) {
        const last = bareParts(who).pop();
        let at = p + j - 1;
        while (at > p && low[at] !== last) at -= 1;
        if (low[at] !== last || at - p > 6) who = '';   // "doanh thu tuần này giảm nhẹ | nhờ chị thu gọi lại mấy khách": người được giao ở chỗ khác
      }
      if (who) break;
      look = trimEnd(low, turn, p, look, 0);   // "bác thắng cập nhật bảng chung cuối tuần này | mấy bữa nay trời mưa": phần sau là câu khác
      if (look < 0) break;
    }
    if (!who) return handed;
    if (topic[1] > 0 || gap[1] > 0 || (kind === 'name' && !isKnownName(who))) return none;
    const first = workEnd(low, turn, p + j, Math.min(n, p + j + WORK_REACH), false);
    let end = first;
    const heads = [p];
    if (p > 1 && GAP_WORDS.has(low[p - 1])) for (let q = Math.max(0, p - 5); q < p - 1; q++) heads.push(q);   // "giàn giáo mặt sau thì | đội an toàn ..."
    let maybe = false;
    for (let round = 0; round < 4; round++) {
      for (const q of heads) {
        const found = spokenAssignment(words.slice(q, end).join(' '), participants);
        if (found[0] && q + found[2] === p + j) {
          if (found[3]) return [p, p + j, end, 'give'];
          maybe = maybe || (end === first && (found[4][1] > 0 || p === 0 || turn[p] >= 10));
        }
      }
      end = trimEnd(low, turn, p + j, end, 0);
      if (end < 0) break;
    }
    return maybe ? [p, p + j, first, 'maybe'] : none;
  }
  /* Ở p là tên người được gọi sau lời nhờ: "| in lại nhãn cho tôi nhé | nhung | chậm nhất thứ hai": [việc bắt đầu, hết lời giao việc];
     không phải thì [-1, -1]. */
  function calledLast(words, low, turn, p, participants) {
    const n = low.length;
    let i = p, honor = -1;
    if (ASSIGN_HONORIFICS.has(low[p]) && p + 1 < n && matchAt(low, p, ASSIGN_ROLES) === 0) { i = p + 1; honor = p; }
    const [size, , kind] = spokenName(low, low, i, honor, participants, true);
    if (size === 0 || kind === 'guess' || kind === 'all') return [-1, -1];
    let called = i + size;
    if (called < n && low[called] === 'ơi') called += 1;
    const last = pastDue(low, called, Math.min(n, called + WORK_REACH));
    if (last === called && called < n && (NAME_GOES_ON.has(low[called]) || verbFollows(low, skipFillers(low, called)[0]))) {
      // "... nhé | anh tuấn nói đúng đấy"; còn "... nhé cô yến | hôm qua tôi có ghé" thì cô yến là người được gọi
      if (!((low[called] === 'hôm' || low[called] === 'bữa') && called + 2 < n && SPEAKERS.has(low[called + 2])) && matchAt(low, called, OR_ELSE) === 0) return [-1, -1];
    }
    let best = -1, value = -1000;
    for (let q = Math.max(0, p - WORK_REACH / 2); q < p - 2; q++) {
      if (q > 0 && (PAIRS.has(low[q - 1] + ' ' + low[q]) || matchAt(low, q - 1, ASSIGN_ROLES) > 1 || (q > 1 && matchAt(low, q - 2, ASSIGN_ROLES) > 2))) continue;   // "phòng | họp", "nhà cung | cấp"
      if (q > 1 && DOERS.has(low[q - 1]) && !(low[q - 2] === 'mọi' || ASSIGN_SOFT.has(low[q - 2]) || TURN_END.has(low[q - 2])
        || ASSIGN_FAVOR.has(low[q - 2]) || TURN_BEFORE_CALL.has(low[q - 2]))) continue;   // "mình | bắt đầu nha bác sĩ", "người | tham gia": có chủ ngữ thì không phải câu nhờ
      if (q > 0 && (GIVEN_NAMES.has(low[q - 1]) || matchAt(low, q - 1, ORG_UNITS) > 0)) continue;   // "bé nhi | xin nghỉ nha bác sĩ", "bên | vận chuyển"
      // chỉ xét từ đứng trước có hay kết thúc câu không: câu nhờ mở đầu bằng động từ
      const prev = q > 0 ? low[q - 1] : '';
      let score = q === 0 ? 40 : ASSIGN_LEADS.has(prev) ? 25 : (CLAUSE.vi.ends.get(prev) || 0) + (TURN_END.get(prev) || 0) + (TURN_END.has(prev) ? 20 : 0);
      if (ASSIGN_MOTION.has(low[q]) && matchAt(low, q, ASSIGN_VERBS) === 0) score -= 10;   // "để tính sau đi | hỏi thủ kho", "xe lớn vào không được | xếp lịch"
      if (low.slice(q, p).includes('thì')) score -= 30;   // "xem thì thấy cũng ổn | làm việc với bên vận chuyển"
      const [j, told] = skipFillers(low, q);
      if (score > value && (j === q || told) && verbFollows(low, j)) {
        const [, , , sure, , gap] = spokenAssignment(words.slice(q, last).join(' '), participants);
        if (sure && gap[1] > 0 && q + gap[0] === p) { best = q; value = score; }
      }
    }
    return best >= 0 ? [best, last] : [-1, -1];
  }
  /* Ở p người nói tự nhận việc ("| để tôi gọi thợ", "| thì tui ráng làm"): [chỗ việc bắt đầu, hết lời nhận việc]; không thì [-1, -1]. */
  function offeredAt(words, low, turn, p) {
    const n = low.length;
    let end = Math.min(n, p + WORK_LOOK), at = -1;
    for (let round = 0; round < 3; round++) {
      at = selfAssignment(words.slice(p, end).join(' '))[0];
      if (at >= 0) break;
      end = trimEnd(low, turn, p + 1, end, 8);
      if (end < 0) break;
    }
    for (let i = p + 1; i < p + at; i++) if (low[i] === 'để' || low[i] === 'thì') return [-1, -1];   // "ghế | thì anh tâm chở qua còn khăn bàn để em lo": lời nhận việc ở chỗ "để" phía sau
    if (at < 0) {
      const first = p > 0 && p < n - 2 && low[p] === 'để' ? matchAt(low, p + 1, ASSIGN_FIRST) : 0;
      const take = first > 0 && p + 1 + first < n ? matchAt(low, p + 1 + first, ASSIGN_HANDOVER) : 0;
      const stop = p + 1 + first + take;
      if (take > 0 && (stop >= n || ASSIGN_SOFT.has(low[stop]) || low[stop] === 'cho' || turn[stop] >= 10)) return [p + 1 + first, stop];   // "| ruộng dưới để tui lo"
      return [-1, -1];
    }
    const longer = workEnd(low, turn, p + at, Math.min(n, p + at + WORK_REACH), false);
    return [p + at, selfAssignment(words.slice(p, longer).join(' '))[0] === at ? longer : Math.min(end, longer)];
  }
  /* Ở p có lời chốt việc: [bắt đầu, hết lời chốt]; không thì [-1, -1]. "| thôi chủ nhật này không tăng ca nữa", "| giá thì nhất trí xe máy
     năm nghìn", "| từ số sau bỏ mục đấy luôn nhé mọi người tán thành cả rồi". */
  function settledAt(low, turn, p) {
    const n = low.length;
    let size = matchAt(low, p, SETTLE_OPEN);
    if (size > 0 && p + size < n) {
      const after = p + size;
      const firm = size > 1 || SETTLE_FIRM.has(low[after]) || matchAt(low, after, SETTLE_SUBJECTS) > 0
        || matchAt(low, after, SETTLE_MARKS) > 0 || dueAt(low, after) > 0;
      if (p === 0 || turn[p] >= (firm ? 0 : 18)) {
        const end = agreedEnd(low, workEnd(low, turn, Math.min(n - 1, after + 3), Math.min(n, p + WORK_REACH), true), n);
        if (settles(low.slice(p, end).join(' '))) {
          let start = p;
          if (p > 3 && turn[p] < TURN_BREAK && findPhrase(low.slice(p, end), DECISION_PLAIN) >= 0) {
            // "| trung thu năm nay làm ở sảnh thôi không thuê sân khấu nữa các bác nhất trí rồi nhé": "thôi" thuộc câu trước
            for (let q = Math.max(0, p - 12); q < p - 3; q++) {
              if (q === 0 || (turn[q] >= 0 && (start === p || turn[q] >= turn[start]) && start !== 0)) start = q;
            }
          }
          return [start, end];
        }
      }
    }
    size = matchAt(low, p, DECISION_PLAIN);
    const agreed = size === 0 && p > 3 ? allAgreed(low, p) : 0;
    if (agreed > 0) return cueStart(low, turn, p, agreed - 1);   // điều được chốt nằm trước lời tán thành
    if (size === 0 || onlyIf(low, p) || negated(low, p, 3) || denied(low, p + size) || preceded(low, p, 1, PENDING_NEAR) || preceded(low, p, 3, PENDING_FAR)) return [-1, -1];
    for (let i = Math.max(0, p - 10); i < p; i++) if (matchAt(low, i, DECISION_PAST) > 0) return [-1, -1];   // "hồi năm kia cũng thống nhất tăng rồi ...": chuyện kể lại
    const [start, end] = cueStart(low, turn, p, size);
    return [start, end || workEnd(low, turn, Math.min(n - 1, p + size + 2), Math.min(n, p + WORK_REACH), true)];
  }
  /* Các chỗ trong lượt nói có người được giao việc ("give", "maybe"), người nói tự nhận việc ("offer") hay lời chốt ("settle"):
     [vị trí, chỗ việc bắt đầu, hết ở đâu, loại]. */
  function workMarks(words, low, turn, participants) {
    const n = low.length;
    const heads = new Set(participants.map((name) => bareParts(name)[0]).filter((part) => part));
    const marks = [];
    let p = 0;
    while (p < n) {
      const before = p > 0 ? low[p - 1] : '';
      let person = ASSIGN_HONORIFICS.has(low[p]) || GIVEN_NAMES.has(low[p]) || BARE_NAMES.has(low[p]) || heads.has(low[p]) || maiName(low, p)
        || matchAt(low, p, ORG_UNITS) > 0 || matchAt(low, p, ASSIGN_ROLES) > 0 || matchAt(low, p, ASSIGN_EVERYONE) > 0;
      if (onlyAdverb(low, p) || (PLACE_BEFORE.has(before) && (matchAt(low, p, ORG_UNITS) > 0 || matchAt(low, p, ASSIGN_ROLES) > 0))) person = false;
      let asked = matchAt(low, p, ASSIGN_REQUEST) > 0 && !(ASSIGN_TELL.has(low[p]) && p + 1 < n && PAIRS.has(low[p] + ' ' + low[p + 1]));
      if (asked && ASSIGN_TELL.has(low[p])) {
        asked = !(ASSIGN_HONORIFICS.has(before) || isGivenName(before) || SPEAKERS.has(before) || THIRD_PERSON.has(before));
      } else if (asked && low[p] === 'để') {   // "gửi sớm để lan kiểm tra" là mục đích; "bài mở bán thì để ngân viết" là giao việc
        asked = matchAt(low, p + 1, ASSIGN_FIRST) === 0 && (GAP_WORDS.has(before) || turn[p] >= 15);
      }
      if (before && (PAIRS.has(before + ' ' + low[p]) || ASSIGN_HONORIFICS.has(before)
          || (TURN_NOT_START.has(before) && !(before === 'theo' && p > 1 && ASSIGN_MOTION.has(low[p - 2]))))) person = asked = false;
      if (person && ((ASSIGN_NOT_BEFORE.has(before) && before !== 'để' && before !== 'nhờ' && before !== 'cả' && !(before === 'khi' && p > 1 && low[p - 2] === 'mọi'))
          || takesPerson(low, p))) person = false;
      const past = [2, 3, 4].some((size) => p >= size && matchAt(low, p - size, ASSIGN_PAST) === size);   // "bữa hổm | ông bảy bán được"
      if ((person || asked) && !past) {
        const mark = givenAt(words, low, turn, p, participants);
        if (mark[0] >= 0) {
          marks.push(mark);
          p = mark[1] > mark[0] ? mark[1] + 1 : mark[2];
          continue;
        }
      }
      if (person && p >= 3 && (ASSIGN_SOFT.has(before) || before === 'đi' || before === 'ạ' || ASKERS.has(before) || ASSIGN_FAVOR.has(before))) {
        // gọi tên ở cuối, việc nằm trước tên: "| in lại nhãn cho tôi nhé nhung"
        const [best, last] = calledLast(words, low, turn, p, participants);
        if (best >= 0) {
          marks.push([best, best, last, 'give']);
          p = Math.max(p + 1, last);
          continue;
        }
      }
      const first = matchAt(low, p, ASSIGN_FIRST);
      const usual = low[p] === 'thì' && [1, 2, 3].some((size) => p >= size && matchAt(low, p - size, ASSIGN_HABIT) === size);   // "bình thường | thì mình nộp báo cáo"
      const day = before === 'thôi' ? dueAt(low, p) : 0;
      const speaker = day > 0 && low[p + day] !== 'mình' ? matchAt(low, p + day, ASSIGN_FIRST) : 0;   // "thôi mai mình nghỉ" là lời chốt
      if (!usual && (low[p] === 'để' || low[p] === 'thì' || (first > 0 && (matchAt(low, p + first, ASSIGN_TAKE) > 0
          || ((before === 'vậy' || before === 'thế') && verbFollows(low, p + first))))
          || (speaker > 0 && verbFollows(low, p + day + speaker)))) {   // "giấy hết hạn rồi thôi | sáng mai em chạy đi làm lại"
        const [at, end] = offeredAt(words, low, turn, p);
        if (at >= 0) {
          marks.push([p, at, end, 'offer']);
          p = at + 1;
          continue;
        }
      }
      const [start, end] = settledAt(low, turn, p);
      if (start >= 0) marks.push([start, p, end, 'settle']);
      p += 1;
    }
    return marks;
  }
  /* Lời giao việc bắt đầu từ đâu: lùi về đầu phần nêu việc ("| poster thì my vẽ"), đầu lời dẫn ("| vậy tối nay tổ bảo vệ dán").
     Không có chỗ bắt đầu hợp lý thì -1. */
  function workStart(words, low, turn, mark, begin, participants) {
    const [p, at, end, kind] = mark;
    const stop = Math.min(end, at + 6);
    let best = p;
    let value = p > 0 && GAP_WORDS.has(low[p - 1]) ? -1000 : p === 0 ? 40 : turn[p];
    for (let q = p - 1; q >= Math.max(begin > 0 ? begin + 1 : 0, p - TOPIC_WORDS - 4); q--) {   // việc trước còn giữ ít nhất động từ của nó
      const size = dueAt(low, q);
      if (size > 0 && q + size < p) break;   // hạn của câu trước, phần nêu việc không có hạn ở trong
      if (size > 0 && begin > 0 && turn[q] < TURN_BREAK) {
        let dated = false;
        for (let i = begin; i < q; i++) if (dueAt(low, i) > 0) { dated = true; break; }
        if (!dated) break;   // "tổ một trực nhật sáng thứ hai | tổ hai trực nhật sáng thứ ba": mốc này là hạn của việc trước
      }
      const part = words.slice(q, stop).join(' ');
      let j, topic;
      if (kind !== 'offer') {
        const found = spokenAssignment(part, participants);
        if (!found[0]) continue;
        j = found[2];
        topic = found[4];
      } else {
        [j, topic] = selfAssignment(part);
      }
      const lead = skipLeads(low.slice(q, stop))[0];
      if (j !== at - q || (topic[1] === 0 && lead !== p - q)) continue;
      if (topic[1] > 0 && topic[1] <= p - q && low.slice(p, Math.min(at, p + 5)).includes('ơi')) continue;   // "| bình ơi hỏi thủ kho": phía trước không phải phần nêu việc
      if (ASSIGN_AND.has(low[q]) && q > begin) continue;   // "ghế | với đèn dây thì đội hậu cần lo"
      let score = q === 0 ? 40 : turn[q];   // đầu lượt nói
      if (topic[1] > 0) {
        const head = q + topic[0];
        if (matchAt(low, head, TOPIC_HEADS) > 0) {
          // "đèn | dây thì đội hậu cần lo": "dây" nằm trong cụm "ghế với đèn dây", không phải đầu phần nêu việc
          score += head > begin && matchAt(low, head - 1, TOPIC_HEADS) > 0 ? -20 : TOPIC_MAIN_HEADS.has(low[head]) ? 50 : 35;
        } else if (STOPWORDS.has(low[head])) {
          score -= 25;
        }
        score -= 2 * Math.max(0, p - head - 6);
        if (low[q] === 'còn' && head === q + 1 && q > 0 && !BEFORE_STILL.has(low[q - 1])) score += 40;   // "| còn khăn bàn để em lo cho"
        const inner = low.slice(head + 1, q + topic[1]);
        if (CONDITIONS.has(low[head])) score += 65;   // "| nếu khách không trả lời thì chị lan gọi lại"
        else if (inner.some((word) => CLAUSE_MARKS.has(word))) score -= 45;   // "hợp đồng mình không ký tiếp với bên ấy nữa | nhờ anh long ..."
        else if (inner.some((word) => CLAUSE_SOFT_MARKS.has(word))) score -= 20;   // "máy lạnh kêu to quá | phần in ấn thì nga ..."; còn "bài phỏng vấn dài quá | để anh cắt bớt"
      } else if ([2, 3, 4, 5, 6].some((k) => p >= k && dueAt(low, p - k) === k)) {
        score += 20;   // "| tối nay tổ bảo vệ dán giúp": mốc thời gian đứng ngay trước tên
      }
      if (score >= value) { best = q; value = score; }
    }
    return value > -1000 ? best : -1;
  }
  /* "phun khử khuẩn từ chiều thứ bảy | rồi còn gì": việc đã xong từ lúc đó, không phải lời giao việc. */
  function sinceThen(low, at, end) {
    if (low[end] !== 'rồi' || low[end - 1] === 'sau' || low[end - 1] === 'tới' || low[end - 1] === 'mai' || low[end - 1] === 'mốt') return false;
    for (let k = end - 2; k > Math.max(at, end - 7); k--) if (low[k] === 'từ') return DUE_ONLY_RE.test(low.slice(k + 1, end).join(' '));
    return false;
  }
  /* Đặt các lời giao việc rồi tới lời chốt vào lượt nói, không chồng lên nhau; mẩu thừa vài chữ thì gộp vào đoạn bên cạnh. */
  function turnSpans(words, low, turn, marks, participants) {
    const n = words.length;
    const works = marks.filter((mark) => mark[3] !== 'settle' && !sinceThen(low, mark[1], mark[2]));
    const starts = [];
    let begin = 0;
    for (const mark of works) {
      starts.push(mark[0] === mark[1] ? mark[0] : workStart(words, low, turn, mark, begin, participants));
      begin = mark[1];
    }
    const spans = [];
    begin = 0;
    for (let k = 0; k < works.length; k++) {
      if (starts[k] < begin) continue;
      const later = starts.slice(k + 1).find((start) => start > works[k][1]);
      spans.push([starts[k], Math.min(works[k][2], later === undefined ? n : later)]);
      begin = spans[spans.length - 1][1];
    }
    for (const [from, at, until, kind] of marks) {
      if (kind !== 'settle' || spans.some((span) => span[0] <= at && at < span[1])) continue;
      let start = from, end = until;
      for (const [a, b] of spans) {
        if (b <= at) start = Math.max(start, b);
        else if (a > at) end = Math.min(end, a);
      }
      if (end - start >= 5) {
        spans.push([start, end]);
        spans.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      }
    }
    const out = [];
    begin = 0;
    for (let k = 0; k < spans.length; k++) {
      let [start, end] = spans[k];
      const stop = k + 1 < spans.length ? spans[k + 1][0] : n;
      // "dạ | anh tuấn gửi": mẩu thừa thì để nguyên trong câu
      if (start > begin && start - begin < WORK_LEFT
          && ((begin === 0 && turn[start] < TURN_BREAK) || skipLeads(low.slice(begin, start + 3))[0] >= start - begin)) start = begin;
      if (stop > end && stop - end < WORK_LEFT && turn[end] < TURN_BREAK) end = stop;   // mẩu thừa vài chữ; còn "... hôm nay | ừ đúng rồi" là câu khác
      out.push([start, end]);
      begin = end;
    }
    return out;
  }
  /* Bản ghi có phải buổi họp đang chia việc không: hai lời giao việc chắc chắn, hoặc một lời giao và hai người tự nhận việc. */
  function isMeeting(assigned, offers, size) {
    return (assigned >= 2 || (assigned === 1 && offers >= 2)) && (assigned + (assigned === 1 ? offers : 0)) * 25 >= size;
  }
  /* Với từng lượt nói: các đoạn là lời giao việc, để khi cắt câu không cắt ngang và không dính với câu khác. Bộ nhận dạng không cho dấu câu
     và hay dính vài lượt nói vào một dòng; cắt theo độ dài thì mất hạn chót, mất việc. */
  function workSpans(turns, participants) {
    const found = [];
    let assigned = 0, offers = 0, total = 0;
    for (const text of turns) {
      const words = wsWords(text);
      total += words.length;
      const low = spokenLow(words);
      let scores = [], marks = [];
      if (words.length >= 4 && !words.slice(0, -1).some((w) => { const last = lastChar(w); return last === ',' || last === ';' || last === ':'; })) {
        scores = turnScores(words, low);
        marks = workMarks(words, low, scores, participants);
      }
      for (const mark of marks) {
        if (mark[3] === 'give') assigned += 1;
        if (mark[3] === 'offer') offers += 1;
      }
      found.push([words, low, scores, marks]);
    }
    const size = Math.max(turns.length, Math.floor(total / 12));   // chừng này câu, kể cả khi cả bản ghi là một dòng dài không dấu câu
    const meeting = isMeeting(assigned, offers, size);
    return found.map(([words, low, scores, marks]) => {
      // bài nói dài thì "chị hiên sẽ đăng đáp án", "cô thường đón đường đi" chỉ là lời kể
      const kept = meeting ? marks : size < TALK_SENTENCES ? marks.filter((mark) => mark[3] === 'give') : [];
      return kept.length && words.length >= 10 ? turnSpans(words, low, scores, kept, participants) : [];
    });
  }

  // --------------------------------------------------------- người phụ trách
  function isNameToken(token) {
    return cpLen(token) >= 2 && UPPER_START_RE.test(token) && ALPHA_ONLY_RE.test(token.replace(/[.\-]/g, ''));
  }
  /* Người được giao việc đích danh: tên đứng ngay sau "giao cho", "phân công"... ("việc này giao cho Bình").
     Trả về [tên, loại]; không có thì ['', '']. */
  function delegatedTo(words, bare, low, participants) {
    const n = words.length;
    for (let i = 0; i < n; i++) {
      const cue = matchAt(low, i, DELEGATION);
      if (cue === 0) continue;
      const j = i + cue;
      if (j >= n) break;
      const honor = HONORIFICS.has(low[j]) && j + 1 < n ? 1 : 0;
      // a) tên có trong danh sách người tham gia (có thể kèm xưng hô: "giao cho anh An")
      let best = '', bestSize = 0;
      for (const name of participants) {
        const label = normalizeWs(name);
        const parts = bareParts(label);
        const size = parts.length;
        if (size === 0 || size <= bestSize) continue;
        for (let off = 0; off <= honor; off++) {
          const at = j + off;
          if (at + size > n) continue;
          let ok = true;
          for (let k = 0; k < size; k++) if (low[at + k] !== parts[k]) { ok = false; break; }
          if (!ok) continue;
          // "giao cho chi nhánh": "chi" ở đây không phải tên người
          if (at + size < n && COMPOUNDS.has(low[at + size - 1] + ' ' + low[at + size])) continue;
          best = label; bestSize = size;
          break;
        }
      }
      if (best) return [best, 'participant'];
      // b) tên riêng viết hoa, có thể kèm xưng hô: "giao cho Bình", "phân công chị Lan"
      const nameTokens = [];
      let k = j + honor;
      while (k < n && nameTokens.length < 3) {
        if (!isNameToken(bare[k]) || NOT_NAMES.has(low[k])) break;
        nameTokens.push(bare[k]);
        if (CLAUSE_END.has(lastChar(words[k]))) break;
        k += 1;
      }
      if (nameTokens.length) return [(honor ? bare[j] + ' ' : '') + nameTokens.join(' '), 'name'];
      // c) xưng hô + tên viết thường (văn bản nhận dạng giọng nói): "giao cho anh hùng tìm mặt bằng"
      if (honor) {
        const word = low[j + 1];
        if (cpLen(word) >= 2 && ALPHA_ONLY_RE.test(word) && !NOT_NAMES_AFTER_HONORIFIC.has(word) && !NOT_NAMES.has(word)
            && !HONORIFICS.has(word) && !STOPWORDS.has(word) && !GENERIC.has(word)
            && matchAt(low, j + 1, OWNER_VERBS) === 0
            && !(j + 2 < n && COMPOUNDS.has(word + ' ' + low[j + 2]))) {
          return [bare[j] + ' ' + capitalizeFirst(bare[j + 1]), 'name'];
        }
      }
    }
    return ['', ''];
  }
  /* Vị trí cụm "giao cho <người phụ trách>" trong câu: [đầu cụm, ngay sau tên]; không có thì [-1, -1]. */
  function delegationSpan(low, end, ownerParts) {
    const size = ownerParts.length;
    if (size === 0) return [-1, -1];
    for (let i = 0; i < end; i++) {
      const cue = matchAt(low, i, DELEGATION);
      if (cue === 0) continue;
      const j = i + cue;
      for (let off = 0; off < 2; off++) {
        if (off === 1 && !(j < end && HONORIFICS.has(low[j]))) break;
        const at = j + off;
        if (at + size > end) continue;
        let ok = true;
        for (let k = 0; k < size; k++) if (low[at + k] !== ownerParts[k]) { ok = false; break; }
        if (ok) return [i, at + size];
      }
    }
    return [-1, -1];
  }
  /* Trả về [người phụ trách, loại, chắc chắn]. loại: participant | org | name | ''. */
  function locateOwner(sentence, participants) {
    const named = locateNamed(sentence, participants);
    if (named[2]) return named;
    const [who, kind, , sure] = spokenAssignment(sentence, participants);   // giao việc bằng miệng, tên viết thường
    return sure ? [who, kind, true] : named;
  }

  function locateNamed(sentence, participants) {
    const words = wsWords(sentence);
    const n = words.length;
    if (n === 0) return ['', '', false];
    const bare = words.map(stripPunct);
    const low = bare.map((b) => b.toLowerCase());
    // 0) Giao việc đích danh: người nhận việc mới là người phụ trách ("anh Hùng sẽ giao cho Bình liên hệ...")
    const delegated = delegatedTo(words, bare, low, participants);
    if (delegated[0]) return [delegated[0], delegated[1], true];
    let verbAt = -1;
    for (let i = 0; i < n; i++) {
      if (matchAt(low, i, OWNER_VERBS) > 0 && !(i > 0 && PAIRS.has(low[i - 1] + ' ' + low[i]))) { verbAt = i; break; }   // "đội hậu cần lo"
    }
    // tên có thể cách động từ một từ đệm: "em Minh thì cần ..."
    let nameEnd = verbAt;
    if (verbAt >= 2 && GAP_WORDS.has(low[verbAt - 1])) nameEnd = verbAt - 1;
    // 1) Người tham gia được nêu tên
    let beforePos = -1, beforeSize = 0, beforeName = '';
    let firstPos = -1, firstSize = 0, firstName = '';
    for (const name of participants) {
      const label = normalizeWs(name);
      const parts = wsWords(label).map((w) => stripPunct(w).toLowerCase()).filter((p) => p);
      const size = parts.length;
      if (size === 0) continue;
      for (let i = 0; i + size <= n; i++) {
        let ok = true;
        for (let k = 0; k < size; k++) if (low[i + k] !== parts[k]) { ok = false; break; }
        if (!ok) continue;
        // "phương án", "chi nhánh": trùng tên người tham gia nhưng là một phần của từ ghép
        if (i + size < n && COMPOUNDS.has(low[i + size - 1] + ' ' + low[i + size])) continue;
        if (i > 0 && COMPOUNDS.has(low[i - 1] + ' ' + low[i])) continue;
        if (firstPos < 0 || i < firstPos || (i === firstPos && size > firstSize)) { firstPos = i; firstSize = size; firstName = label; }
        if (verbAt >= 0 && i < verbAt && (i > beforePos || (i === beforePos && size > beforeSize))) {
          beforePos = i; beforeSize = size; beforeName = label;
        }
      }
    }
    if (beforePos >= 0) return [beforeName, 'participant', beforePos + beforeSize === nameEnd];
    if (firstPos >= 0) return [firstName, 'participant', false];
    if (verbAt <= 0) return ['', '', false];
    // 2) Đơn vị/nhóm: "bộ phận marketing cần...", "phòng kế toán sẽ...", "the marketing team should..."
    for (let j = Math.max(0, nameEnd - 5); j < nameEnd; j++) {
      const size = matchAt(low, j, ORG_UNITS);
      if (size === 0) continue;
      const rest = nameEnd - (j + size);
      if (rest < 1 || rest > 3) continue;
      if (j > 0 && !STOPWORDS.has(low[j - 1]) && !NOT_NAMES.has(low[j - 1]) && !CLAUSE_END.has(lastChar(words[j - 1]))) continue;
      let ok = true;
      for (let k = j + size; k < nameEnd; k++) {
        const word = low[k];
        if (!word || NOT_NAMES.has(word) || GENERIC.has(word) || STOPWORDS.has(word) || HONORIFICS.has(word)) { ok = false; break; }
      }
      if (ok) return [capitalizeFirst(bare.slice(j, nameEnd).join(' ')), 'org', true];
    }
    if (nameEnd >= 2 && ORG_SUFFIXES.has(low[nameEnd - 1])) {
      let j = nameEnd - 2;
      if (low[j] && !STOPWORDS.has(low[j]) && !NOT_NAMES.has(low[j])) {
        if (j >= 1 && low[j - 1] && !STOPWORDS.has(low[j - 1]) && !NOT_NAMES.has(low[j - 1])) j -= 1;
        return [capitalizeFirst(bare.slice(j, nameEnd).join(' ')), 'org', true];
      }
    }
    // 3) Tên riêng viết hoa đứng ngay trước động từ giao việc ở đầu mệnh đề
    if (verbAt <= 7) {
      const name = [];
      let k = nameEnd - 1;
      while (k >= 0 && name.length < 3) {
        const token = words[k].replace(/^[,;:]+|[,;:]+$/g, '');
        if (!isNameToken(token)) break;
        name.unshift(token);
        k -= 1;
      }
      if (name.length) {
        const honorific = HONORIFICS.has(name[0].replace(/\.+$/, '').toLowerCase());
        const core = honorific ? name.slice(1) : name;
        let valid = core.length > 0;
        for (const part of core) if (NOT_NAMES.has(part.toLowerCase())) { valid = false; break; }
        if (valid) return [name.join(' '), 'name', true];
      }
    }
    // 4) Xưng hô + tên viết thường (văn bản nhận dạng giọng nói thường không viết hoa): "anh an sẽ ..."
    for (const size of [2, 1]) {
      const h = nameEnd - size - 1;
      if (h < 0 || !HONORIFICS.has(low[h])) continue;
      let ok = true;
      for (let k = h + 1; k < nameEnd; k++) {
        const word = low[k];
        if (cpLen(word) < 2 || !ALPHA_ONLY_RE.test(word) || NOT_NAMES_AFTER_HONORIFIC.has(word) || NOT_NAMES.has(word)
            || HONORIFICS.has(word)) { ok = false; break; }
      }
      if (ok) {
        const rest = [];
        for (let k = h + 1; k < nameEnd; k++) rest.push(capitalizeFirst(bare[k]));
        return [bare[h] + ' ' + rest.join(' '), 'name', true];
      }
    }
    return ['', '', false];
  }
  function findOwner(sentence, participants) {
    return locateOwner(sentence, participants || [])[0];
  }

  // ----------------------------------------------------------- phân loại câu
  function firstSyllable(word) {
    const space = word.indexOf(' ');
    return space < 0 ? word : word.slice(0, space);
  }
  function preceded(words, pos, reach, markers) {
    for (let k = pos - 1; k > pos - 1 - reach; k--) if (k >= 0 && markers.has(firstSyllable(words[k]))) return true;
    return false;
  }
  /* Một trong reach từ đứng ngay trước mở đầu hay kết thúc bằng tiếng trong markers: "chứ không | phải", "em nghĩ | nên". */
  function closeBy(words, pos, reach, markers) {
    for (let k = pos - 1; k > pos - 1 - reach && k >= 0; k--) {
      const parts = words[k].split(' ');
      if (markers.has(parts[0]) || markers.has(parts[parts.length - 1])) return true;
    }
    return false;
  }
  function negated(words, pos, reach) { return closeBy(words, pos, reach, NEGATIONS); }
  /* "đồng ý | đâu nhé", "có chốt | đâu"; còn "đâu vào đấy" thì không phải phủ định. */
  function denied(words, pos) {
    return words[pos] === 'đâu' && !(pos + 1 < words.length && firstSyllable(words[pos + 1]) === 'vào');
  }
  /* "chưa có ai <làm>", "không ai <làm>": chưa có người nhận việc. */
  function nobody(words, pos) {
    if (pos < 2 || words[pos - 1] !== 'ai') return false;
    let k = pos - 2;
    if (words[k] === 'có' && k > 0) k -= 1;
    return NEGATIONS.has(firstSyllable(words[k]));
  }
  function isQuestion(sentence) {
    const text = sentence.text;
    let end = text.length;
    while (end > 0 && CLOSERS.has(text.charAt(end - 1))) end--;
    if (end > 0 && text.charAt(end - 1) === '?') return true;
    const words = sentence.words;
    let n = words.length;
    if (n === 0) return false;
    if (matchAt(words, 0, QUESTION_STARTS) > 0) return true;
    while (n > 1 && ADDRESSED.has(words[n - 1])) n -= 1;   // "... chưa ạ", "... được không anh"
    for (let i = Math.max(0, n - 3); i < n; i++) {
      const size = matchAt(words, i, QUESTION_ENDS);
      if (size > 0 && i + size === n) return true;
    }
    return false;
  }
  /* Hỏi mà là nhờ: "trâm soạn giùm chị ... được hông em"; hay câu hỏi nằm trong việc: "bình hỏi xem họ có nhận bốn mươi mâm không". */
  function asksForWork(text) {
    const low = bareWords(text).filter((w) => w);
    let n = low.length;
    while (n > 1 && ADDRESSED.has(low[n - 1])) n -= 1;
    for (let i = Math.max(0, n - 3); i < n; i++) {
      const size = matchAt(low, i, FAVOR_QUESTIONS);
      if (size > 0 && i + size === n) return true;
    }
    return findPhrase(low, EMBEDDED_QUESTIONS) > 0;
  }
  /* ours: trước đó đã có "mình", "lớp ta": "thôi mình | lắp luôn hai cái đi". */
  /* "nếu cả nhà đồng ý hết thì mai mới đặt cọc": còn tùy, chưa chốt; "nếu không ai ý kiến thì chốt" thì đã sang vế chốt. */
  function onlyIf(words, pos) {
    for (let k = pos - 1; k > Math.max(-1, pos - 6); k--) {
      const word = firstSyllable(words[k]);
      if (word === 'thì') return false;
      if (CONDITIONS.has(word) || word === 'miễn') return true;
    }
    return false;
  }
  /* "bữa trước cũng thống nhất sáu giờ rồi mà có ai tới đúng giờ đâu": nhắc chuyện cũ để than, không phải điều chốt trong buổi này. */
  function toldDecision(low) {
    for (let i = 0; i < low.length; i++) {
      const after = i + matchAt(low, i, DECISION_PAST);
      if (after === i) continue;
      for (let at = after; at < Math.min(after + 4, low.length); at++) {
        if (matchAt(low, at, DECISION_PLAIN) > 0) return low.includes('mà', at) || low.includes('đâu', at);
      }
    }
    return false;
  }
  /* Ở i là lời tán thành chung, "ai cũng ưng hết rồi", "anh em nhứt trí rồi đó nghen": số từ; không phải thì 0. */
  function allAgreed(low, i) {
    const n = low.length;
    let size = matchAt(low, i, AGREERS);
    if (size === 0 || (i > 0 && IF_AGREED.has(low[i - 1]))) return 0;
    for (let k = Math.max(0, i - 10); k < i; k++) if (matchAt(low, k, DECISION_PAST) > 0) return 0;
    let j = i + size;
    while (low[j] === 'đều' || low[j] === 'cũng' || low[j] === 'đã') j += 1;
    size = matchAt(low, j, AGREE_VERBS);
    j += size;
    if (size > 0 && SAID_SO.has(low[j]) && HERE.has(low[j + 1]) && low.slice(j + 2).every((word) => AGREED_TAIL.has(word))) return n - i;   // "ai cũng chịu cách đó hén"
    if (size > 0 && !(low[j] === 'rồi' || low[j] === 'hết' || low[j] === 'cả')) {
      for (let k = j + 1; k < Math.min(j + 4, n - 1); k++) {   // "ai cũng ưng | ngày nớ | hết rồi"
        if ((low[k] === 'hết' || low[k] === 'cả') && low[k + 1] === 'rồi') { j = k; break; }
      }
    }
    if (size === 0 || !(low[j] === 'rồi' || low[j] === 'hết' || low[j] === 'cả')) return 0;
    if (low[j + 1] === 'nổi' || low[j + 1] === 'mà') return 0;   // "nóng quá ai cũng chịu hết nổi", "ai cũng ưng rồi mà có người đổi ý"
    while (j < n && AGREED_TAIL.has(low[j])) j += 1;
    return j - i;
  }
  /* "từ nay", "từ giờ" mở đầu một quy định; "từ nay đến tết", "từ giờ tới tối" chỉ là khoảng thời gian. */
  function fromNow(low) {
    for (let i = 0; i < low.length - 2; i++) {
      if (low[i] !== 'từ') continue;
      if ((low[i + 1] === 'nay' || low[i + 1] === 'giờ' || low[i + 1] === 'rày') && !(low[i + 2] === 'đến' || low[i + 2] === 'tới' || low[i + 2] === 'cho')) return true;
      if (ROUNDS.has(low[i + 1]) && (low[i + 2] === 'này' || low[i + 2] === 'ni' || low[i + 2] === 'tới' || low[i + 2] === 'sau')
          && low.slice(i + 3, i + 6).some((word) => RULE_START.has(word))) return true;   // "từ chuyến ni cấm tiệt rượu trên tàu"
    }
    return false;
  }
  /* "từ mùng một tháng sau ai tạm ứng cũng phải làm trên phần mềm": quy định chung, không phải việc của riêng ai. */
  function isRule(text) {
    const low = bareWords(text);
    if (findPhrase(low, FOR_ALL) < 0) return false;
    if (settles(text)) return true;
    for (let i = 0; i < low.length - 1; i++) if (low[i] === 'từ' && (dueAt(low, i) > 1 || dueAt(low, i + 1) > 0)) return true;
    return false;
  }
  function settleVerb(low, i, ours) {
    if (ours && matchAt(low, i, ASSIGN_VERBS) > 0 && matchAt(low, i, ASSIGN_SELF_TALK) === 0 && !SETTLE_NOT_WORK.has(low[i])) return true;
    return SETTLE_VERBS.has(low[i]) || (low[i] === 'đi' && (TRAVEL_BY.has(low[i + 1]) || (ours && SETTLE_VERBS.has(low[i + 1]))));
  }
  /* Chốt mà không nói "chốt": "thôi chủ nhật này không tăng ca nữa", "vậy lấy phương án hai luôn nha", "là thông qua từ tháng mười". */
  function settles(text) {
    const low = bareWords(text).filter((w) => w);
    const n = low.length;
    if (n < 5 || findPhrase(low, SETTLE_LATER) >= 0) return false;
    if (findPhrase(low, SETTLE_MARKS) >= 0 || fromNow(low)) return true;
    for (let i = 4; i < n; i++) if (allAgreed(low, i) > 0) return true;
    let at = matchAt(low, 0, SETTLE_OPEN);
    if (at === 0) return false;
    const enough = low.slice(0, at).includes('thôi');
    const closing = low[at - 1] === 'là' && low[n - 1] !== 'rồi' && findPhrase(low, DECISION_PAST) < 0;   // "thế là mình giữ tiếng thật"
    let size = at + 1 < n && low[at] === 'từ' ? 1 + dueAt(low, at + 1) : 1;
    let since = size > 1;   // "vậy từ mùng một mình cho nhận phòng sớm": quy định mới
    if (!since) {
      size = dueAt(low, at);
      since = size > 0 && low[at] === 'từ';
    }
    const dated = size > 0;
    at += size;
    if (low[at] === 'thì') at += 1;
    for (let i = at; i < n; i++) {
      if (low[i] === 'khỏi') return true;   // "khỏi mướn", "không ký tiếp với bên ấy nữa"
      if ((low[i] === 'không' || low[i] === 'hông' || low[i] === 'thôi') && low.includes('nữa', i)) return true;
    }
    size = matchAt(low, at, SETTLE_SUBJECTS);
    if (size === 0 && (low[at + 1] === 'mình' || low[at + 1] === 'ta') && !ASKERS.has(low[at])) size = 2;   // "làng ta", "quán mình"
    if (size === 0) {   // "thôi | buổi trưa | mình tắt app luôn", "thôi vầy | lứa này | mình bán liền"
      for (let i = at + 1; i < Math.min(at + 4, n - 1); i++) {
        const ours = matchAt(low, i, SETTLE_SUBJECTS);
        if (TOPIC_STOPS.has(low[i - 1])) break;
        if (ours > 0 && (enough || HERE.has(low[i - 1])) && settleVerb(low, i + ours, enough)) { at = i; size = ours; break; }
      }
    }
    at += size;
    const last = low[n - 1];
    if (size === 0 && at < n && !settleVerb(low, at, false) && !ASKERS.has(low[at]) && !THIRD_PERSON.has(low[at]) && ASSIGN_SOFT.has(last)) {
      for (let i = at + 1; i < Math.min(at + 5, n); i++) {   // "thôi | trang nhất | dành cho vụ cháy nhé"
        if (low[i] === 'rồi') break;
        if (settleVerb(low, i, false)) return true;
      }
    }
    if (since && size > 0 && at + 1 < n) return true;   // "rứa từ tuần sau đội mình tập sáu giờ tối"
    if (at >= n || !settleVerb(low, at, size > 0 && (enough || (closing && dated)))) return false;
    if (enough || since || (closing && size > 0) || ASSIGN_SOFT.has(last) || SETTLED_ENDS.has(last)) return true;
    for (let i = at; i < n - 1; i++) if (low[i] === 'luôn' && (ASSIGN_SOFT.has(low[i + 1]) || low[i + 1] === 'đi')) return true;
    return false;
  }
  function isDecision(sentence) {
    if (sentence.question || sentence.greeting) return false;
    const words = sentence.words;
    const n = words.length;
    if (sentence.ntok < 5) {   // câu cụt "đồng ý anh"; còn "Thống nhất giảm giá 10%." thì đủ ý
      const size = matchAt(words, 0, DECISION);
      if (!(sentence.hasNumber && size > 0 && size < n) || ASSIGN_HONORIFICS.has(firstSyllable(words[size]))) return false;
    }
    for (let i = 0; i < n; i++) {
      const size = matchAt(words, i, DECISION);
      if (size === 0 || negated(words, i, 2) || denied(words, i + size) || onlyIf(words, i)) continue;
      // "cần giám đốc phê duyệt", "sẽ quyết định sau": việc còn treo, chưa phải quyết định
      if (preceded(words, i, 1, PENDING_NEAR) || preceded(words, i, 3, PENDING_FAR)) continue;
      // "em đồng ý với chị Lan": tán thành một người, không chốt việc gì
      if (i + size < n && AGREEMENT_FOLLOWERS.has(firstSyllable(words[i + size]))) continue;
      return true;
    }
    return false;
  }
  /* Sau "phải" có việc để làm không: 2 có ("phải gửi lại"), 1 không rõ ("phải chịu"), 0 chỉ là con số ("phải tám chục đứa"). */
  function mustDo(words, i) {
    const n = words.length;
    if (i < n && (COUNTS.has(firstSyllable(words[i])) || /^[0-9]/.test(words[i]))) return 0;
    if (i < n && WAIT_WORDS.has(firstSyllable(words[i]))) return 1;
    for (let k = i; k < Math.min(i + 4, n); k++) {
      if (matchAt(words, k, ASSIGN_VERBS_SEG) > 0 || (matchAt(words, k, ACTION_WEAK) > 0 && !MODAL_WORDS.has(words[k]))) return 2;
    }
    return 1;
  }
  /* [số từ gợi ý mạnh, số từ gợi ý yếu khác nhau] không bị phủ định. */
  function actionStrength(words) {
    let strong = 0;
    const weak = new Set();
    const n = words.length;
    let i = 0;
    while (i < n) {
      let size = matchAt(words, i, ACTION_STRONG);
      let kind = 2;
      if (size === 0) { size = matchAt(words, i, ACTION_WEAK); kind = 1; }
      if (size === 0) { i += 1; continue; }
      if (kind === 2 && (words[i] === 'phải' || words[i] === 'cần phải')) kind = mustDo(words, i + size);   // "phải gửi báo giá" là việc; "phải chịu", "phải tám chục đứa" thì không
      if (words[i] === 'nên' && (SPEAKERS.has(words[i + 1]) || THIRD_PERSON.has(words[i + 1]) || HONORIFICS.has(words[i + 1]))) kind = 0;   // "... nên tôi không nghe thấy": cho nên
      if (words[i] === 'nên' && closeBy(words, i, 2, THINK_WORDS)) kind = 0;   // "em nghĩ nên bỏ phần báo cáo": góp ý
      if (kind > 0 && !negated(words, i, 1) && !preceded(words, i, 1, DONE_MARKERS) && !nobody(words, i)) {
        if (kind === 2) strong += 1;
        else weak.add(words.slice(i, i + size).join(' '));
      }
      i += size;
    }
    return [strong, weak.size];
  }
  /* Có con số kèm đơn vị ("12 tỷ", "15%", "20 triệu"): câu mang số liệu. */
  function hasMetric(text) {
    const n = text.length;
    let i = 0;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c < 48 || c > 57) { i += 1; continue; }
      let j = i;
      while (j < n) {
        const d = text.charCodeAt(j);
        if ((d >= 48 && d <= 57) || d === 46 || d === 44) j += 1; else break;
      }
      let k = j;
      if (k < n && text.charAt(k) === ' ') k += 1;
      if (k < n && text.charAt(k) === '%') return true;
      ALPHA_RUN_RE.lastIndex = k;
      const run = ALPHA_RUN_RE.exec(text);
      if (run && METRIC_UNITS.has(run[0].toLowerCase())) return true;
      i = j;
    }
    return false;
  }
  /* Gắn nhãn câu hỏi/chào hỏi/quyết định/việc cần làm. Trả về tập các từ là tên người (không lấy làm từ khóa). */
  function classify(sentences, participants) {
    const names = new Set();
    for (const name of participants) {
      for (const word of wsWords(name)) {
        const bare = stripPunct(word).toLowerCase();
        if (bare) names.add(bare);
      }
    }
    const last = (name) => { const parts = bareParts(name); return parts[parts.length - 1]; };
    const known = new Set(participants.map(last).filter((part) => part));   // người đã chắc là có trong cuộc họp
    const loose = [];
    let assigned = 0;
    for (const s of sentences) {
      s.question = isQuestion(s);
      s.greeting = s.ntok <= 10 && findPhrase(s.words, GREETING) >= 0;
      s.hasNumber = /[0-9]/.test(s.text);
      s.decision = isDecision(s) && !toldDecision(bareWords(s.text));
      s.action = false;
      s.owner = '';
      s.due = '';
      s.parts = [];
      if (s.greeting || s.ntok < 4 || (s.question && !asksForWork(s.text))) continue;
      let [who, whoKind, at, whoSure, , called] = spokenAssignment(s.text, participants);
      if (s.question) {
        if (!whoSure) continue;
        s.question = false;   // "trâm soạn giùm chị mấy câu trả lời được không em": nhờ, không phải hỏi
      }
      let pieces = [];
      if (!who) {   // lời giao việc nằm sau một câu khác nói liền
        pieces = splitAssignments(s.text, participants);
        if (pieces.length) {
          who = pieces[0][1];
          whoKind = spokenAssignment(pieces[0][0], participants)[1];
          whoSure = true;
        }
      }
      if (whoSure && !pieces.length && s.decision) {
        const plain = findPhrase(bareWords(s.text), DECISION_PLAIN);
        // "chị hiền gọi khách chốt số phòng", "vậy đặt phòng họp trước thứ sáu nhé hà": việc được giao, không phải quyết định
        if (plain >= at || (plain < 0 && called[1] > 0)) s.decision = false;
      }
      if (whoSure) { assigned += 1; known.add(last(who)); }
      const strength = actionStrength(s.words);
      if (strength[0] === 0 && strength[1] === 0 && !whoSure) {
        if (who) loose.push([s, who, whoKind]);
        continue;
      }
      let located = locateOwner(s.text, participants);
      if (pieces.length && !located[2]) located = [who, whoKind, true];
      const firm = strength[0] > 0 || strength[1] >= 2 || located[2];
      if (!firm && who) loose.push([s, who, whoKind]);
      if (!located[2] && !who) {
        const low = bareWords(s.text);
        const due = findDue(s.text);
        if (isOver(low) || onAndOn(low, low.length - 1) || (pastAt(low, due) >= 0 && !isMarked(due))) continue;   // "hồi tôi còn ở công ty cũ có lần ... phải trả về hết"
      }
      if (firm) {
        if (!located[0] && who) located = [who, whoKind, true];
        s.action = true;
        s.owner = located[0];
        s.due = pieces.length ? pieces[0][2] : findDue(s.text);
        s.parts = pieces.length ? pieces : located[0] ? splitAssignments(s.text, participants) : [];
        if (located[1] === 'name') {
          for (const word of wsWords(located[0])) {
            const bare = stripPunct(word).toLowerCase();
            if (bare && !HONORIFICS.has(bare)) names.add(bare);
          }
        }
      }
    }
    // "tuấn kiểm tra lại máy in" có thể là giao việc mà cũng có thể là lời kể: chỉ nhận khi người đó đã được giao việc chắc chắn,
    // hoặc cả bản ghi rõ là một cuộc họp đang chia việc
    let offers = 0;
    if (assigned === 1) {
      for (const s of sentences) if (!s.action && !s.question && !s.greeting && s.ntok >= 4 && selfAssignment(s.text)[0] >= 0) offers += 1;
    }
    const meeting = isMeeting(assigned, offers, sentences.length);
    for (const [s, who, whoKind] of loose) {
      if (!meeting && !known.has(last(who))) continue;
      s.action = true;
      s.owner = who;
      s.due = findDue(s.text);
      s.parts = splitAssignments(s.text, participants);
      if (whoKind === 'name') for (const bare of bareParts(who)) if (!HONORIFICS.has(bare)) names.add(bare);
    }
    if (meeting) {   // trong bài nói, "để mình giới thiệu", "thôi không nói nữa" chẳng phải việc hay quyết định
      for (const s of sentences) {
        if (s.action && !s.owner && !s.parts.length && isRule(s.text)) { s.action = false; s.due = ''; s.decision = true; }
        if (s.action || s.question || s.greeting || s.ntok < 4) continue;
        if (!s.decision && (settles(s.text) || isRule(s.text))) s.decision = true;
        else if (selfAssignment(s.text)[0] >= 0) {
          s.action = true;
          s.due = findDue(s.text);
        }
      }
    }
    return names;
  }
  /* Cộng điểm cho câu mang quyết định, việc cần làm, số liệu, câu mở đầu/kết luận; trừ điểm câu hỏi và chào hỏi. */
  function applyBonuses(sentences) {
    const total = sentences.length;
    for (const s of sentences) {
      if (s.ntok < 4) { s.score = 0; continue; }
      let bonus = 0;
      if (s.decision) bonus += 0.5;
      if (s.action) bonus += 0.3;
      if (hasMetric(s.text)) bonus += 0.35;
      else if (s.hasNumber) bonus += 0.15;
      if (s.idx < 3 && total >= 4 && findPhrase(s.words, INTRO) >= 0) bonus += 0.4;
      if (findPhrase(s.words, CONCLUSION) >= 0) bonus += 0.4;
      if (findPhrase(s.words, IMPORTANCE) >= 0) bonus += 0.25;
      let score = s.score + bonus;
      if (s.question) score *= 0.5;
      if (s.greeting) score *= 0.15;
      s.score = score;
    }
  }

  // ------------------------------------------------------------------ ý chính
  /* Jaccard trên tập từ nội dung (hai câu đều không có từ nội dung coi như trùng nhau). */
  function similarity(a, b) {
    if (!a.cset.size && !b.cset.size) return 1.0;
    let shared = 0;
    for (const word of a.cset) if (b.cset.has(word)) shared += 1;
    return shared / (a.cset.size + b.cset.size - shared);
  }
  function byScore(a, b) {
    return (b.score - a.score) || (a.idx - b.idx);
  }
  function byIndex(a, b) {
    return a.idx - b.idx;
  }
  /* Chọn các câu điểm cao nhưng không lặp ý (MMR), trả về theo thứ tự xuất hiện. */
  function pickSummary(sentences, limit) {
    let ranked = sentences.filter((s) => s.ntok >= 4 && !s.greeting && !s.repeat);
    ranked.sort(byScore);
    ranked = ranked.slice(0, 200);
    if (!ranked.length) return [];
    const top = ranked[0].score;
    const chosen = [];
    let remaining = ranked;
    while (remaining.length && chosen.length < limit) {
      let best = null, bestValue = 0;
      const keep = [];
      for (const s of remaining) {
        let sim = 0;
        for (const c of chosen) {
          const value = similarity(s, c);
          if (value > sim) sim = value;
        }
        if (sim >= 0.6) continue; // gần trùng với ý đã chọn: loại hẳn
        keep.push(s);
        const relevance = top > 0 ? s.score / top : 0;
        const value = 0.7 * relevance - 0.3 * sim;
        if (best === null || value > bestValue) { best = s; bestValue = value; }
      }
      if (best === null) break;
      chosen.push(best);
      remaining = keep.filter((s) => s !== best);
    }
    chosen.sort(byIndex);
    return chosen;
  }
  function styleNumber(style, key) {
    const wanted = style ? style[key] : undefined;
    return typeof wanted === 'number' && wanted === wanted && wanted >= 1 && wanted <= 1000 ? wanted : null;
  }
  function summaryLimit(sentences, style) {
    const wanted = styleNumber(style, 'summary_items');
    if (wanted !== null) return Math.max(3, Math.min(MAX_SUMMARY, roundHalfUp(wanted)));
    let count = 0;
    for (const s of sentences) if (s.ntok >= 4 && !s.greeting && !s.repeat) count += 1;
    return Math.max(3, Math.min(MAX_SUMMARY, roundHalfUp(1.25 * Math.sqrt(count))));
  }

  // ------------------------------------------------------------ việc cần làm
  function bareParts(text) {
    return wsWords(text).map((w) => stripPunct(w).toLowerCase()).filter((p) => p);
  }
  /* Bỏ lời nhờ ở cuối: "gửi lại file | giúp anh nhé", "đặt thêm sữa | giùm chị". */
  function cutFavor(low, start, from, least) {
    let end = from;
    while (end - start > least) {
      const last = low[end - 1];
      if (ASSIGN_FAVOR.has(last) || ASSIGN_ENDINGS.has(last) || TRAIL_WORDS.has(last) || last === 'với') end -= 1;   // "trang trí hộ cháu cái phòng cưới | với"
      else if (ASKERS.has(last) && (ASSIGN_FAVOR.has(low[end - 2]) || ASSIGN_SOFT.has(low[end - 2]))) end -= 2;   // "giùm chị", "nha chị"
      else {
        const size = [3, 2, 1].find((k) => end - k - 1 > start && ASSIGN_FAVOR.has(low[end - k - 1]) && matchAt(low, end - k, FAVOR_PEOPLE) === k);
        if (size === undefined) break;
        end -= size + 1;   // "giúp nhà trường"
      }
    }
    return end;
  }
  /* Việc nói trước, người nhận nói sau: "danh sách học sinh thì cô yến lập" -> "Danh sách học sinh: lập";
     "việc sơn tủ để bác thắng lo" -> "Sơn tủ". Trả '' nếu không ghép được. */
  function joinTopic(topic, body, due) {
    const low = body.map((w) => stripPunct(w).toLowerCase());
    let head = topic.map((w) => stripPunct(w).toLowerCase());
    const parts = bareParts(due);
    const from = head.length - parts.length;
    if (parts.length && from >= 2 && parts.every((part, k) => head[from + k] === part)) {   // "báo cáo thuế hạn là ngày ba mươi | hằng làm nhé"
      let keep = from;
      while (keep > 1 && (DUE_PREPOSITIONS.has(head[keep - 1]) || DUE_TAIL.has(head[keep - 1]))) keep -= 1;
      topic = topic.slice(0, keep);
      head = head.slice(0, keep);
    }
    if (!head.length || TOPIC_BLANK.has(head.join(' ')) || due.toLowerCase().includes(head.join(' ')) || AS_FOLLOWS.has(head.slice(-2).join(' '))) {
      return body.length >= 2 ? body.join(' ') : '';
    }
    const kept = TASK_LEADS.has(head[0]) && head.length > 2 ? topic.slice(1) : topic;
    let size = low.length ? matchAt(low, 0, ASSIGN_HANDOVER) : 0;
    if (size > 0 && low.length === size + 1 && low[size] === 'cho') size += 1;   // "khăn bàn để em | lo cho"
    if (size === low.length || (low.length === 1 && ['làm', 'xử', 'nhận'].includes(low[0])) || low.join(' ') === 'xử lý') return kept.join(' ');
    return kept.join(' ') + ': ' + body.join(' ');
  }
  /* Bỏ hạn chót ở cuối đầu việc low[start..end) (hạn đã có cột riêng), kèm lời dẫn: "... quà tặng nhé hạn là", "... chậm nhất vào". */
  function cutDue(low, start, end, due) {
    const size = due.length;
    if (size === 0 || end - size <= start || !due.every((part, k) => low[end - size + k] === part) || DUE_IS_OBJECT.has(low[end - size - 1])) return end;
    end -= size;
    while (end - 1 > start + 1) {
      const last = low[end - 1];
      if (end - 2 > start + 1 && low[end - 2] === 'hạn' && (last === 'chót' || last === 'cuối')) end -= 2;
      else if ((DUE_PREPOSITIONS.has(last) || DUE_TAIL.has(last)) && !COMPOUNDS.has(low[end - 2] + ' ' + last)
        && !((last === 'trước' || last === 'sau') && BACK_HEADS.has(low[end - 2]))   // "phía sau", "cửa trước"
        && !((last === 'trễ' || last === 'muộn' || last === 'chậm') && low[end] !== 'nhất')) end -= 1;
      else break;
    }
    return end;
  }
  /* Rút câu giao việc thành đầu việc: bỏ "<ai> sẽ/cần/phải" ở đầu, cụm "giao cho <ai>" và hạn chót ở cuối
     (người phụ trách và hạn đã có cột riêng). */
  function makeTask(sentence, owner, due) {
    const cleaned = cleanSentence(sentence);
    const words = wsWords(cleaned);
    const n = words.length;
    const low = words.map((w) => stripPunct(w).toLowerCase());
    let start = 0;
    const ownerParts = owner ? bareParts(owner) : [];
    if (owner) {
      const parts = ownerParts;
      const size = parts.length;
      if (size > 0) {
        for (let i = 0; i <= Math.min(n - size, 5); i++) {
          let ok = true;
          for (let k = 0; k < size; k++) if (low[i + k] !== parts[k]) { ok = false; break; }
          if (ok) {
            let j = i + size;
            if (j + 1 < n && GAP_WORDS.has(low[j])) j += 1;
            if (j < n) {
              const modal = matchAt(low, j, MODALS);
              if (modal > 0) start = j + modal;
            }
            break;
          }
        }
      }
    }
    let topic = [], gap = [0, 0], spoken = false;
    if (owner && start === 0) {
      const [who, , at, , span, aside] = spokenAssignment(cleaned, [owner], true);   // "bình ơi em phụ trách ...", "còn anh tuấn thì gọi ..."
      if (who && bareParts(who).join(' ') === ownerParts.join(' ')) {
        start = at;
        spoken = true;
        topic = words.slice(span[0], span[1]);
        gap = aside;
      }
    } else if (!owner) {
      const [at, span] = selfAssignment(cleaned);   // "hồ sơ nghiệm thu thì tui ráng làm cho xong"
      if (at >= 0) {
        start = at;
        spoken = true;
        topic = words.slice(span[0], span[1]);
      }
    }
    if (start === 0 && n > 0) {
      const j = matchAt(low, 0, SUBJECTS);
      if (j < n) {
        const modal = matchAt(low, j, MODALS);
        if (modal > 0) start = j + modal;
      }
    }
    let stop = gap[1] > 0 ? n : requestEnd(low, true);
    // "tin xăng dầu là phần của ban kinh tế nhé | có giá mới thì đẩy lên": lời giao việc đã hết trước chỗ này
    stop = stop <= start ? (topic.length ? start : n) : Math.min(n, Math.max(start + 2, stop));
    let end = cutFavor(low, start, stop, 2);
    const dated = bareParts(due);
    if (dated.length && spoken && end - start === dated.length && dated.every((part, k) => low[start + k] === part)) {
      end = start;   // "phần in ấn giao cho bình trước thứ sáu": sau tên chỉ có hạn
    } else {
      end = cutDue(low, start, end, dated);
    }
    if (spoken) {
      for (let size = gap[1] === 0 ? ownerParts.length : 0; size > 0; size--) {   // gọi lại tên ở cuối: "anh lành tập huấn giùm tui nghen | anh lành"
        const before = end - size - 1;
        if (before > start && ownerParts.slice(ownerParts.length - size).every((part, k) => low[end - size + k] === part)
            && (ASSIGN_SOFT.has(low[before]) || ASSIGN_FAVOR.has(low[before]) || TRAIL_WORDS.has(low[before]))) { end -= size; break; }
      }
      const least = topic.length ? 1 : 2;   // "ghế với đèn dây thì đội hậu cần lo | nha"
      end = cutFavor(low, start, end, least);
      let body = words.slice(start, end);
      if (gap[1] > 0) {   // "in lại nhãn cho tôi nhé | nhung |": bỏ chỗ gọi tên
        const first = cutDue(low, start, cutFavor(low, start, Math.min(gap[0], end), least), dated);
        body = words.slice(start, first).concat(gap[1] < end ? words.slice(gap[1], end) : []);
      }
      const joined = joinTopic(topic, body, due);
      if (joined) return truncate(capitalizeFirst(stripTerminal(joined)), ITEM_CHARS);
    }
    if (ownerParts.length && start === 0) {
      const span = delegationSpan(low, end, ownerParts);
      const cue = span[0], after = span[1];
      if (cue >= 0) {
        if (end - after >= 2 && !CONJUNCTIONS.has(low[after]) && !CLAUSE_END.has(lastChar(words[after - 1]))) {
          start = after;   // việc đứng sau tên: "giao cho Bình liên hệ nhà cung cấp"
        } else if (after === end) {
          // việc đứng trước: "việc liên hệ nhà cung cấp (thì sẽ được) giao cho Bình"
          let cut = cue;
          while (cut > 0 && DELEGATION_FILLERS.has(low[cut - 1])) cut -= 1;
          const lead = TASK_LEADS.has(low[0]) ? 1 : 0;
          if (cut - lead >= 3) { start = lead; end = cut; }
        }
      }
    }
    if (end - start < 2) { start = 0; end = n; }
    return truncate(capitalizeFirst(stripTerminal(words.slice(start, end).join(' '))), ITEM_CHARS);
  }
  /* "Vậy chúng ta thống nhất chốt ngân sách..." -> "Chốt ngân sách..." (nhánh Quyết định của sơ đồ). */
  function stripDecisionPrefix(cleaned) {
    const words = wsWords(cleaned);
    const n = words.length;
    if (n === 0) return cleaned;
    const low = words.map((w) => stripPunct(w).toLowerCase());
    let i = 0;
    for (let round = 0; round < 4; round++) {
      if (i >= n) break;
      const size = matchAt(low, i, DECISION_LEAD);
      if (size === 0) break;
      i += size;
    }
    if (i < n) i += matchAt(low, i, DECISION_SUBJECTS);
    if (i >= n) return cleaned;
    const verb = matchAt(low, i, DECISION_VERBS);
    if (verb === 0) return cleaned;
    i += verb;
    while (i < n && DECISION_LINKS.has(low[i])) i += 1;
    if (n - i < 3) return cleaned;
    return capitalizeFirst(words.slice(i).join(' '));
  }
  const VERB_NEEDS_SUBJECT = new Set(['is', 'are', 'was', 'were', 'has', 'have', 'had', 'will', 'can', 'could', 'would', 'should', 'là']);

  /* Bỏ cụm từ khóa ở đầu nhãn khi tên nhánh đã nói thay: "Khách hàng đã phản hồi tốt" dưới nhánh "Khách hàng" -> "Đã phản hồi
     tốt". */
  function compressLeaf(cleaned, phraseParts) {
    const text = stripTerminal(cleaned);
    const size = phraseParts.length;
    const words = wsWords(text);
    if (size === 0 || words.length - size < 3) return capitalizeFirst(text);
    // chỉ bỏ khi sau cụm từ khóa là hư từ ("đã", "thì"): nếu là danh từ thì cụm chưa hết ("dữ liệu bệnh nhân")
    const follow = bareWord(words[size]);
    if (!STOPWORDS.has(follow) || VERB_NEEDS_SUBJECT.has(follow)) return capitalizeFirst(text);
    for (let k = 0; k < size; k++) if (words[k].toLowerCase() !== phraseParts[k]) return capitalizeFirst(text);
    return capitalizeFirst(stripTerminal(cleanSentence(words.slice(size).join(' '))) || text);
  }
  /* "Hôm nay chúng ta họp về kế hoạch ra mắt sản phẩm mới" -> "Kế hoạch ra mắt sản phẩm mới". */
  function topicFromIntro(sentences) {
    let seen = 0;
    for (const s of sentences) {
      if (s.greeting || s.ntok < 4) continue;
      seen += 1;
      if (seen > 4) break;
      const words = wsWords(stripTerminal(cleanSentence(s.text)));
      const n = words.length;
      const low = words.map((w) => stripPunct(w).toLowerCase());
      for (let i = 0; i < n; i++) {
        const size = matchAt(low, i, TOPIC_INTRO);
        if (size === 0) continue;
        let j = i + size;
        while (j < n && TITLE_SKIP.has(low[j])) j += 1;
        let end = j;
        while (end < n && end - j < 12) {
          end += 1;
          if (TITLE_END.has(lastChar(words[end - 1]))) break;
        }
        if (end - j < 2 || STOPWORDS.has(low[j])) continue;
        // "talk about how they operate": bài dài thì lấy cụm từ nổi bật nhất còn rõ hơn
        if (sentences.length >= TALK_SENTENCES && findPhrase(low.slice(j, end), TITLE_VAGUE) >= 0) continue;
        return truncate(capitalizeFirst(stripTerminal(words.slice(j, end).join(' '))), TITLE_CHARS);
      }
    }
    return '';
  }
  /* Tiêu đề gợi ý khi người dùng không đặt: chủ đề nêu ở câu mở đầu; không có thì cụm từ nói suốt bài, hoặc vài ý nổi bật nhất ghép
     lại; ghi chú ngắn không nhắc lại gì thì hai từ khóa đầu; không có nữa thì câu đầu tiên. */
  function suggestTitle(keywords, sentences, names) {
    let title = topicFromIntro(sentences);
    if (title) return title;
    title = mainPhrase(sentences, names);
    if (title) return truncate(title, TITLE_CHARS);
    if (keywords.length) {
      title = capitalizeFirst(keywords[0]);
      if (keywords.length > 1) title += ', ' + keywords[1];
      return truncate(title, TITLE_CHARS);
    }
    for (const s of sentences) {
      if (s.ntok >= 2 && !s.greeting) return truncate(stripTerminal(cleanSentence(s.text)), TITLE_CHARS);
    }
    return '';
  }

  // ------------------------------------------------------------ sơ đồ tư duy
  const MAX_DEPTH = 4, MAX_CHILDREN = 12, MAX_TITLE = 140, USER_MAX_DEPTH = 12, USER_MAX_CHILDREN = 100;
  const TITLE_KEYS = ['title', 'name', 'label', 'text', 'topic', 'node'];
  const CHILD_KEYS = ['children', 'nodes', 'items', 'subtopics', 'branches', 'sub'];
  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }
  function titleOf(node) {
    if (typeof node === 'string') return normalizeWs(node);
    if (typeof node === 'number') return String(node);
    if (isPlainObject(node)) {
      for (const key of TITLE_KEYS) {
        const value = node[key];
        if ((typeof value === 'string' || typeof value === 'number') && normalizeWs(String(value))) return normalizeWs(String(value));
      }
      const keys = Object.keys(node);
      if (keys.length === 1 && TITLE_KEYS.indexOf(keys[0]) < 0 && CHILD_KEYS.indexOf(keys[0]) < 0) return normalizeWs(keys[0]);
    }
    return '';
  }
  function childrenFromObject(value) {
    return Object.keys(value).map((k) => ({ title: k, children: Array.isArray(value[k]) ? value[k] : [value[k]] }));
  }
  function childrenOf(node) {
    if (!isPlainObject(node)) return [];
    for (const key of CHILD_KEYS) {
      const value = node[key];
      if (Array.isArray(value)) return value;
      if (isPlainObject(value)) return childrenFromObject(value);
    }
    const keys = Object.keys(node);
    if (keys.length === 1 && TITLE_KEYS.indexOf(keys[0]) < 0) {
      const value = node[keys[0]];
      if (Array.isArray(value)) return value;
      if (isPlainObject(value)) return childrenFromObject(value);
    }
    return [];
  }
  /* Chuyển cấu trúc bất kỳ thành {title, children: [...]}, bỏ nút trùng tên cùng cấp, giới hạn độ sâu và số nhánh. */
  function normalizeMindmap(raw, rootTitle, options, depth) {
    const opts = options || {};
    const maxDepth = opts.maxDepth || MAX_DEPTH, maxChildren = opts.maxChildren || MAX_CHILDREN;
    const level = depth || 0;
    const fallback = rootTitle === undefined ? 'Cuộc họp' : rootTitle;
    if (raw === null || raw === undefined) return null;
    if (Array.isArray(raw)) raw = { title: fallback, children: raw };
    let title = titleOf(raw) || (level === 0 ? fallback : '');
    if (!title) return null;
    title = cpSlice(title, MAX_TITLE);
    const children = [];
    const seen = new Set();
    if (level < maxDepth - 1) {
      for (const child of childrenOf(raw)) {
        const norm = normalizeMindmap(child, '', opts, level + 1);
        if (!norm) continue;
        const key = norm.title.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        children.push(norm);
        if (children.length >= maxChildren) break;
      }
    }
    return { title, children };
  }
  function toMarkdown(tree) {
    if (!tree) return '';
    const lines = ['# ' + (tree.title || '')];
    const walk = (node, level) => {
      for (const child of node.children || []) {
        lines.push('  '.repeat(level) + '- ' + (child.title || ''));
        walk(child, level + 1);
      }
    };
    walk(tree, 0);
    return lines.join('\n');
  }
  function countNodes(tree) {
    if (!tree) return 0;
    let total = 1;
    for (const child of tree.children || []) total += countNodes(child);
    return total;
  }

  // ------------------------------------------------- nhãn gọn cho một ý con
  const TIDY_FILLERS = new Set(DATA.tidy_fillers);
  const TIDY_KEEP = new Set(DATA.tidy_keep_cai);
  const TIDY_DROP = plainIndex('tidy_drop');
  const TIDY_LEAD = plainIndex('tidy_lead');
  const TIDY_VERY = new Set(DATA.tidy_very);
  const CUT_CLAUSE = plainIndex('cut_before_clause');
  const CUT_PHRASE = plainIndex('cut_before_phrase');
  const THEME_LEAD = plainIndex('theme_lead');
  const THEME_BAD = new Set(DATA.theme_bad);
  const ANAPHORA = plainIndex('leaf_anaphora');
  const CHATTER = plainIndex('leaf_chatter');
  const LOOSE_NOUNS = new Set(DATA.topic_loose_items.concat(DATA.topic_main_items));
  const ITEM_SKIP = new Set(['vì', 'về', 'việc', 'cái', 'do', 'ở', 'là', 'những', 'các']);
  const NODE_CHARS = 64;          // nhãn của một ý con: vừa hai dòng trên màn hình điện thoại
  const NODE_WORDS = 5;           // ngắn nhất khi cắt ở chỗ ngắt tự nhiên
  const NODE_SPARE = 14;          // được dài hơn chừng này ký tự nếu nhờ vậy mà trọn ý
  const THEME_WORDS = 7;          // "X thì Y": X dài nhất

  /* Bỏ phần thừa của lời nói để nhãn trên sơ đồ gọn lại mà không đổi ý: từ đệm ("ờ", "ạ"), "cái" thừa, "rất là" -> "rất",
     câu hỏi đuôi ("đúng không ạ"), từ nói lặp, từ nối ở đầu câu ("nên là", "và"). */
  function tidySpoken(text) {
    const words = wsWords(text).filter((w) => stripPunct(w));
    const low = words.map(bareWord);
    const n = words.length;
    const out = [];
    const kept = [];    // các từ của out, viết thường, bỏ dấu câu
    let i = 0;
    while (i < n) {
      const word = low[i];
      const drop = matchAt(low, i, TIDY_DROP);
      if (drop > 0) { i += drop; continue; }
      if ((TIDY_FILLERS.has(word) && !(i + 1 < n && PAIRS.has(word + ' ' + low[i + 1])))
          || (word === 'cái' && i + 1 < n && !TIDY_KEEP.has(low[i + 1]))
          || (word === 'là' && i > 0 && TIDY_VERY.has(low[i - 1]) && i + 1 < n)) {
        i += 1;
        continue;
      }
      out.push(words[i]);
      kept.push(word);
      // nói lặp 1-4 từ liền nhau: "liên quan đến liên quan đến", "không đáng kể không đáng kể"
      for (let size = 4; size > 0; size--) {
        const end = kept.length;
        if (end < 2 * size) continue;
        let same = true;
        for (let k = 1; k <= size; k++) if (kept[end - k] !== kept[end - k - size]) { same = false; break; }
        if (same && !(size === 1 && !STUTTER.has(kept[end - 1])) && !spelledDigits(kept.slice(end - size, end))) {
          out.length = end - size;
          kept.length = end - size;
          break;
        }
      }
      i += 1;
    }
    let start = 0;
    for (let round = 0; round < 4; round++) {
      const size = start < kept.length ? matchAt(kept, start, TIDY_LEAD) : 0;
      if (size === 0 || kept.length - start - size < 4 || (size === 1 && COMPOUNDS.has(kept[start] + ' ' + kept[start + 1]))) break;
      start += size;
    }
    return out.slice(start).join(' ');
  }
  /* Nhãn dài thì dừng trước một từ nối ("và", "nhưng", "để"...) sao cho phần giữ lại vẫn trọn ý; không có chỗ nào như vậy mới
     cắt ngang và thêm "…". */
  function naturalCut(text, limit) {
    if (cpLen(text) <= limit + NODE_SPARE) return text;
    const words = wsWords(text);
    const low = words.map(bareWord);
    const scores = clauseScores(words);
    let length = 0, best = 0, bestValue = 0;
    for (let i = 0; i + 1 < words.length; i++) {
      length += cpLen(words[i]) + (i > 0 ? 1 : 0);
      if (length > limit + NODE_SPARE) break;
      const k = i + 1;
      if (k < NODE_WORDS || PAIRS.has(low[i] + ' ' + low[k]) || STOPWORDS.has(low[i])) continue;
      const last = lastChar(words[i]);
      let value;
      if (last === ',' || last === ';') value = 40;
      else if (matchAt(low, k, CUT_CLAUSE) > 0) value = 30;
      else if (matchAt(low, k, CUT_PHRASE) > 0) value = 10;
      else if (scores[k] >= 20) value = 20;
      else continue;
      value += k;
      if (value > bestValue) { best = k; bestValue = value; }
    }
    if (best === 0) return truncate(text, limit);
    return stripTerminal(words.slice(0, best).join(' '));
  }
  /* "Cái ưu điểm thứ hai của nước hoa chiết đó chính là vì giá nó khá là rẻ" -> "Ưu điểm thứ hai: giá nó khá rẻ";
     "còn một vấn đề nữa là tồn kho đang khá cao" -> "tồn kho đang khá cao" ("vấn đề", "cái" không nói lên gì). */
  function itemLabel(text) {
    const words = wsWords(text).filter((w) => stripPunct(w));
    const low = words.map(bareWord);
    const n = words.length;
    for (let i = 0; i < Math.min(n, 8); i++) {
      const size = itemAt(low, i);
      if (size === 0) continue;
      for (let j = i + size; j < Math.min(n - 2, i + size + 14); j++) {
        if (low[j] !== 'là' && !((low[j] === 'is' || low[j] === 'are') && j === i + size)) continue;
        let k = j + 1;
        while (k < n - 2 && ITEM_SKIP.has(low[k])) k += 1;
        if (n - k < 2) return '';
        const rest = words.slice(k).join(' ');
        const noun = LOOSE_NOUNS.has(low[i]) ? low[i] : low[i] + ' ' + low[Math.min(i + 1, n - 1)];
        if (LOOSE_NOUNS.has(noun)) return n - k >= 4 ? capitalizeFirst(rest) : '';
        return capitalizeFirst(plainJoin(words.slice(i, i + size))) + ': ' + rest;
      }
      return '';
    }
    return '';
  }
  /* Câu tiếng Việt hay có dạng "đề thì thuyết": "Về vàng miếng thì cũng tăng 61%" -> "Vàng miếng: cũng tăng 61%". Phần đề trùng
     tên nhánh hoặc bị nhắc lại ngay sau đó thì bỏ. */
  function themeLabel(text, parent) {
    const words = wsWords(text).filter((w) => stripPunct(w));
    const low = words.map(bareWord);
    const n = words.length;
    const start = n ? matchAt(low, 0, THEME_LEAD) : 0;
    if (start >= n) return '';
    for (let i = start; i < Math.min(n - 2, start + THEME_WORDS + 1); i++) {
      if (low[i] === 'thì') {
        if (i === start) return '';
        let real = false;
        for (let k = start; k < i; k++) if (!STOPWORDS.has(low[k]) && !GENERIC.has(low[k])) real = true;
        if (!real || (i - start === 1 && start === 0)) return '';
        const theme = low.slice(start, i).join(' ');
        const rest = words.slice(i + 1);
        if (theme === parent || low.slice(i + 1, i + 1 + i - start).join(' ') === theme) return rest.length >= 4 ? capitalizeFirst(rest.join(' ')) : '';
        return capitalizeFirst(stripTerminal(words.slice(start, i).join(' '))) + ': ' + rest.join(' ');
      }
      const last = lastChar(words[i]);
      if (THEME_BAD.has(low[i]) || last === ',' || last === ';' || last === ':') return '';
    }
    return '';
  }
  /* Nhãn của một quyết định, một việc cần làm: bỏ phần thừa của lời nói ("nhưng mà phải nhờ thợ..."). Dài quá thì cắt kèm "…" chứ
     không cắt êm như ý con, để người đọc biết là còn nữa. */
  function specialLabel(text, limit) {
    return truncate(capitalizeFirst(digitsForWords(tidySpoken(text))) || text, limit);
  }
  function makeLeaf(sentence, syllables) {
    const parts = syllables || [];
    const tidy = digitsForWords(tidySpoken(sentence.text)) || sentence.text;     // câu chỉ toàn từ đệm: để nguyên
    const label = itemLabel(tidy) || themeLabel(cleanSentence(tidy), parts.join(' '));
    if (label) return { title: naturalCut(stripTerminal(label), NODE_CHARS + 8), children: [] };
    return { title: naturalCut(compressLeaf(cleanSentence(tidy), parts), NODE_CHARS), children: [] };
  }

  // ----------------------------------------------------- chọn câu tiêu biểu
  /* Số từ nội dung của câu nằm ngoài tên bài và tên nhánh. */
  function freshWords(sentence, known) {
    let fresh = 0;
    for (const word of sentence.cset) if (!GENERIC.has(word) && !known.has(word)) fresh += 1;
    return fresh;
  }
  /* Vài câu tiêu biểu nhất của một ý, theo đúng thứ tự nói. Ưu tiên câu nhiều từ riêng của ý đó, câu mở ý, câu nêu mục. */
  function pickLeaves(part, used, stats, limit, known) {
    const local = new Map();
    for (const s of part) for (const word of s.content) bump(local, word, 1);
    const ranked = [];
    for (const s of part) {
      if (used.has(s.idx) || s.ntok < 4 || s.greeting || s.question || s.repeat) continue;
      const fresh = freshWords(s, known);
      const named = announcedName(s.text) !== '';
      if (fresh === 0 || (fresh === 1 && named)) continue;   // câu dẫn chỉ nhắc lại tên nhánh: "thứ hai là vấn đề thanh toán", "moving on to fertilizer"
      let own = 0.0;
      const seen = new Set();
      for (const word of s.content) {
        if (seen.has(word) || GENERIC.has(word)) continue;
        seen.add(word);
        if (local.get(word) >= 2) own += local.get(word) / Math.max(local.get(word), stats.count.get(word) || 0);
      }
      let value = s.score + own / Math.sqrt(s.ntok);
      const bare = bareWords(s.text);
      const listed = itemOf(bare)[0] !== '';
      if (listed) value += 1.5;        // "ưu điểm thứ hai là...": mục của liệt kê, đúng thứ cần giữ lại
      else if (cuesOf(bare).indexOf('cont') >= 0) value -= 0.1;
      else if (bare.length && matchAt(bare, 0, ANAPHORA) > 0) value -= 0.4;   // "nó rất là khó chịu": tách khỏi câu trước thì không ai hiểu "nó" là gì
      if (findPhrase(bare, CHATTER) >= 0) value -= 0.8;    // chào hỏi, xin đăng ký kênh
      value += Math.max(-60, Math.min(0, edgeScores(bare))) / 100;
      if (s.idx === part[0].idx) value += 0.2;
      // vừa nêu tên ý vừa nói luôn điều chính: "về ưu điểm thì nước hoa chiết có giá khá rẻ"
      if (s.idx < part[0].idx + 2 && fresh >= 3 && named) value += 0.6;
      if (bare.length < 7 && !listed) value -= 0.4;        // mẩu câu cụt: "một chai nước hoa phun"
      ranked.push({ value, s });
    }
    ranked.sort((a, b) => (b.value - a.value) || (a.s.idx - b.s.idx));
    const chosen = [];
    for (const { s } of ranked) {
      if (chosen.length >= limit) break;
      if (!chosen.some((c) => similarity(s, c) >= 0.5)) chosen.push(s);
    }
    return chosen.sort(byIndex);
  }

  // ------------------------------- quyết định, việc cần làm trong bài nói dài
  // từ TALK_SENTENCES câu trở lên thì sơ đồ chỉ nhận quyết định, việc cần làm có dấu hiệu chắc chắn
  const NEVER_OWNER = new Set(DATA.owner_never);
  const NOUN_BEFORE = new Set(DATA.decision_noun_before);
  const MODAL_WORDS = new Set(['phải', 'cần', 'sẽ', 'nên', 'cần phải', 'sẽ phải', 'hoàn thành', 'must', 'will', 'should', 'have to', 'need to']);
  const ASKING = new Set(['hãy', 'nhớ', 'đừng', 'please', 'remember']);
  const CONDITION = new Set(['nếu', 'khi', 'if', 'when']);
  const AFTER_LOOSE = new Set(['rồi', 'không', 'chưa', 'nhé', 'nha', 'nhá', 'ạ', 'thì', 'đúng', 'của', 'đâu', 'gì', 'of']);
  const NOT_YET = new Set(['sẽ', 'phải', 'tự', 'will']);

  /* Quyết định được kể lại hay của bên khác: "quý trước mình đã chốt...", "bên đó họ quyết định...". Còn "tuần trước khách phàn nàn nên
     mình quyết định..." là quyết định của buổi này. */
  function pastDecision(sentence) {
    const low = bareWords(sentence.text);
    const at = findPhrase(low, DECISION_PLAIN);
    let past = -1;
    for (let i = 0; i < at; i++) {
      let size = matchAt(low, i, DECISION_PAST);
      if (size === 0) {
        size = matchAt(low, i, DECISION_OTHERS);
        if (size > 0 && at - i - size > 1) size = 0;   // "khách họ muốn giảm giá ... mình chốt": người quyết không phải "họ"
      }
      if (size > 0) past = i + size;
    }
    if (past < 0) return false;
    for (let i = past; i < at; i++) if (DECISION_NOW.has(low[i])) return false;
    return true;
  }

  /* Bài giảng, bài nói chuyện đầy câu có "phải", "cần", "hoàn thành" mà chẳng giao việc cho ai. Lên sơ đồ khi có hạn, có người
     nhận, hoặc có ít nhất hai dấu hiệu giao việc. */
  function firmAction(sentence, item) {
    if (item.due) return true;
    const [who, , , sure, topic] = spokenAssignment(sentence.text, item.owner ? [item.owner] : []);
    if (who && (sure || topic[1] === 0)) return true;
    const words = sentence.words;
    const [strong, weak] = actionStrength(words);
    // "sẽ phải", "cần phải" chỉ là một dấu hiệu; phải có thêm động từ giao việc ("gửi", "chuẩn bị", "phụ trách")
    let verbs = 0;
    for (let i = 0; i < words.length; i++) {
      if ((matchAt(words, i, ACTION_STRONG) > 0 || matchAt(words, i, ACTION_WEAK) > 0) && matchAt(words, i, MODALS) === 0
          && !MODAL_WORDS.has(words[i])) verbs += 1;
    }
    // "khi có bản thảo gửi đến thì chị phải đọc duyệt": kể việc thường làm, không giao việc
    if (!words.some((w) => ASKING.has(firstSyllable(w))) && words.slice(0, 4).some((w) => CONDITION.has(firstSyllable(w)))) return false;
    const owner = wsWords(item.owner.toLowerCase());
    if (owner.length && !NEVER_OWNER.has(owner[owner.length - 1]) && (verbs > 0 || HONORIFICS.has(owner[0]))) return true;
    return strong >= 1 && verbs > 0 && strong + weak >= 2;
  }
  /* "Chúng ta thống nhất giảm giá" là quyết định; "cái khâu duyệt bản thảo", "quyết định của biên tập viên" chỉ là nhắc tới. */
  function firmDecision(sentence) {
    if (settles(sentence.text)) return true;
    const words = sentence.words;
    const n = words.length;
    for (let i = 0; i < n; i++) {
      const size = matchAt(words, i, DECISION);
      if (size === 0 || negated(words, i, 2) || denied(words, i + size)) continue;
      if (i > 0 && NOUN_BEFORE.has(words[i - 1])) continue;
      if (i + size >= n || AFTER_LOOSE.has(firstSyllable(words[i + size]))) continue;
      if (preceded(words, i, 3, NOT_YET)) continue;
      return true;
    }
    return false;
  }

  /* Gốc -> các ý theo mạch nói (outline) -> vài câu tiêu biểu của ý đó; cộng nhánh Quyết định và Việc cần làm. */
  function buildMindmap(title, labels, sentences, keywords, stats, decisions, actions, style, language, names) {
    const longText = sentences.length >= 60;
    let maxTopics = longText ? 8 : 6;
    const maxLeaves = longText ? 4 : 3;
    if (sentences.length >= TALK_SENTENCES) {
      decisions = decisions.filter(firmDecision);
      actions = actions.filter((pair) => firmAction(pair[0], pair[1]));
    }
    const shownDecisions = decisions.slice(0, 6);
    const shownActions = actions.slice(0, 6);
    const special = (shownDecisions.length ? 1 : 0) + (shownActions.length ? 1 : 0);
    const wanted = styleNumber(style, 'branches');
    if (wanted !== null) maxTopics = Math.max(2, Math.min(8, roundHalfUp(wanted) - special));
    const used = new Set();
    for (const s of shownDecisions) used.add(s.idx);
    for (const pair of shownActions) used.add(pair[0].idx);
    const root = title || suggestTitle(keywords, sentences, names) || labels.meeting;
    let usable = 0;
    for (const s of sentences) if (s.ntok >= 4 && !s.greeting && !s.repeat) usable += 1;
    const branches = [];
    if (usable < 6) {
      // ghi chú vài câu: chia ý chỉ làm rối, gom hết vào nhánh "Ý chính"
      const rest = sentences.filter((s) => !used.has(s.idx) && s.ntok >= 2 && !s.greeting && !s.repeat);
      if (rest.length) branches.push({ title: labels.main, children: rest.slice(0, 5).map((s) => makeLeaf(s)) });
    } else {
      const atLeast = usable >= 40 ? 4 : (usable >= 14 ? 3 : 2);
      for (const topic of outline(sentences, stats, root, language, names, Math.min(atLeast, maxTopics), maxTopics)) {
        const part = sentences.slice(topic.start, topic.end);
        const known = new Set(nameWords(root + ' ' + topic.name));
        let picked = pickLeaves(part, used, stats, maxLeaves, known);
        // cả ý chỉ toàn quyết định, việc cần làm: vẫn phải có mặt trong sơ đồ
        if (!picked.length) picked = pickLeaves(part, new Set(), stats, maxLeaves, known);
        if (!picked.length) continue;
        let name = topic.kind && !topic.given ? labels[topic.kind] : topic.name;
        if (!name) {
          name = truncate(stripTerminal(cleanSentence(picked[0].text)), 48);
          picked = picked.slice(1);
        }
        const syllables = name.toLowerCase().split(' ');
        branches.push({ title: name, children: picked.map((s) => makeLeaf(s, syllables)) });
      }
    }
    if (shownDecisions.length) {
      branches.push({
        title: labels.decisions,
        children: shownDecisions.map((s) => ({
          title: specialLabel(stripTerminal(stripDecisionPrefix(cleanSentence(s.text))), LEAF_CHARS), children: [],
        })),
      });
    }
    if (shownActions.length) {
      const leaves = [];
      for (const pair of shownActions) {
        const item = pair[1];
        const meta = [item.owner, item.due].filter((x) => x).join(', ');
        leaves.push({ title: specialLabel(item.task, 60) + (meta ? ' (' + meta + ')' : ''), children: [] });
      }
      branches.push({ title: labels.actions, children: leaves });
    }
    return normalizeMindmap({ title: root, children: branches }, root);
  }

  // ---------------------------------------------------------------- đầu vào
  /* Quá `limit` mục thì bỏ câu kể chuyện cũ hay chỉ nhắc tới trước, không bỏ câu cuối buổi: điều chốt lại thường nói sau cùng. */
  function topDecisions(found, limit) {
    if (found.length <= limit) return found;
    const scores = found.map(([s]) => (firmDecision(s) ? 1 : 0) + (pastDecision(s) ? 0 : 2));
    const kept = new Set(found.map((_, k) => k).sort((a, b) => (scores[b] - scores[a]) || (a - b)).slice(0, limit));
    return found.filter((_, k) => kept.has(k));
  }

  function extractDecisions(sentences, limit) {
    const found = [];
    for (const s of sentences) if (s.decision) found.push([s, truncate(cleanSentence(s.text), ITEM_CHARS)]);
    return topDecisions(dedupe(found, (pair) => pair[1]), limit);
  }

  function extractActionItems(sentences, limit) {
    const items = [];
    for (const s of sentences) {
      if (!s.action) continue;
      for (const [text, owner, due] of (s.parts.length ? s.parts : [[s.text, s.owner, s.due]])) {
        items.push({ s, item: { task: makeTask(text, owner, due), owner, due }, seq: items.length });
      }
    }
    // việc đã rõ người và hạn xếp trước
    const weight = (entry) => (entry.item.owner ? 1 : 0) + (entry.item.due ? 1 : 0);
    items.sort((a, b) => (weight(b) - weight(a)) || (a.seq - b.seq));
    return dedupe(items, (entry) => entry.item.task + ' | ' + entry.item.owner).slice(0, limit).map((entry) => [entry.s, entry.item]);
  }

  /* Quyết định và việc cần làm của cả buổi. Bài nói, bài giảng đầy "cần phải", "quyết định" nhưng không giao việc cho ai: khi phần lớn
     mục tìm được đều mơ hồ thì chỉ giữ mục chắc chắn. Cuộc họp thì giữ cả mục mơ hồ, và không cắt bớt việc đã giao. */
  function pickItems(sentences) {
    let limit = sentences.length >= 60 ? 12 : 8;
    let decisions = extractDecisions(sentences, sentences.length);
    let actions = extractActionItems(sentences, sentences.length * 4);
    if (sentences.length >= TALK_SENTENCES) {
      decisions = decisions.filter((pair) => !pastDecision(pair[0]));
      const firmDecisions = decisions.filter((pair) => firmDecision(pair[0]));
      const firmActions = actions.filter((pair) => firmAction(pair[0], pair[1]));
      if ((firmDecisions.length + firmActions.length) * 2 < decisions.length + actions.length) {
        decisions = firmDecisions;
        actions = firmActions;
      }
      limit = Math.max(limit, Math.min(MAX_ACTIONS, firmActions.length));
    }
    return [topDecisions(decisions, MAX_DECISIONS), actions.slice(0, limit)];
  }
  function stringList(value) {
    return Array.isArray(value) ? value.filter((p) => typeof p === 'string') : [];
  }
  /* Tiêu đề gợi ý cho một bản ghi chưa đặt tên. */
  function titleFor(transcript, language) {
    const text = unstutter(nfc(transcript));
    const lang = resolveLanguage(language === undefined ? 'vi' : language, text);
    const sentences = analyzeSentences(text, (turns) => workSpans(turns, []));
    const names = classify(sentences, []);
    return suggestTitle(pickKeywords(keyphraseStats(sentences), '', lang, 3, names), sentences, names);
  }
  /* Phân tích một bản ghi: {summary, decisions, action_items, keywords, mindmap, engine}.
     options: {title, participants, language, style: {summary_items, branches}}. */
  function analyze(transcript, options) {
    const opts = options || {};
    const participants = stringList(opts.participants);
    const text = unstutter(nfc(transcript));
    const title = normalizeWs(opts.title || '');
    const lang = resolveLanguage(opts.language === undefined ? 'vi' : opts.language, text);
    const labels = LABELS[lang];
    const sentences = analyzeSentences(text, (turns) => workSpans(turns, participants));
    const names = classify(sentences, participants);
    const stats = keyphraseStats(sentences);
    const keywords = pickKeywords(stats, title, lang, 10, names);
    scoreSentences(sentences, stats, keywords);
    applyBonuses(sentences);
    const chosen = pickSummary(sentences, summaryLimit(sentences, opts.style));
    const summary = dedupe(chosen.map((s) => truncate(cleanSentence(s.text), SUMMARY_CHARS)));
    const [decisions, actions] = pickItems(sentences);
    const mindmap = buildMindmap(title, labels, sentences, keywords, stats, decisions.map((pair) => pair[0]), actions,
      opts.style, lang, names);
    return {
      summary,
      decisions: decisions.map((pair) => pair[1]),
      action_items: actions.map((pair) => pair[1]),
      keywords,
      mindmap,
      engine: 'heuristic',
    };
  }
  /* Dấu hiệu trước từng câu của một văn bản: để so từng dấu hiệu với bản Python. */
  function topicCuesOf(text) {
    return topicCues(analyzeSentences(nfc(text)));
  }
  /* Các ý của một bản ghi: [{start, end, name, kind, given}] (dùng để kiểm thử). */
  function outlineOf(text, title, language, atLeast, atMost) {
    const sentences = analyzeSentences(nfc(text));
    const names = classify(sentences, []);
    return outline(sentences, keyphraseStats(sentences), title, language, names, atLeast, atMost);
  }
  function extractKeywords(text, limit, language) {
    const norm = nfc(text);
    return pickKeywords(keyphraseStats(analyzeSentences(norm)), '', resolveLanguage(language === undefined ? 'vi' : language, norm),
      limit === undefined ? 10 : limit);
  }

  /* Biên bản Markdown của một cuộc họp (giống /api/meetings/{id}/export.md của máy chủ). */
  function meetingMarkdown(meeting) {
    const analysis = meeting.analysis || {};
    const lines = ['# ' + meeting.title, '', '- Thời gian: ' + meeting.created_at];
    if (meeting.participants && meeting.participants.length) lines.push('- Người tham gia: ' + meeting.participants.join(', '));
    if (analysis.summary && analysis.summary.length) {   // chưa xử lý thì không in đề mục rỗng
      lines.push('', '## Ý chính');
      for (const s of analysis.summary) lines.push('- ' + s);
    }
    if (analysis.decisions && analysis.decisions.length) {
      lines.push('', '## Quyết định');
      for (const d of analysis.decisions) lines.push('- ' + d);
    }
    if (analysis.action_items && analysis.action_items.length) {
      lines.push('', '## Việc cần làm');
      for (const item of analysis.action_items) {
        const meta = [item.owner, item.due].filter((x) => x).join(', ');
        lines.push('- [ ] ' + item.task + (meta ? ' (' + meta + ')' : ''));
      }
    }
    if (analysis.keywords && analysis.keywords.length) lines.push('', '## Từ khóa', analysis.keywords.join(', '));
    if (analysis.mindmap) lines.push('', '## Sơ đồ tư duy', '', toMarkdown(analysis.mindmap));
    if (meeting.transcript) lines.push('', '## Văn bản', '', meeting.transcript);
    return lines.join('\n') + '\n';
  }

  return {
    version: DATA.version,
    analyze, titleFor, extractKeywords, splitSentences, tokenize, normalizeWs, nfc, truncate, capitalizeFirst,
    cleanSentence, findDue, findOwner, makeTask, detectLanguage, resolveLanguage, segment, stripPunct, wsWords,
    normalizeMindmap, toMarkdown, countNodes, meetingMarkdown, cpLen,
    splitSentencesWithGaps, joinUtterances, digitsForWords, announcedName, topicCuesOf, tidySpoken, naturalCut, outlineOf, workSpans,
    STOPWORDS, USER_MAX_DEPTH, USER_MAX_CHILDREN, MAX_TITLE,
  };
});
