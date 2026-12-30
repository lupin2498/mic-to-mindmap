"""Sơ đồ cũ / mới trên 6 bài nói tiếng Việt tôi tự đánh dấu ý lớn: ý con của một nhánh có thuộc cùng một ý lớn không?
python3 vimapqual.py <old|new|new-nopause> <file ra>"""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import sys, json, bisect
which, out = sys.argv[1], sys.argv[2]
S0 = LAB
ROOT = {'old': APP, 'new': THU, 'new-nopause': THU}[which]
sys.path[:0] = [ROOT, HERE]
import transcript
from app import heuristic as H
from app.textutil import analyze_sentences, ws_words
gold = dict(json.load(open(HERE + '/moc-y-bo-1.json'))); gold.update(json.load(open(HERE + '/moc-y-bo-2.json')))
def times(vid, sents):
    words = []
    for s in [s for s in transcript.load(vid) if s['text'].strip()]:
        w = s['text'].split(); d = max(.1, s['end'] - s['start'])
        words += [s['start'] + d * k / max(1, len(w)) for k in range(len(w))]
    t, p = [], 0
    for s in sents: t.append(words[min(p, len(words) - 1)]); p += len(ws_words(s.text))
    return t
seen = {}
if which == 'old':
    keep = H.compress_leaf
    def patched(cleaned, *a, **k):
        r = keep(cleaned, *a, **k); seen.setdefault(H.capitalize_first(r), cleaned); seen.setdefault(r, cleaned); return r
    H.compress_leaf = patched
else:
    keep = H._leaf
    def patched(s, *a, **k):
        r = keep(s, *a, **k); seen.setdefault(r['title'], s.idx); return r
    H._leaf = patched
rows = []
for vid, marks in gold.items():
    text = transcript.new_text(vid) if which == 'new' else transcript.old_text(vid)
    big = sorted(x for x, l, _ in marks if l == 1)
    seen.clear(); S = analyze_sentences(text); t = times(vid, S)
    clean = {}
    for s in S: clean.setdefault(H.clean_sentence(s.text), s.idx)
    m = H.analyze_heuristic(text)['mindmap']; br = []
    for b in m['children']:
        special = b['title'] in ('Quyết định', 'Việc cần làm', 'Mở đầu', 'Kết luận')
        leaves = []
        for l in b['children']:
            k = seen.get(l['title'])
            if isinstance(k, str): k = clean.get(k)
            leaves.append((l['title'], None if k is None else round(t[k]), None if k is None else bisect.bisect_right(big, t[k] + 4)))
        br.append({'title': b['title'], 'special': special, 'leaves': leaves})
    rows.append({'id': vid, 'titles': [], 'chapters': len(big) + 1, 'root': m['title'], 'branches': br, 'words': round(t[-1])})
json.dump(rows, open(out, 'w'), ensure_ascii=False)
print(which, len(rows), 'bai; khong tim thay cau goc cua', sum(l[1] is None for r in rows for b in r['branches'] for l in b['leaves'] if not b['special']), 'y con')
same = pairs = 0
for r in rows:
    B = [b for b in r['branches'] if b['title'] not in ('Quyết định', 'Việc cần làm')]; k = len(B); G = {}
    for b in B:
        for _, p, c in b['leaves']: G.setdefault(min(k - 1, int(p / (r['words'] + 1) * k)), []).append(c)
    for g in G.values():
        for i in range(len(g)):
            for j in range(i): pairs += 1; same += g[i] == g[j]
print('   chia deu theo thoi gian: %.0f%%' % (100 * same / pairs))
