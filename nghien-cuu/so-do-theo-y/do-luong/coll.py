"""Học từ ghép hai âm tiết từ văn bản tiếng Việt (VSMRC dev, Apache-2.0) bằng NPMI."""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import json, math, re, sys, unicodedata
sys.path.insert(0, THU)
from app.textutil import DATA, STOPWORDS, strip_punct
from collections import Counter
lex = set(DATA['vi_lexicon']) | set(DATA['vi_stop_phrases'])
uni, bi, left, right = Counter(), Counter(), {}, {}
n = 0
for line in open(LAB + 'vsmrc/data/dev.jsonl', encoding='utf-8'):
    d = json.loads(line)
    text = json.dumps(d, ensure_ascii=False) if False else ' '.join(v if isinstance(v, str) else ' '.join(map(str, v)) for v in d.values() if isinstance(v, (str, list)))
    text = unicodedata.normalize('NFC', text)
    for chunk in re.split(r'[^\w\s]+|\n', text):
        w = chunk.split()
        n += len(w)
        for i, a in enumerate(w):
            uni[a.lower()] += 1
            if i + 1 < len(w):
                b = w[i + 1]
                if a.isalpha() and b.isalpha() and b.islower() and (a.islower() or i == 0):
                    bi[a.lower() + ' ' + b] += 1
print('am tiet', n, 'cap', len(bi))
VI = re.compile(r'^[a-zàáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]{1,7}$')
out = []
for p, c in bi.items():
    a, b = p.split()
    if c < 12 or a in STOPWORDS or b in STOPWORDS or not VI.match(a) or not VI.match(b) or len(a) < 2 and a not in ('ý', 'y') : continue
    npmi = math.log(c * n / (uni[a] * uni[b])) / -math.log(c / n)
    out.append((npmi, c, p))
out.sort(reverse=True)
print(len(out))
known = [x for x in out if x[2] in lex]
import statistics
print('da co trong tu dien', len(known), 'NPMI trung vi', statistics.median(x[0] for x in known), 'p10', sorted(x[0] for x in known)[len(known)//10])
for t in (0.6, 0.55, 0.5, 0.45, 0.4, 0.35, 0.3):
    new = [x for x in out if x[0] >= t and x[2] not in lex]
    print(t, len(new), ', '.join(x[2] for x in new[-25:]))
for w in ('tư duy','ngữ liệu','biên tập','cống hiến','tác dụng','phát huy','cuộc sống','nữ tính','củng cố','nước hoa','thiết kế','mùi hương','bản thảo','tác giả','truyền hình','cuộc họp'):
    a, b = w.split(); c = bi.get(w, 0)
    print(w, c, round(math.log(max(c, .01) * n / (max(1, uni[a]) * max(1, uni[b]))) / -math.log(max(c, .01) / n), 2), w in lex)
json.dump([(round(x[0], 3), x[1], x[2]) for x in out], open('coll.json', 'w'), ensure_ascii=False)
