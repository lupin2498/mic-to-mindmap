"""Sơ đồ cũ / mới trên các bài nói tiếng Anh có mục lục chương thật do người đăng đặt: mỗi ý con thuộc chương nào?
python3 mapqual.py <old|new> <file ra>"""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import sys, json
which, out = sys.argv[1], sys.argv[2]
S0 = LAB
ROOT = {'old': APP, 'new': THU, 'new-nopause': THU}[which]
sys.path[:0] = [ROOT, HERE]
import ytpause
from app import heuristic as H
from app.textutil import analyze_sentences, ws_words
sys.path.insert(0, HERE)
def levels(gap):
    import statistics as st
    known = sorted(g for g in gap if g is not None)
    u = st.median(known) if len(known) >= 8 else .35
    import math
    caps = lambda share: known[max(0, len(known) - max(1, int(len(known) * share)))] if known else 9
    b, l = max(.5, 2 * u, caps(.08)), max(.3, 1.4 * u, caps(.25))
    return [0 if g is None else 2 if g >= b else 1 if g >= l else 0 for g in gap]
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
for t in ytpause.load():
    if t['n'] < 12 or sum(t['new']) < 2 or sum(g is not None for g in t['gap']) < .6 * t['n']: continue
    lv = levels(t['gap'])
    text = ''
    for i, s in enumerate(t['text']):
        text += ('' if i == 0 else {0: ' ', 1: '\n', 2: '\n\n'}[lv[i] if which == 'new' else 0]) + ' '.join(s.split())
    # từ thứ k thuộc chương nào
    chap, c = [], 0
    for i, s in enumerate(t['text']):
        c += bool(t['new'][i]); chap += [c] * len(s.split())
    seen.clear()
    S = analyze_sentences(text)
    pos, at = [], 0
    for s in S: pos.append(at); at += len(ws_words(s.text))
    clean = {}
    for s in S: clean.setdefault(H.clean_sentence(s.text), s.idx)
    m = H.analyze_heuristic(text, language='en')['mindmap']
    br = []
    for b in m['children']:
        special = b['title'] in ('Decisions', 'Action items', 'Introduction', 'Wrap-up')
        leaves = []
        for l in b['children']:
            k = seen.get(l['title'])
            if isinstance(k, str): k = clean.get(k)
            leaves.append((l['title'], None if k is None else pos[k], None if k is None else chap[min(len(chap) - 1, pos[k])]))
        br.append({'title': b['title'], 'special': special, 'leaves': leaves})
    rows.append({'id': t['id'], 'titles': t['titles'], 'chapters': chap[-1] + 1, 'root': m['title'], 'branches': br, 'words': at})
json.dump(rows, open(out, 'w'), ensure_ascii=False)
print(which, len(rows), 'bai; khong tim thay cau goc cua', sum(l[1] is None for r in rows for b in r['branches'] for l in b['leaves'] if not b['special']), 'y con')
