// ランダム再生の曲順を決める。画面にも端末にも触らない（test/shuffle.test.ts で確かめる）
import type { RemoteScore } from './remote';

export interface ShuffleOptions {
  piano: boolean; // ピアノ譜を流す
  parts: boolean; // 総譜を流す
  vocal: boolean; // 歌あり（通常版）を流す
  noVocal: boolean; // 歌なし（Off Vocal）を流す
  vocalPiano: boolean; // 総譜の歌をピアノの音で鳴らす
}

export const DEFAULT_OPTIONS: ShuffleOptions = { piano: true, parts: false, vocal: true, noVocal: false, vocalPiano: false };

export interface ShuffleItem {
  id: string; // RemoteScore の id
  song: string;
  muteVocal?: boolean; // Off Vocal 版が無い曲の総譜を、歌のパートを鳴らさずに流す
}

export interface ShuffleState {
  queue: ShuffleItem[]; // この周で流す順。1曲は1回だけ
  index: number; // いま流している曲
  posMs: number; // 曲の中の位置（譜面上のミリ秒）
}

type Rnd = () => number;

/** 曲名 → 流してよい譜面の候補 */
export function candidates(scores: RemoteScore[], o: ShuffleOptions): Map<string, ShuffleItem[]> {
  const map = new Map<string, ShuffleItem[]>();
  const add = (s: RemoteScore, muteVocal = false) => {
    const item: ShuffleItem = { id: s.id, song: s.song };
    if (muteVocal) item.muteVocal = true;
    map.set(s.song, [...(map.get(s.song) ?? []), item]);
  };
  const hasOffVocal = new Set(scores.filter((s) => s.variant && s.kind === 'parts').map((s) => s.song));
  for (const s of scores) {
    const parts = s.kind === 'parts';
    if (parts ? !o.parts : !o.piano) continue;
    if (s.variant) {
      if (o.noVocal) add(s);
      continue;
    }
    if (o.vocal) add(s);
    // ピアノ譜は歌の旋律が右手に入っていて抜けないので、Off Vocal 版がある曲だけになる
    if (o.noVocal && parts && !hasOffVocal.has(s.song)) add(s, true);
  }
  return map;
}

function shuffled<T>(list: T[], rnd: Rnd): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const pick = <T>(list: T[], rnd: Rnd) => list[Math.floor(rnd() * list.length)];
const same = (a: ShuffleItem, b: ShuffleItem) => a.id === b.id && !!a.muteVocal === !!b.muteVocal;

/** 新しい周。候補が複数ある曲は、どれか1つを選ぶ。lastSong（前の周の最後の曲）は先頭に置かない */
export function newRound(scores: RemoteScore[], o: ShuffleOptions, lastSong?: string, rnd: Rnd = Math.random): ShuffleState {
  const queue = shuffled([...candidates(scores, o).values()], rnd).map((list) => pick(list, rnd));
  if (queue.length > 1 && queue[0].song === lastSong) queue.push(queue.shift()!);
  return { queue, index: 0, posMs: 0 };
}

/**
 * 流す譜面の選び方や一覧が変わったときに、残りの曲だけを直す。
 * 流し終えた曲といまの曲はそのままにし、残りの順番もできるだけ変えない
 */
export function sync(st: ShuffleState, scores: RemoteScore[], o: ShuffleOptions, rnd: Rnd = Math.random): ShuffleState {
  const cand = candidates(scores, o);
  const done = st.queue.slice(0, st.index + 1);
  const rest: ShuffleItem[] = [];
  for (const item of st.queue.slice(st.index + 1)) {
    const list = cand.get(item.song);
    if (list) rest.push(list.some((c) => same(c, item)) ? item : pick(list, rnd));
  }
  const known = new Set([...done, ...rest].map((i) => i.song));
  for (const [song, list] of cand) {
    if (!known.has(song)) rest.splice(Math.floor(rnd() * (rest.length + 1)), 0, pick(list, rnd));
  }
  return { ...st, queue: [...done, ...rest] };
}

/** 次の曲へ。最後まで流したら新しい周を始める */
export function advance(st: ShuffleState, scores: RemoteScore[], o: ShuffleOptions, rnd: Rnd = Math.random): ShuffleState {
  if (st.index + 1 < st.queue.length) return { ...st, index: st.index + 1, posMs: 0 };
  return newRound(scores, o, st.queue[st.index]?.song, rnd);
}

/** 前の曲へ。周の最初の曲なら、その曲の頭に戻る */
export function back(st: ShuffleState): ShuffleState {
  return { ...st, index: Math.max(0, st.index - 1), posMs: 0 };
}

// ---------- 端末に覚える ----------

const OPTIONS_KEY = 'shuffle-options';
const STATE_KEY = 'shuffle-state';

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

export const loadOptions = (): ShuffleOptions => ({ ...DEFAULT_OPTIONS, ...read<Partial<ShuffleOptions>>(OPTIONS_KEY) });
export const saveOptions = (o: ShuffleOptions) => localStorage.setItem(OPTIONS_KEY, JSON.stringify(o));
export const saveState = (st: ShuffleState) => localStorage.setItem(STATE_KEY, JSON.stringify(st));
/** 前の続き。無いか壊れていれば null */
export function loadState(): ShuffleState | null {
  const st = read<ShuffleState>(STATE_KEY);
  return st && Array.isArray(st.queue) && st.queue[st.index] ? st : null;
}
