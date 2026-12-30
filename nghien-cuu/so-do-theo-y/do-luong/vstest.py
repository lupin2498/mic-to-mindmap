import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import sys; sys.path.insert(0, HERE)
import tune2 as T, random, seglab
for split in ('dev', 'test'):
    vi = T.vietnamese(300, split=split)
    print(split, len(vi), 'bai viet;', 'tu ngu', T.score(vi, T.W0, use_cue=False), '| ca hai', T.score(vi, T.W0))
    rnd = random.Random(1); s = seglab.Score()
    for d in vi:
        k = len(T.solve(d, T.W0, None, 3, 8)) - 1
        for _ in range(5): s.add(d.ref, sorted(rnd.sample(range(1, d.n), k)), d.n)
    print('    ngau nhien', s)
