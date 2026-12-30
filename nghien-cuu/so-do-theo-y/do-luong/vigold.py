"""Chia ý trên các bài nói tiếng Việt thật (chữ do bộ nhận dạng của app) so với chỗ tôi đánh dấu tay trước khi xem kết quả.
python3 vigold.py [show]"""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import sys, json
sys.path[:0] = [THU, HERE]
import transcript
from app import outline as O
from app.textutil import analyze_sentences, ws_words
D = LAB + 'vitalk/'
gold = json.load(open(HERE + '/moc-y-bo-1.json'))
class V: pass
def times(vid, sents):
    """giây bắt đầu của từng câu trong bản ghi"""
    S = [s for s in transcript.load(vid) if s['text'].strip()]
    words = []
    for s in S:
        w = s['text'].split(); d = max(.1, s['end'] - s['start'])
        words += [s['start'] + d * k / max(1, len(w)) for k in range(len(w))]
    out, p = [], 0
    for s in sents: out.append(words[min(p, len(words) - 1)]); p += len(ws_words(s.text))
    return out
def prepare(pauses=True):
    docs = []
    for vid, marks in gold.items():
        d = V(); d.id = vid
        d.sent = analyze_sentences(transcript.new_text(vid) if pauses else transcript.old_text(vid)); d.n = len(d.sent)
        d.t = times(vid, d.sent)
        d.costs, d.log = O.topic_costs([O.cohesion_words(s) for s in d.sent])
        d.cues = O.topic_cues(d.sent); d.gaps = [s.gap for s in d.sent]
        near = lambda t: min(range(1, d.n), key=lambda i: abs(d.t[i] - t))
        d.main = [near(t) for t, l, _ in marks if l == 1]; d.all = [near(t) for t, l, _ in marks]; d.names = {near(t): nm for t, l, nm in marks}
        docs.append(d)
    return docs
def evaluate(docs, k=None, tol=8.0):
    """khớp nếu lệch không quá tol giây với một mốc; main: mốc lớn, any: mốc lớn hoặc nhỏ"""
    hit = got = want = any_hit = 0
    for d in docs:
        price = O.boundary_prices(d.gaps, d.cues, d.log)
        cuts = [c for c in (O.best_split(d.costs, price) if k is None else O.best_split_into(d.costs, price, k)) if c]
        M = [t for t, l, _ in gold[d.id] if l == 1]; A = [t for t, l, _ in gold[d.id]]
        used = set()
        for c in cuts:
            got += 1; any_hit += any(abs(d.t[c] - t) <= tol for t in A)
            m = [t for t in M if abs(d.t[c] - t) <= tol and t not in used]
            if m: used.add(min(m, key=lambda t: abs(d.t[c] - t))); hit += 1
        want += len(M)
    return hit, got, want, any_hit
if __name__ == '__main__':
    for pauses in (False, True):
        docs = prepare(pauses)
        for k in (None, 6, 7, 8):
            h, g, w, a = evaluate(docs, k); print('co quang dung' if pauses else 'khong quang dung', 'k', k, '| moc lon trung %d/%d, cat %d, F1 %.2f | trung moc lon hoac nho %d/%d' % (h, w, g, 2 * h / (g + w), a, g))
    if len(sys.argv) > 1:
        for d in docs:
            price = O.boundary_prices(d.gaps, d.cues, d.log); cuts = set(O.best_split_into(d.costs, price, 7))
            print('=====', d.id)
            for i, s in enumerate(d.sent):
                g = d.names.get(i)
                if i in cuts or g or d.cues[i] or d.gaps[i]:
                    print('%3d %6.1f %s %-5s %s %s%s' % (i, d.t[i], {0: '   ', 1: ' - ', 2: '==='}[d.gaps[i]], d.cues[i], '>>>' if i in cuts else '   ', s.text[:70], ('   <<' + ('##' if i in d.main else '#') + g) if g else ''))
