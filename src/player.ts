// Verovio が書き出す MIDI を、パートごとの音色で鳴らす。トラックは譜表の順に並ぶ
import { Midi } from '@tonejs/midi';
import { DrumMachine, SampleLoader, Scheduler, Soundfont, SplendidGrandPiano } from 'smplr';
import { DRUMS, PIANO } from './instruments';

interface N {
  time: number; // 秒（原曲のテンポ）
  dur: number;
  note: number | string; // 音高、またはドラムのサンプル名
  vel: number;
  track: number;
}

interface Instrument {
  ready: Promise<unknown>;
  start(opts: { note: number | string; velocity?: number; time?: number; duration?: number }): unknown;
  stop(opts?: unknown): void;
}

export interface DrumHit {
  time: number; // ミリ秒
  sample: string;
}

// 音を Web Audio に渡しておく先読みの長さ（秒）。
// 画面の描画などで UI スレッドが止まっても音が遅れたり詰まったりしないよう、長めに取る
const LOOKAHEAD = 2.5;
const DISPATCH_AHEAD_MS = 2000;
// 楽器ごとに同時に鳴らす声の上限。多すぎるとスマホの処理が追いつかず音が途切れる
// 止めてからこの時間がたったら AudioContext を止める。動かしたままだと音を出していなくても電池を使う
const SUSPEND_AFTER_MS = 3000;
const MAX_VOICES: Record<string, number> = { piano: 48, drums: 16, other: 24 };

export class Player {
  private ctx: AudioContext | null = null;
  private suspendTimer = 0;
  private instruments = new Map<string, Instrument>(); // キーは "パートid|音色"
  private loaded = new Set<string>();
  private loader: ReturnType<typeof SampleLoader> | null = null; // 同じ音色のサンプルをパート間で使い回す
  private scheduler: ReturnType<typeof Scheduler> | null = null;
  private gains = new Map<string, GainNode>(); // パートごとの音量
  private volumes = new Map<string, number>();
  private notes: N[] = [];
  private next = 0;
  private t0 = 0; // 再生を始めた AudioContext の時刻
  private from = 0; // 再生を始めた譜面上の位置（秒）
  private timer = 0;
  private midiNotes: N[] = [];
  private drumNotes: N[] = [];
  rate = 1;
  muted = new Set<number>(); // トラック番号
  sounds: string[] = []; // トラックごとの音色
  trackParts: string[] = []; // トラックごとのパートid
  programs: number[] = []; // トラックごとの楽譜の楽器番号
  playing = false;
  duration = 0;
  trackCount = 0;
  onLoadProgress?: (loaded: number, total: number) => void;
  onEnd?: () => void;

  setMidi(b64: string) {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const midi = new Midi(bin);
    this.trackCount = midi.tracks.length;
    this.programs = midi.tracks.map((t) => t.instrument.number);
    this.midiNotes = midi.tracks.flatMap((t, track) =>
      t.notes
        .filter((n) => n.midi > 0) // 打楽器は音高 0 で出てくるので、setDrums の方で鳴らす
        .map((n) => ({ time: n.time, dur: n.duration, note: n.midi, vel: Math.round(n.velocity * 127), track })),
    );
    this.duration = midi.duration;
    this.drumNotes = [];
    this.merge();
  }

  /** 打楽器のパートの音符（track はそのパートの譜表のトラック番号） */
  setDrums(hits: DrumHit[], track: number) {
    this.drumNotes = hits.map((h) => ({ time: h.time / 1000, dur: 0.3, note: h.sample, vel: 100, track }));
    this.merge();
  }

  private merge() {
    this.notes = [...this.midiNotes, ...this.drumNotes].sort((a, b) => a.time - b.time);
  }

  /** 鳴らすのに、まだ取ってきていない音色があるか */
  needsLoading(): boolean {
    return this.neededSounds().some((s) => !this.loaded.has(s));
  }

  /** 鳴らすトラックが使う "パートid|音色" の一覧 */
  private neededSounds(): string[] {
    const set = new Set<string>();
    this.sounds.forEach((s, i) => {
      if (!this.muted.has(i)) set.add(this.key(i));
    });
    return [...set];
  }

  private key(track: number) {
    return `${this.trackParts[track] ?? ''}|${this.sounds[track] ?? PIANO}`;
  }

  private gain(part: string): GainNode {
    let g = this.gains.get(part);
    if (!g) {
      g = this.ctx!.createGain();
      g.gain.value = this.volumes.get(part) ?? 1;
      g.connect(this.ctx!.destination);
      this.gains.set(part, g);
    }
    return g;
  }

