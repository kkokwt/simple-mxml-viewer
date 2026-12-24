// Verovio が書き出す MIDI を、パートごとの音色で鳴らす。トラックは譜表の順に並ぶ
import { Midi } from '@tonejs/midi';
import { DrumMachine, LAYERS, SampleLoader, Scheduler, Soundfont, SplendidGrandPiano } from 'smplr';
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
  dispose?(): void;
}

/** 楽器が鳴らす音の範囲。この分のサンプルだけを取ってきて展開する */
interface Need {
  notes: number[]; // 鳴らす音高
  vel: [number, number]; // 強さの最小と最大
}

/**
 * グランドピアノのサンプル（強さ5段 × 約60音 = 約300個、合わせて約30MB）のうち、
 * 譜面の音を鳴らすのに使うものの元の音高。各音に一番近いサンプルを選ぶ（smplr が音域を分けるのと同じ）
 */
function pianoRoots(need: Need): number[] {
  const roots = new Set<number>();
  for (const layer of LAYERS) {
    const [lo, hi] = layer.vel_range as number[];
    if (hi < need.vel[0] || lo > need.vel[1]) continue;
    const pitches = layer.samples.map((s) => Number(s[0]));
    for (const n of need.notes) {
      let best = Infinity;
      for (const p of pitches) best = Math.min(best, Math.abs(p - n));
      // 真ん中の音はどちらのサンプルになるか決まらないので、両方取る
      for (const p of pitches) if (Math.abs(p - n) === best) roots.add(p);
    }
  }
  return [...roots].sort((a, b) => a - b);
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
  private instrumentSigs = new Map<string, string>(); // 楽器ごとに、取ってきた音の範囲（譜面が変わったら取り直す）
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
  /** 曲と曲の間など、すぐ次を鳴らすので AudioContext を止めないでおく */
  keepAwake = false;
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
    return this.neededSounds().some((s) => !this.loaded.has(s) || this.instrumentSigs.get(s) !== this.sig(s));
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

  /** その楽器（パートid|音色）で鳴らす音の範囲。ミュート中の段の音も含める（ミュートを外しても取り直さないで済む） */
  private need(key: string): Need {
    const notes = new Set<number>();
    let lo = 127;
    let hi = 0;
    for (const n of this.midiNotes) {
      if (typeof n.note !== 'number' || this.key(n.track) !== key) continue;
      notes.add(n.note);
      lo = Math.min(lo, n.vel);
      hi = Math.max(hi, n.vel);
    }
    if (!notes.size) return { notes: [], vel: [90, 90] };
    return { notes: [...notes].sort((a, b) => a - b), vel: [lo, hi] };
  }

  private sig(key: string, need = key.endsWith(`|${DRUMS}`) ? null : this.need(key)): string {
    return need ? `${need.notes.join(',')}/${need.vel.join('-')}` : '';
  }

  private instrument(key: string): Instrument {
    const [part, sound] = key.split('|');
    const need = sound === DRUMS ? null : this.need(key);
    const sig = this.sig(key, need);
    let inst = this.instruments.get(key);
    if (inst && this.instrumentSigs.get(key) === sig) return inst;
    if (inst) {
      // 譜面が変わって鳴らす音が増えた。取ってきたサンプルは loader が覚えているので、足りない分だけ取ってくる
      inst.dispose?.();
      this.loaded.delete(key);
    }
    const ctx = this.ctx!;
    const common = { loader: this.loader!, scheduler: this.scheduler!, destination: this.gain(part) };
    const progress = () => this.reportProgress();
    if (sound === PIANO)
      inst = SplendidGrandPiano(ctx, {
        ...common,
        onLoadProgress: progress,
        maxVoices: MAX_VOICES.piano,
        notesToLoad: { notes: pianoRoots(need!), velocityRange: need!.vel, fallback: 'nearest' },
      }) as unknown as Instrument;
    else if (sound === DRUMS)
      inst = DrumMachine(ctx, { ...common, instrument: 'LM-2', volume: 90, maxVoices: MAX_VOICES.drums }) as unknown as Instrument;
    else
      inst = Soundfont(ctx, {
        ...common,
        instrument: sound,
        volume: 95,
        maxVoices: MAX_VOICES.other,
        notesToLoad: { notes: need!.notes, fallback: 'nearest' },
      }) as unknown as Instrument;
    this.instruments.set(key, inst);
    this.instrumentSigs.set(key, sig);
    return inst;
  }

  /** 前の譜面でだけ使った楽器を手放す。曲を続けて開くと、展開したサンプルがメモリに溜まっていくため */
  releaseUnused() {
    const used = new Set(this.sounds.map((_, i) => this.key(i)));
    for (const [key, inst] of this.instruments) {
      if (used.has(key)) continue;
      inst.dispose?.();
      this.instruments.delete(key);
      this.instrumentSigs.delete(key);
      this.loaded.delete(key);
    }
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

  private createContext() {
    if (this.ctx) return;
    // 操作の前に作ると止まった状態（suspended）で始まるが、サンプルの展開（decodeAudioData）はできる
    this.ctx = new AudioContext({ latencyHint: 'playback' });
    this.loader = SampleLoader(this.ctx);
    this.scheduler = Scheduler(this.ctx, { lookaheadMs: DISPATCH_AHEAD_MS, intervalMs: 50 });
  }

  /** 使う音色を取ってきて展開する。取ってきている途中のものは、その終わりを待つ */
  private async loadSounds() {
    const sounds = this.neededSounds();
    await Promise.all(
      sounds.map(async (s) => {
        const inst = this.instrument(s);
        try {
          await inst.ready;
        } catch (e) {
          // 失敗した音色は次にもう一度取りにいく
          if (this.instruments.get(s) === inst) this.instruments.delete(s);
          throw e;
        }
        if (this.instruments.get(s) === inst) this.loaded.add(s);
      }),
    );
  }

  /**
   * 譜面を開いたときに呼ぶ。再生ボタンを押す前から、裏で楽器の音を取ってきて展開しておく。
   * 失敗しても何もしない（再生ボタンで取り直す）
   */
  preload() {
    if (!this.needsLoading()) return;
    this.createContext();
    this.loadSounds().catch(() => {});
  }

  /** 再生ボタンで呼ぶ（ブラウザは操作なしに音を出させない）。使う音色を取ってくる */
  async ensureAudio() {
    this.createContext();
    clearTimeout(this.suspendTimer);
    if (this.ctx!.state !== 'running') await this.ctx!.resume();
    const timer = window.setInterval(() => this.reportProgress(), 200);
    try {
      await this.loadSounds();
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
      if (!this.playing && !this.keepAwake && this.ctx?.state === 'running') this.ctx.suspend().catch(() => {});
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
