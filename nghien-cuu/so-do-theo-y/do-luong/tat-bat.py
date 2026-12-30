"""Bật/tắt từng dấu hiệu trên 6 bài nói tiếng Việt đã đánh dấu: từ vựng, lời dẫn, quãng dừng. python3 tat-bat.py"""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP))
import json, random
sys.path[:0] = [THU, HERE]
import transcript, vigold
from app import outline as O, heuristic as H
from app.textutil import *
CUES = O.topic_cues
def run(gold, gaps, cues):
    main = cuts = small = total = 0; chance = 0.0; rnd = random.Random(1)
    O.topic_cues = CUES if cues else (lambda s: [[] for _ in s])
    for vid, marks in gold.items():
        text = transcript.new_text(vid)
        S = analyze_sentences(text if gaps else ' '.join(text.split()))
        t = vigold.times(vid, S); names = H.classify(S, []); st = keyphrase_stats(S)
        big = [x for x, l, _ in marks if l == 1]; every = [x for x, l, _ in marks]
        top = [a.start for a in O.outline(S, st, O.main_phrase(S, names), 'vi', names, 4, 8)][1:]
        def hits(c):
            used = set()
            for i in c:
                m = [x for x in big if abs(t[i] - x) <= 8 and x not in used]
                if m: used.add(m[0])
            return len(used)
        main += hits(top); small += sum(any(abs(t[c] - x) <= 8 for x in every) for c in top)
        cuts += len(top); total += len(big)
        chance += sum(hits(rnd.sample(range(1, len(S)), len(top))) for _ in range(200)) / 200
    return main, total, cuts, small, chance
g1, g2 = json.load(open(HERE + '/moc-y-bo-1.json')), json.load(open(HERE + '/moc-y-bo-2.json'))
for name, gold in (('bo 1 (4 bai)', g1), ('bo 2 (2 bai)', g2), ('ca 6 bai', {**g1, **g2})):
    for label, gaps, cues in (('tu vung', False, False), ('+ loi dan', False, True), ('+ quang dung', True, False), ('ca ba', True, True)):
        m, n, c, a, r = run(gold, gaps, cues)
        print('%-13s %-13s moc lon %2d/%d, cat %d, F1 %.2f | trung moc lon/nho %d | may rui %.1f' % (name, label, m, n, c, 2 * m / (c + n), a, r))
