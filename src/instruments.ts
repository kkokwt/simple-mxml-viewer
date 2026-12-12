// 音色の名前と、General MIDI の楽器番号・打楽器の対応

/** General MIDI の楽器番号（0〜127）→ smplr の Soundfont の名前 */
const GM_NAMES = [
  'acoustic_grand_piano', 'bright_acoustic_piano', 'electric_grand_piano', 'honkytonk_piano', 'electric_piano_1', 'electric_piano_2', 'harpsichord', 'clavinet',
  'celesta', 'glockenspiel', 'music_box', 'vibraphone', 'marimba', 'xylophone', 'tubular_bells', 'dulcimer',
  'drawbar_organ', 'percussive_organ', 'rock_organ', 'church_organ', 'reed_organ', 'accordion', 'harmonica', 'tango_accordion',
  'acoustic_guitar_nylon', 'acoustic_guitar_steel', 'electric_guitar_jazz', 'electric_guitar_clean', 'electric_guitar_muted', 'overdriven_guitar', 'distortion_guitar', 'guitar_harmonics',
  'acoustic_bass', 'electric_bass_finger', 'electric_bass_pick', 'fretless_bass', 'slap_bass_1', 'slap_bass_2', 'synth_bass_1', 'synth_bass_2',
  'violin', 'viola', 'cello', 'contrabass', 'tremolo_strings', 'pizzicato_strings', 'orchestral_harp', 'timpani',
  'string_ensemble_1', 'string_ensemble_2', 'synth_strings_1', 'synth_strings_2', 'choir_aahs', 'voice_oohs', 'synth_choir', 'orchestra_hit',
  'trumpet', 'trombone', 'tuba', 'muted_trumpet', 'french_horn', 'brass_section', 'synth_brass_1', 'synth_brass_2',
  'soprano_sax', 'alto_sax', 'tenor_sax', 'baritone_sax', 'oboe', 'english_horn', 'bassoon', 'clarinet',
  'piccolo', 'flute', 'recorder', 'pan_flute', 'blown_bottle', 'shakuhachi', 'whistle', 'ocarina',
  'lead_1_square', 'lead_2_sawtooth', 'lead_3_calliope', 'lead_4_chiff', 'lead_5_charang', 'lead_6_voice', 'lead_7_fifths', 'lead_8_bass__lead',
  'pad_1_new_age', 'pad_2_warm', 'pad_3_polysynth', 'pad_4_choir', 'pad_5_bowed', 'pad_6_metallic', 'pad_7_halo', 'pad_8_sweep',
  'fx_1_rain', 'fx_2_soundtrack', 'fx_3_crystal', 'fx_4_atmosphere', 'fx_5_brightness', 'fx_6_goblins', 'fx_7_echoes', 'fx_8_scifi',
  'sitar', 'banjo', 'shamisen', 'koto', 'kalimba', 'bagpipe', 'fiddle', 'shanai',
  'tinkle_bell', 'agogo', 'steel_drums', 'woodblock', 'taiko_drum', 'melodic_tom', 'synth_drum', 'reverse_cymbal',
  'guitar_fret_noise', 'breath_noise', 'seashore', 'bird_tweet', 'telephone_ring', 'helicopter', 'applause', 'gunshot',
];

export const PIANO = 'piano'; // サンプルのグランドピアノ（Splendid Grand Piano）
export const DRUMS = 'drums'; // ドラムマシン LM-2 のサンプル
export const AUTO = 'auto';

/** パート画面の上の方に出す、よく使う音色 */
export const COMMON: [string, string][] = [
  [PIANO, 'ピアノ'],
  ['electric_piano_1', 'エレクトリックピアノ'],
  ['drawbar_organ', 'オルガン'],
  ['acoustic_guitar_steel', 'アコースティックギター'],
  ['electric_guitar_clean', 'エレキギター（クリーン）'],
  ['overdriven_guitar', 'エレキギター（歪み）'],
  ['electric_bass_finger', 'ベース'],
  ['string_ensemble_1', 'ストリングス'],
  ['violin', 'バイオリン'],
  ['cello', 'チェロ'],
  ['choir_aahs', '合唱'],
  ['flute', 'フルート'],
  ['alto_sax', 'サックス'],
  ['trumpet', 'トランペット'],
  ['brass_section', 'ブラス'],
  ['lead_2_sawtooth', 'シンセリード'],
  ['pad_2_warm', 'シンセパッド'],
  ['marimba', 'マリンバ'],
  [DRUMS, 'ドラム'],
];

export const GM_LIST = GM_NAMES;

/** 楽譜に書かれた楽器番号から音色を選ぶ */
export function soundForProgram(program: number): string {
  if (program <= 1) return PIANO;
  return GM_NAMES[program] ?? PIANO;
}

export function label(sound: string): string {
  const c = COMMON.find(([k]) => k === sound);
  if (c) return c[1];
  return sound.replace(/_/g, ' ');
}

/**
 * 打楽器の音符の位置（譜線の一番下を 0 とした loc）と符頭から、LM-2 のサンプルを選ぶ。
 * 一般的なドラム譜の書き方に合わせる（F4 キック、C5 スネア、E5 タム、G5×ハイハット、A5×シンバル）
 */
export function drumSample(loc: number, x: boolean): string {
  if (x) {
    if (loc <= -1) return 'hhclosed-short';
    if (loc <= 7) return 'ride';
    if (loc === 8) return 'ride';
    if (loc === 9) return 'hhclosed';
    return 'crash';
  }
  if (loc <= 1) return 'kick';
  if (loc === 2) return 'tom-ll';
  if (loc === 3) return 'tom-l';
  if (loc <= 5) return 'snare-m';
  if (loc === 6) return 'tom-m';
  if (loc === 7) return 'tom-h';
  return 'tom-hh';
}
