import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RemoteScore } from '../src/remote.ts';
import { DEFAULT_OPTIONS, advance, back, candidates, newRound, sync, type ShuffleOptions } from '../src/shuffle.ts';

const score = (kind: string, song: string, variant = '') =>
  ({ id: `${kind}/${song}${variant}`, name: song, song, variant, kind, sha256: '' }) as RemoteScore;

// A は Off Vocal 版あり、B と C は通常版だけ
const SCORES = [
  ...['A', 'B', 'C'].flatMap((s) => [score('piano', s), score('parts', s)]),
  score('piano', 'A', 'Off Vocal'),
  score('parts', 'A', 'Off Vocal'),
];
const opts = (o: Partial<ShuffleOptions>): ShuffleOptions => ({ ...DEFAULT_OPTIONS, piano: false, vocal: false, ...o });
const ids = (o: ShuffleOptions) => [...candidates(SCORES, o).values()].flat().map((i) => i.id + (i.muteVocal ? '(mute)' : ''));
const songs = (q: { song: string }[]) => q.map((i) => i.song);

test('ピアノ譜・総譜と歌の有無の組み合わせで候補が決まる', () => {
  assert.deepEqual(ids(opts({ piano: true, vocal: true })), ['piano/A', 'piano/B', 'piano/C']);
  assert.deepEqual(ids(opts({ parts: true, vocal: true })), ['parts/A', 'parts/B', 'parts/C']);
  assert.deepEqual(ids(opts({ piano: true, noVocal: true })), ['piano/AOff Vocal']);
  assert.equal(ids(opts({ piano: true, parts: true })).length, 0);
});

test('Off Vocal 版が無い曲の歌なし総譜は、通常版の歌を消して流す', () => {
  assert.deepEqual(ids(opts({ parts: true, noVocal: true })).sort(), ['parts/AOff Vocal', 'parts/B(mute)', 'parts/C(mute)']);
});

test('1周でどの曲も1回だけ流す', () => {
  const all = opts({ piano: true, parts: true, vocal: true, noVocal: true });
  for (let i = 0; i < 50; i++) assert.deepEqual(songs(newRound(SCORES, all).queue).sort(), ['A', 'B', 'C']);
});

test('周の終わりで新しい周になり、同じ曲は続かない', () => {
  const o = opts({ piano: true, vocal: true });
  for (let i = 0; i < 50; i++) {
    let st = newRound(SCORES, o);
    st = advance(advance({ ...st, posMs: 5 }, SCORES, o), SCORES, o);
    assert.equal(st.index, 2);
    assert.equal(st.posMs, 0);
    const last = st.queue[2].song;
    st = advance(st, SCORES, o);
    assert.equal(st.index, 0);
    assert.notEqual(st.queue[0].song, last);
  }
});

test('前の曲へ戻る。最初の曲ではその場に留まる', () => {
  const st = newRound(SCORES, opts({ piano: true, vocal: true }));
  assert.equal(back({ ...st, index: 2, posMs: 9 }).index, 1);
  assert.deepEqual(back({ ...st, posMs: 9 }), st);
});

test('選び方が変わらなければ、続きの順番は変わらない', () => {
  const o = opts({ piano: true, vocal: true });
  const st = { ...newRound(SCORES, o), index: 1, posMs: 1234 };
  assert.deepEqual(sync(st, SCORES, o), st);
});

test('選び方を変えると、いまの曲はそのままで残りだけ変わる', () => {
  const st = { ...newRound(SCORES, opts({ piano: true, vocal: true })), posMs: 1234 };
  const next = sync(st, SCORES, opts({ parts: true, vocal: true }));
  assert.deepEqual(next.queue[0], st.queue[0]);
  assert.equal(next.posMs, 1234);
  assert.deepEqual(songs(next.queue), songs(st.queue));
  assert.ok(next.queue.slice(1).every((i) => i.id.startsWith('parts/')));
});

test('一覧に増えた曲は残りに入り、消えた曲は残りから外れる', () => {
  const o = opts({ piano: true, vocal: true });
  const st = newRound(SCORES, o);
  const gone = st.queue[2].song;
  const next = sync(st, [...SCORES.filter((s) => s.song !== gone), score('piano', 'D')], o);
  assert.deepEqual(songs(next.queue).sort(), [...songs(st.queue.slice(0, 2)), 'D'].sort());
  assert.deepEqual(next.queue[0], st.queue[0]);
});
