"""Chấm cách chia ý cuối cùng (kể cả bước nhập đoạn không tên) trên 6 bài nói tiếng Việt đã đánh dấu."""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import sys, json
S0 = LAB
sys.path[:0] = [THU, HERE, HERE]
import transcript, vigold
from app import outline as O, heuristic as H
from app.textutil import *
def run(gold, name, gaps=True):
    main = cuts = anym = total = 0
    for vid, marks in gold.items():
        text = transcript.new_text(vid)
        S = analyze_sentences(text if gaps else ' '.join(text.split()))
        t = vigold.times(vid, S); names = H.classify(S, []); st = keyphrase_stats(S)
        big = [x for x, l, _ in marks if l == 1]; every = [x for x, l, _ in marks]
        top = [a.start for a in O.outline(S, st, O.main_phrase(S, names), 'vi', names, 4, 8)][1:]
        used = set()
        for c in top:
            m = [x for x in big if abs(t[c] - x) <= 8 and x not in used]
            if m: used.add(m[0]); main += 1
            anym += any(abs(t[c] - x) <= 8 for x in every)
        cuts += len(top); total += len(big)
    print('%s %s: moc lon %d/%d, cat %d (F1 %.2f), trung moc lon/nho %d' % (name, 'co quang dung' if gaps else 'khong quang dung', main, total, cuts, 2 * main / (cuts + total), anym))
g1, g2 = vigold.gold, json.load(open(HERE + '/moc-y-bo-2.json'))
for g in (True, False): run(g1, 'bo 1', g); run(g2, 'bo 2', g)
