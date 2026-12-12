// Verovio が書き出す MIDI をピアノの音で鳴らす。トラックは譜表の順に並ぶ
import { Midi } from '@tonejs/midi';
import { SplendidGrandPiano } from 'smplr';

interface N {
  time: number; // 秒（原曲のテンポ）
  dur: number;
  midi: number;
  vel: number;
  track: number;
}

const LOOKAHEAD = 1.0; // 秒（譜面上の時間）

export class Player {
  private ctx: AudioContext | null = null;
  private piano: ReturnType<typeof SplendidGrandPiano> | null = null;
  private notes: N[] = [];
  private next = 0;
  private t0 = 0; // 再生を始めた AudioContext の時刻
  private from = 0; // 再生を始めた譜面上の位置（秒）
  private timer = 0;
  rate = 1;
  muted = new Set<number>(); // トラック番号
  playing = false;
  duration = 0;
  trackCount = 0;
  onLoadProgress?: (loaded: number, total: number) => void;

  setMidi(b64: string) {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const midi = new Midi(bin);
    this.trackCount = midi.tracks.length;
    this.notes = midi.tracks
      .flatMap((t, track) =>
        t.notes.map((n) => ({ time: n.time, dur: n.duration, midi: n.midi, vel: Math.round(n.velocity * 127), track })),
      )
      .sort((a, b) => a.time - b.time);
    this.duration = midi.duration;
  }

  /** 最初の再生ボタンで呼ぶ（ブラウザは操作なしに音を出させない） */
  async ensureAudio() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'playback' });
      this.piano = SplendidGrandPiano(this.ctx, {
        onLoadProgress: ({ loaded, total }: { loaded: number; total: number }) => this.onLoadProgress?.(loaded, total),
      });
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
    await this.piano!.ready;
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
  }

  /** テンポやミュートを変えたら、いまの位置から鳴らし直す */
  async restart() {
    if (this.playing) await this.play(this.positionMs());
  }

  private stopSound() {
    this.playing = false;
    clearInterval(this.timer);
    this.piano?.stop();
  }

  private schedule() {
    const until = this.positionMs() / 1000 + LOOKAHEAD * this.rate;
    while (this.next < this.notes.length && this.notes[this.next].time < until) {
      const n = this.notes[this.next++];
      if (this.muted.has(n.track)) continue;
      this.piano!.start({
        note: n.midi,
        velocity: n.vel,
        time: this.t0 + (n.time - this.from) / this.rate,
        duration: Math.max(0.05, n.dur / this.rate),
      });
    }
    if (this.next >= this.notes.length && this.positionMs() / 1000 > this.duration + 0.5) {
      this.stopSound();
      this.from = 0;
      this.onEnd?.();
    }
  }
  onEnd?: () => void;
}
