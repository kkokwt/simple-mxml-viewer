// 画面を消したり別のアプリに切り替えたりしても鳴り続けるようにする仕組みと、ロック画面・通知の操作。
//
// Android の Chrome は、Web Audio だけで鳴らしているページには再生中の通知を出さず、
// 裏に回ったページを止めたり終了させたりすることがある。そこで無音の <audio> を一緒にループ再生して
// 「メディアを再生中のページ」として扱わせ、Media Session API で曲名と操作ボタンを渡す。
// 実際の音は今までどおり Web Audio（player.ts）が鳴らす。

export interface MediaHandlers {
  play(): void;
  pause(): void;
  stop(): void;
  /** 開始位置（決めていなければ曲の頭）に戻る */
  previous(): void;
  /** 次の曲へ（ランダム再生のときだけ。setNextTrack で出し入れする） */
  next(): void;
  /** 譜面上の位置（ミリ秒）へ飛ぶ */
  seek(ms: number): void;
  /** いまの位置から前後に飛ぶ（ミリ秒、負なら戻る） */
  skip(deltaMs: number): void;
  /** 再生中なのに、電話などで端末が音を止めたとき */
  interrupted(): void;
}

const SEEK_STEP_MS = 10_000;

/** 無音の WAV（8kHz・8bit・モノラル）。Chrome は 5 秒より短いメディアには通知を出さないので長めにする */
function silentWav(seconds: number): Blob {
  const rate = 8000;
  const n = rate * seconds;
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // モノラル
  v.setUint32(24, rate, true);
  v.setUint32(28, rate, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  str(36, 'data');
  v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128); // 8bit の無音は 128
  return new Blob([buf], { type: 'audio/wav' });
}

let audio: HTMLAudioElement | null = null;
let handlers: MediaHandlers | null = null;
let ours = false; // こちらから止めた pause イベントを、端末からの中断と区別する

function element(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio(URL.createObjectURL(silentWav(10)));
    audio.loop = true;
    audio.preload = 'auto';
    audio.addEventListener('pause', () => {
      if (ours) {
        ours = false;
        return;
      }
      handlers?.interrupted();
    });
  }
  return audio;
}

export function setupMediaSession(h: MediaHandlers) {
  handlers = h;
  if (!('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  const set = (a: MediaSessionAction, fn: MediaSessionActionHandler) => {
    try {
      ms.setActionHandler(a, fn);
    } catch {
      /* 対応していない操作 */
    }
  };
  set('play', () => h.play());
  set('pause', () => h.pause());
  set('stop', () => h.stop());
  set('previoustrack', () => h.previous());
  set('seekbackward', (d) => h.skip(-(d.seekOffset ? d.seekOffset * 1000 : SEEK_STEP_MS)));
  set('seekforward', (d) => h.skip(d.seekOffset ? d.seekOffset * 1000 : SEEK_STEP_MS));
  set('seekto', (d) => d.seekTime != null && h.seek(d.seekTime * 1000));
}

/** 通知とロック画面に「次の曲」ボタンを出すか */
export function setNextTrack(on: boolean) {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.setActionHandler('nexttrack', on ? () => handlers?.next() : null);
  } catch {
    /* 対応していない */
  }
}

/** 曲を開いたときに、通知とロック画面に出す名前を決める */
export function setMediaTitle(title: string) {
  if (!('mediaSession' in navigator)) return;
  const icon = (s: number) => ({ src: new URL(`icon-${s}.png`, location.href).href, sizes: `${s}x${s}`, type: 'image/png' });
  navigator.mediaSession.metadata = new MediaMetadata({ title, artist: '譜面ビューワ', artwork: [icon(192), icon(512)] });
}

/**
 * 再生ボタンを押したその場で呼ぶ（ブラウザは操作の直後にしか再生させないので、
 * 楽器の音を取ってくる await より前に呼ぶ）
 */
export function mediaPlaying() {
  const a = element();
  if (a.paused) a.play().catch(() => {});
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
}

export function mediaPaused() {
  if (audio && !audio.paused) {
    ours = true;
    audio.pause();
  }
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
}

/** ロック画面のシークバー。位置と長さは譜面上の秒、rate はテンポの倍率 */
export function mediaPosition(positionMs: number, durationSec: number, rate: number) {
  if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState || !(durationSec > 0)) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: durationSec,
      playbackRate: rate,
      position: Math.min(durationSec, Math.max(0, positionMs / 1000)),
    });
  } catch {
    /* 範囲外の値は無視 */
  }
}