  /** パートの音量（0〜1.5）。鳴らしている途中でもすぐ変わる */
  setVolume(part: string, v: number) {
    this.volumes.set(part, v);
    const g = this.gains.get(part);
    if (g && this.ctx) g.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  private instrument(key: string): Instrument {
    let inst = this.instruments.get(key);
    if (inst) return inst;
    const ctx = this.ctx!;
    const [part, sound] = key.split('|');
    const common = { loader: this.loader!, scheduler: this.scheduler!, destination: this.gain(part) };
    const progress = () => this.reportProgress();
    if (sound === PIANO)
      inst = SplendidGrandPiano(ctx, { ...common, onLoadProgress: progress, maxVoices: MAX_VOICES.piano }) as unknown as Instrument;
    else if (sound === DRUMS)
      inst = DrumMachine(ctx, { ...common, instrument: 'LM-2', volume: 90, maxVoices: MAX_VOICES.drums }) as unknown as Instrument;
    else inst = Soundfont(ctx, { ...common, instrument: sound, volume: 95, maxVoices: MAX_VOICES.other }) as unknown as Instrument;
    this.instruments.set(key, inst);
    return inst;
  }

  private reportProgress() {
    let loaded = 0;
    let total = 0;
    for (const s of this.neededSounds()) {
      const inst = this.instruments.get(s) as unknown as { loadProgress?: { loaded: number; total: number } };
      const p = inst?.loadProgress;
      if (p) {
        loaded += p.loaded;
        total += p.total;
      }
    }
    if (total) this.onLoadProgress?.(loaded, total);
  }

  /** 再生ボタンで呼ぶ（ブラウザは操作なしに音を出させない）。使う音色を取ってくる */
  async ensureAudio() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'playback' });
      this.loader = SampleLoader(this.ctx);
      this.scheduler = Scheduler(this.ctx, { lookaheadMs: DISPATCH_AHEAD_MS, intervalMs: 50 });
    }
    clearTimeout(this.suspendTimer);
    if (this.ctx.state !== 'running') await this.ctx.resume();
    const sounds = this.neededSounds();
    const timer = window.setInterval(() => this.reportProgress(), 200);
    try {
      await Promise.all(
        sounds.map(async (s) => {
          await this.instrument(s).ready;
          this.loaded.add(s);
        }),
      );
    } catch (e) {
      // 失敗した音色は次にもう一度取りにいく
      for (const s of sounds) if (!this.loaded.has(s)) this.instruments.delete(s);
      throw e;
    } finally {
      clearInterval(timer);
    }
  }

  /** いま鳴っている譜面上の位置（ミリ秒） */
  positionMs(): number {
    if (!this.playing || !this.ctx) return this.from * 1000;
    return (this.from + Math.max(0, this.ctx.currentTime - this.t0) * this.rate) * 1000;
  }

  async play(fromMs: number) {
    await this.ensureAudio();
    this.stopSound();
    this.from = fromMs / 1000;
    this.t0 = this.ctx!.currentTime + 0.12;
    this.next = this.notes.findIndex((n) => n.time >= this.from - 1e-4);
    if (this.next < 0) this.next = this.notes.length;
    this.playing = true;
    this.schedule();
    this.timer = window.setInterval(() => this.schedule(), 50);
  }

  pause() {
    if (!this.playing) return;
    this.from = this.positionMs() / 1000;
    this.stopSound();
    this.suspendLater();
  }

  /** 鳴り終わりの余韻を待ってから AudioContext を止める（次の再生で ensureAudio が動かし直す） */
  private suspendLater() {
    clearTimeout(this.suspendTimer);
    this.suspendTimer = window.setTimeout(() => {
      if (!this.playing && this.ctx?.state === 'running') this.ctx.suspend().catch(() => {});
    }, SUSPEND_AFTER_MS);
  }

  /** テンポやミュート、音色を変えたら、いまの位置から鳴らし直す */
  async restart() {
    if (this.playing) await this.play(this.positionMs());
  }

  private stopSound() {
    this.playing = false;
    clearInterval(this.timer);
    for (const inst of this.instruments.values()) inst.stop();
    this.scheduler?.stop();
  }

  private schedule() {
    const until = this.positionMs() / 1000 + LOOKAHEAD * this.rate;
    while (this.next < this.notes.length && this.notes[this.next].time < until) {
      const n = this.notes[this.next++];
      if (this.muted.has(n.track)) continue;
      const sound = this.sounds[n.track] ?? PIANO;
      const inst = this.instruments.get(this.key(n.track));
      if (!inst) continue;
      const time = this.t0 + (n.time - this.from) / this.rate;
      // UI が長く止まって間に合わなかった音は、まとめて鳴らすと音が詰まるので捨てる
      if (time < this.ctx!.currentTime - 0.08) continue;
      // ドラムの音色なのに音高の音符、またはその逆は鳴らさない
      if ((sound === DRUMS) !== (typeof n.note === 'string')) continue;
      inst.start({
        note: n.note,
        velocity: n.vel,
        time,
        duration: Math.max(0.05, n.dur / this.rate),
      });
    }
    if (this.next >= this.notes.length && this.positionMs() / 1000 > this.duration + 0.5) {
      this.stopSound();
      this.suspendLater();
      this.from = 0;
      this.onEnd?.();
    }
  }

  hasAudio() {
    return this.ctx !== null;
  }
}
