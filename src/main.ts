import './style.css';
import { engine, type TimemapEntry } from './engine';
import { Player } from './player';
import { mediaPaused, mediaPlaying, mediaPosition, setMediaTitle, setNextTrack, setupMediaSession } from './background';
import { onlyParts, parseParts, toXml, withoutParts, type PartInfo } from './score';
import { AUTO, COMMON, DRUMS, GM_LIST, PIANO, label, drumSample, soundForProgram } from './instruments';
import { KEEP_RECENT, shuffleStore, store, type FileSettings, type StoredFile } from './store';
import { cachedIndex, fetchIndex, fetchScore, loadConfig, saveConfig, storedName, type RemoteIndex, type RemoteScore } from './remote';
import * as shuffle from './shuffle';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const scoreEl = $('#score');
const pagesEl = $('#pages');

const MIN_SCALE = 15;
const MAX_SCALE = 120;
const DEFAULT_SETTINGS: FileSettings = { scale: 40, mode: 'scroll', hidden: [], muted: [], tempo: 100, sounds: {}, allPiano: false, v: 2 };

interface Current {
  file: StoredFile;
  parts: PartInfo[];
  settings: FileSettings;
  staffKeys: string[]; // MIDI のトラック順に並べた "パートid:譜表番号"
  item?: shuffle.ShuffleItem; // ランダム再生で開いた譜面。最近のファイルに入れず、設定もファイルごとには残さない
}

let cur: Current | null = null;
let pageCount = 0;
let pageW = 0;
let pageH = 0;
let generation = 0; // 段組みをやり直すたびに増やす。古い描画結果を捨てるため
const svgCache = new Map<number, string>();
let timemap: TimemapEntry[] = [];
let tmIndex = 0;
const active = new Set<string>(); // 再生中の音符の id
let startMs = 0; // 次に再生ボタンを押したときに始める位置（一時停止した所か、開始位置）
let startMeasure: string | null = null; // 開始位置の小節の id
interface MeasureInfo {
  id: string;
  ms: number;
  label: string; // 小節番号
  rehearsal?: string; // 練習番号
}
let measures: MeasureInfo[] = [];
let lastFollowed: string | null = null;

const player = new Player();

// ---------- 表示まわり ----------

function toast(msg: string, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout((toast as any).timer);
  (toast as any).timer = setTimeout(() => (t.hidden = true), ms);
}

function loading(msg: string | null) {
  $('#loading').hidden = msg === null;
  if (msg) $('#loading-msg').textContent = msg;
}

function verovioOptions() {
  const s = cur!.settings.scale;
  pageW = Math.floor(scoreEl.clientWidth);
  pageH = Math.floor(scoreEl.clientHeight) - (cur!.settings.mode === 'scroll' ? 16 : 0);
  return {
    scale: s,
    pageWidth: Math.max(100, Math.round((pageW * 100) / s)),
    pageHeight: Math.max(100, Math.round((pageH * 100) / s)),
    pageMarginLeft: 40,
    pageMarginRight: 40,
    pageMarginTop: 40,
    pageMarginBottom: 40,
    adjustPageHeight: false,
    breaks: 'auto',
    footer: 'none',
    header: 'auto',
    svgViewBox: false,
  };
}

let observer: IntersectionObserver | null = null;

function buildPages() {
  observer?.disconnect();
  pagesEl.innerHTML = '';
  svgCache.clear();
  const gen = ++generation;
  observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) renderPage(Number((e.target as HTMLElement).dataset.page), gen);
    },
    { root: scoreEl, rootMargin: '100% 100%' },
  );
  for (let p = 1; p <= pageCount; p++) {
    const div = document.createElement('div');
    div.className = 'page';
    div.dataset.page = String(p);
    div.style.width = `${pageW}px`;
    div.style.height = `${pageH}px`;
    div.innerHTML = `<div class="placeholder">${p} / ${pageCount}</div>`;
    pagesEl.appendChild(div);
    observer.observe(div);
  }
}

async function renderPage(p: number, gen: number) {
  if (svgCache.has(p) || gen !== generation) return;
  svgCache.set(p, '');
  const svg = await engine.render(p);
  if (gen !== generation) return;
  svgCache.set(p, svg);
  const div = pagesEl.querySelector<HTMLElement>(`.page[data-page="${p}"]`);
  if (!div) return;
  div.innerHTML = svg + `<div class="page-no">${p} / ${pageCount}</div>`;
  for (const id of active) document.getElementById(id)?.classList.add('playing');
  if (startMeasure) document.getElementById(startMeasure)?.classList.add('start-mark');
}

function currentPage(): number {
  if (!pageCount) return 1;
  if (cur?.settings.mode === 'page') return Math.min(pageCount, Math.round(scoreEl.scrollLeft / pageW) + 1);
  const gap = 8;
  return Math.min(pageCount, Math.floor((scoreEl.scrollTop + scoreEl.clientHeight / 3) / (pageH + gap)) + 1);
}

function goToPage(p: number, smooth = true) {
  p = Math.max(1, Math.min(pageCount, p));
  const div = pagesEl.querySelector<HTMLElement>(`.page[data-page="${p}"]`);
  if (!div) return;
  const behavior: ScrollBehavior = smooth ? 'smooth' : 'auto';
  if (cur?.settings.mode === 'page') scoreEl.scrollTo({ left: div.offsetLeft, behavior });
  else scoreEl.scrollTo({ top: div.offsetTop - 8, behavior });
}

/** 大きさ・向き・めくり方を変えたあと、だいたい同じ所を出したまま段組みをやり直す */
async function relayout() {
  if (!cur) return;
  const frac = pageCount > 1 ? (currentPage() - 1) / (pageCount - 1) : 0;
  loading('段組みを計算中');
  try {
    pageCount = await engine.layout(verovioOptions());
    timemap = await engine.timemap();
    buildPages();
    requestAnimationFrame(() => goToPage(Math.round(frac * (pageCount - 1)) + 1, false));
  } finally {
    loading(null);
  }
}

// ---------- ファイル ----------

async function openBuffer(name: string, buf: ArrayBuffer, remote?: StoredFile['remote']) {
  let xml: string;
  try {
    xml = toXml(buf);
  } catch (e) {
    toast(String((e as Error).message));
    return;
  }
  if (!/<score-(partwise|timewise)/.test(xml.slice(0, 5000))) {
    toast('MusicXML のファイルではないようです');
    return;
  }
  const prev = await store.get(name);
  const file: StoredFile = { name, xml, size: buf.byteLength, openedAt: Date.now(), settings: prev?.settings, remote };
  await store.put(file);
  await store.prune();
  await show(file);
}

/** item: ランダム再生で開くとき。読めたかどうかを返す */
async function show(file: StoredFile, item?: shuffle.ShuffleItem): Promise<boolean> {
  if (!item) {
    endShuffle(); // 自分で選んだ譜面を開いたら、ランダム再生は終わり（続きは覚えている）
    closeSheets();
  }
  stop(true, !!item);
  const parts = parseParts(file.xml);
  const settings: FileSettings = { ...DEFAULT_SETTINGS, ...(file.settings ?? {}) };
  // 開始位置は前に開いたときのものを持ち越さず、いつも曲の頭から始める
  delete settings.start;
  if (file.settings && !file.settings.v) {
    // 前の版はドラムをピアノで鳴らすしかなく、最初から消していた。ドラムの音が使えるようになったので戻す
    const perc = new Set(parts.filter((p) => p.percussion).map((p) => p.id));
    settings.muted = settings.muted.filter((k) => !perc.has(k.split(':')[0]));
    settings.v = 2;
  }
  if (item) Object.assign(settings, loadView());
  cur = { file, parts, settings, staffKeys: [], item };
  if (item) applyShuffleVocal(cur);
  $('#title').textContent = file.name.replace(/\.(musicxml|mxl|xml)$/i, '');
  document.title = $('#title').textContent!;
  setMediaTitle(document.title);
  $('#empty').hidden = true;
  applyModeClass();
  ($('#tempo') as HTMLInputElement).value = String(settings.tempo);
  $('#tempo-val').textContent = `${settings.tempo}%`;
  player.rate = settings.tempo / 100;
  const ok = await loadScore();
  updateCueButton();
  goToPage(1, false);
  if (!item) saveSettings();
  if (wakeWanted) requestWake();
  return ok;
}

/** 非表示のパートを除いた譜面を Verovio に読ませ、MIDI と時間の対応表を作り直す */
async function loadScore(): Promise<boolean> {
  const c = cur!;
  const hidden = new Set(c.settings.hidden);
  loading('譜面を読み込み中');
  try {
    pageCount = await engine.load(withoutParts(c.file.xml, hidden), verovioOptions());
    loading('再生の準備中');
    const [midi, tm] = await Promise.all([engine.midi(), engine.timemap()]);
    player.setMidi(midi);
    timemap = tm;
    c.staffKeys = c.parts.filter((p) => !hidden.has(p.id)).flatMap((p) => range(p.staves).map((s) => `${p.id}:${s}`));
    if (player.trackCount !== c.staffKeys.length) {
      console.warn('MIDI のトラック数と譜表の数が合いません', player.trackCount, c.staffKeys.length);
    }
    // 打楽器のパートは、譜面上の位置からドラムの音を決める
    const perc = c.parts.filter((p) => p.percussion && !hidden.has(p.id));
    if (perc.length) {
      const hits = await engine.drums(onlyParts(c.file.xml, c.parts, new Set(perc.map((p) => p.id))));
      player.setDrums(
        hits.map((h) => ({ time: qToMs(h.q), sample: drumSample(h.loc, h.x) })),
        c.staffKeys.indexOf(`${perc[0].id}:1`),
      );
    }
    applyMute();
    applySounds();
    player.releaseUnused();
    measures = buildMeasures(c.file.xml, c.parts.find((p) => !hidden.has(p.id))?.id);
    startMeasure = null;
    const cue = c.settings.start != null ? measures[c.settings.start] : undefined;
    startMs = cue?.ms ?? 0;
    startMeasure = cue?.id ?? null;
    buildPages();
    // 再生ボタンを押す前から、裏で楽器の音を取ってきておく
    player.preload();
    return true;
  } catch (e) {
    toast(String((e as Error).message));
    return false;
  } finally {
    loading(null);
  }
}

function range(n: number) {
  return Array.from({ length: n }, (_, i) => i + 1);
}

let saveTimer = 0;
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    if (!cur) return;
    if (cur.item) {
      saveView(cur.settings);
      return;
    }
    const { start: _start, ...settings } = cur.settings; // 開始位置は端末に残さない
    store.put({ ...cur.file, settings });
  }, 500);
}

async function refreshRecent() {
  const list = await store.list();
  for (const ul of [$('#recent'), $('#recent-empty')]) {
    ul.innerHTML = '';
    for (const f of list.slice(0, KEEP_RECENT)) {
      const li = document.createElement('li');
      li.className = 'recent-item';
      const d = new Date(f.openedAt);
      li.innerHTML = `<button class="name"></button><button class="icon del" aria-label="一覧から消す">🗑</button>`;
      const nameBtn = li.querySelector<HTMLButtonElement>('.name')!;
      nameBtn.textContent = f.name;
      const small = document.createElement('small');
      small.textContent = `${d.toLocaleDateString('ja-JP')} ${d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} ・ ${(f.size / 1024 / 1024).toFixed(1)}MB`;
      nameBtn.appendChild(small);
      nameBtn.onclick = async () => {
        const full = await store.get(f.name);
        if (full) {
          full.openedAt = Date.now();
          await store.put(full);
          await show(full);
        }
      };
      li.querySelector<HTMLButtonElement>('.del')!.onclick = async () => {
        if (!confirm(`「${f.name}」を一覧から消しますか？（端末の元のファイルは消えません）`)) return;
        await store.remove(f.name);
        refreshRecent();
      };
      ul.appendChild(li);
    }
  }
}

// ---------- プロジェクトの譜面（非公開リポジトリから） ----------

function fmtDate(iso: string) {
  const d = new Date(iso);
  return `${d.toLocaleDateString('ja-JP')} ${d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`;
}

// 一覧の並べ方と絞り込み。並べ方は端末に覚える
const SORT_KEY = 'remote-sort';
let remoteIdx: RemoteIndex | null = null;
let remoteQuery = '';
let remoteOnlyNew = false;
let remoteRender = 0;
let remoteSort: 'updated' | 'name' = localStorage.getItem(SORT_KEY) === 'name' ? 'name' : 'updated';

/** 探すときの表記ゆれをならす（全角半角・大文字小文字・ひらがなカタカナ・記号と空白） */
function normalize(t: string) {
  return t
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

function shortDate(iso: string) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

const collator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });

async function renderRemoteList(idx: RemoteIndex | null, note?: string) {
  if (note !== undefined) $('#remote-status').textContent = note;
  remoteIdx = idx;
  const ul = $('#remote-list');
  $('#remote-tools').hidden = !idx;
  const token = ++remoteRender;
  const stored = idx ? new Map((await store.list()).map((f) => [f.name, f])) : new Map<string, StoredFile>();
  if (token !== remoteRender) return; // 文字を打つ間に次の描き直しが始まった
  ul.innerHTML = '';
  if (!idx) return;
  const isNew = (s: RemoteScore) => {
    const prev = stored.get(storedName(s));
    return !!prev && prev.remote?.sha256 !== s.sha256;
  };
  // 曲ごとに1行にまとめ、版（通常・Off Vocal）ごとにピアノ譜・総譜のボタンを並べる
  const songs = new Map<string, RemoteScore[]>();
  for (const s of idx.scores) {
    if (!songs.has(s.song)) songs.set(s.song, []);
    songs.get(s.song)!.push(s);
  }
  const latest = (list: RemoteScore[]) => list.reduce((m, s) => (s.updated > m ? s.updated : m), '');
  let entries = [...songs];
  const newCount = entries.filter(([, list]) => list.some(isNew)).length;
  const onlyNew = $('#remote-only-new') as HTMLButtonElement;
  onlyNew.hidden = newCount === 0;
  onlyNew.textContent = `新しい版 ${newCount}`;
  if (newCount === 0) remoteOnlyNew = false;
  onlyNew.classList.toggle('on', remoteOnlyNew);
  for (const b of document.querySelectorAll<HTMLButtonElement>('#remote-sort button')) b.classList.toggle('on', b.dataset.sort === remoteSort);

  const q = normalize(remoteQuery);
  if (q) entries = entries.filter(([song, list]) => normalize(song).includes(q) || list.some((s) => normalize(s.name).includes(q)));
  if (remoteOnlyNew) entries = entries.filter(([, list]) => list.some(isNew));
  if (remoteSort === 'name') entries.sort((a, b) => collator.compare(a[0], b[0]));
  else entries.sort((a, b) => latest(b[1]).localeCompare(latest(a[1])) || collator.compare(a[0], b[0]));

  if (!entries.length) {
    const li = document.createElement('li');
    li.className = 'hint remote-none';
    li.textContent = q ? `「${remoteQuery}」に合う曲はありません` : '該当する曲はありません';
    ul.appendChild(li);
  }
  const kindOrder = (s: RemoteScore) => (s.kind === 'piano' ? 0 : 1);
  for (const [song, list] of entries) {
    const li = document.createElement('li');
    li.className = 'song';
    const head = document.createElement('div');
    head.className = 'song-head';
    const title = document.createElement('span');
    title.className = 'song-title';
    title.textContent = song;
    const date = document.createElement('small');
    date.textContent = shortDate(latest(list));
    head.append(title, date);
    li.appendChild(head);
    // 通常版とOff Vocalを1行に並べる（狭い画面では折り返す）
    const row = document.createElement('div');
    row.className = 'song-row';
    const variants = [...new Set(list.map((s) => s.variant))].sort((a, b) => (a ? 1 : 0) - (b ? 1 : 0));
    for (const v of variants) {
      const group = document.createElement('span');
      group.className = 'variant-group';
      if (v) {
        const label = document.createElement('span');
        label.className = 'variant';
        label.textContent = v;
        group.appendChild(label);
      }
      for (const s of list.filter((x) => x.variant === v).sort((a, b) => kindOrder(a) - kindOrder(b))) {
        const b = document.createElement('button');
        b.className = 'chip';
        b.textContent = s.kindLabel;
        const prev = stored.get(storedName(s));
        if (prev && prev.remote?.sha256 === s.sha256) b.classList.add('saved');
        if (isNew(s)) {
          b.classList.add('new');
          const badge = document.createElement('span');
          badge.className = 'badge';
          badge.textContent = '新';
          b.appendChild(badge);
        }
        b.title = `${fmtDate(s.updated)} 更新 ・ ${s.source.split('/').slice(-2, -1)[0] ?? ''}`;
        b.onclick = () => openRemote(s);
        group.appendChild(b);
      }
      row.appendChild(group);
    }
    li.appendChild(row);
    ul.appendChild(li);
  }
}

const remoteSearch = $('#remote-search') as HTMLInputElement;
remoteSearch.oninput = () => {
  remoteQuery = remoteSearch.value;
  renderRemoteList(remoteIdx);
};
for (const b of document.querySelectorAll<HTMLButtonElement>('#remote-sort button')) {
  b.onclick = () => {
    remoteSort = b.dataset.sort === 'name' ? 'name' : 'updated';
    localStorage.setItem(SORT_KEY, remoteSort);
    renderRemoteList(remoteIdx);
    $('#remote-list').scrollIntoView({ block: 'nearest' });
  };
}
$('#remote-only-new').onclick = () => {
  remoteOnlyNew = !remoteOnlyNew;
  renderRemoteList(remoteIdx);
};

async function openRemote(s: RemoteScore) {
  const name = storedName(s);
  const prev = await store.get(name);
  // 端末に同じ版があればそれを開く（電波が無くても開ける）
  if (prev && prev.remote?.sha256 === s.sha256) {
    prev.openedAt = Date.now();
    await store.put(prev);
    await show(prev);
    return;
  }
  loading('譜面を取り寄せ中');
  let buf: ArrayBuffer;
  try {
    buf = await fetchScore(loadConfig(), s);
  } catch (e) {
    loading(null);
    toast((e as Error).message, 4000);
    return;
  }
  loading(null);
  await openBuffer(name, buf, { id: s.id, sha256: s.sha256 });
}

async function reloadRemote() {
  const c = loadConfig();
  if (!c.token) {
    ($('#remote-settings') as HTMLDetailsElement).open = true;
    await renderRemoteList(cachedIndex(), 'はじめに、下の「読み込み先とトークン」でトークンを入れてください。');
    return;
  }
  await renderRemoteList(cachedIndex(), '一覧を読み込み中…');
  try {
    const idx = await fetchIndex(c);
    await renderRemoteList(idx, `${new Set(idx.scores.map((s) => s.song)).size} 曲（${fmtDate(idx.updated)} までの版）。青い枠は端末に保存済みで、電波が無くても開けます`);
  } catch (e) {
    const old = cachedIndex();
    await renderRemoteList(old, `${(e as Error).message}${old ? '。前に読んだ一覧を出しています' : ''}`);
  }
}

function openRemotePanel() {
  closeSheets();
  const c = loadConfig();
  ($('#remote-repo') as HTMLInputElement).value = c.repo;
  ($('#remote-branch') as HTMLInputElement).value = c.branch;
  ($('#remote-token') as HTMLInputElement).value = c.token;
  ($('#remote-settings') as HTMLDetailsElement).open = !c.token;
  $('#panel-remote').hidden = false;
  reloadRemote();
}

$('#btn-remote').onclick = openRemotePanel;
$('#btn-remote-empty').onclick = openRemotePanel;
$('#remote-reload').onclick = () => reloadRemote();
$('#remote-save').onclick = () => {
  saveConfig({
    repo: ($('#remote-repo') as HTMLInputElement).value.trim() || 'kkokwt/repo_pianoarrange',
    branch: ($('#remote-branch') as HTMLInputElement).value.trim() || 'main',
    token: ($('#remote-token') as HTMLInputElement).value.trim(),
  });
  ($('#remote-settings') as HTMLDetailsElement).open = false;
  reloadRemote();
};

// ---------- ランダム再生 ----------

const VIEW_KEY = 'shuffle-view';
/** 曲を送っても、大きさ・めくり方・テンポはそのまま引き継ぐ */
type View = Pick<FileSettings, 'scale' | 'mode' | 'tempo'>;
function loadView(): Partial<View> {
  try {
    return JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}
function saveView({ scale, mode, tempo }: View) {
  localStorage.setItem(VIEW_KEY, JSON.stringify({ scale, mode, tempo }));
}

let shuffleOpts = shuffle.loadOptions();
let shuffleState: shuffle.ShuffleState | null = null; // ランダム再生中だけ入る
let switching = false; // 次の曲を用意している間
let autoPlay = false; // 用意ができたら鳴らすか（用意の間に一時停止されたら鳴らさない）

const remoteById = (id: string) => cachedIndex()?.scores.find((s) => s.id === id);

function itemTitle(item: shuffle.ShuffleItem) {
  const s = remoteById(item.id);
  const kind = s?.kindLabel ?? '';
  return `${item.song}${s?.variant ? ` (${s.variant})` : ''} ${kind}${item.muteVocal ? '（歌なし）' : ''}`;
}

/**
 * 譜面の中身を、端末にあればそこから、無ければ取り寄せて返す。取り寄せた物は端末に残す。
 * localOnly: 取り寄せずに、端末にある物だけを使う
 */
async function shuffleBuffer(s: RemoteScore, localOnly = false): Promise<ArrayBuffer> {
  const saved = await shuffleStore.get(s.id).catch(() => undefined);
  if (saved?.sha256 === s.sha256) return saved.buf;
  try {
    if (localOnly) throw new Error('端末にありません');
    const buf = await fetchScore(loadConfig(), s);
    await shuffleStore.put({ id: s.id, sha256: s.sha256, buf }).catch(() => {});
    return buf;
  } catch (e) {
    if (saved) return saved.buf; // 新しい版を取れないときは、前の版を流す
    throw e;
  }
}

/** いまの曲の歌を、ランダム再生の設定に合わせる（歌なし・ピアノの音） */
function applyShuffleVocal(c: Current) {
  for (const p of c.parts.filter((x) => x.vocal)) {
    if (c.item?.muteVocal) c.settings.muted = [...new Set([...c.settings.muted, ...range(p.staves).map((s) => `${p.id}:${s}`)])];
    const own = c.file.settings?.sounds?.[p.id] ?? AUTO;
    c.settings.sounds = { ...(c.settings.sounds ?? {}), [p.id]: shuffleOpts.vocalPiano ? PIANO : own };
  }
}

function saveShufflePos() {
  if (!shuffleState || switching) return;
  shuffleState.posMs = player.playing ? player.positionMs() : startMs;
  shuffle.saveState(shuffleState);
}
window.setInterval(() => {
  if (player.playing) saveShufflePos();
}, 5000);
window.addEventListener('pagehide', saveShufflePos);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveShufflePos();
});

function updateShuffleBar() {
  const st = shuffleState;
  $('#shuffle-bar').hidden = !st;
  if (st) $('#shuffle-now').textContent = `🔀 ${st.index + 1}/${st.queue.length} ${itemTitle(st.queue[st.index])}`;
}

/**
 * いまの曲の中身を取る。電波が無くて取れないときは、残りの曲のうち端末にある物を先に流し、
 * 取れなかった曲は後ろに残す
 */
async function takeCurrent(st: shuffle.ShuffleState) {
  let error: Error | null = null;
  for (let i = st.index; i < st.queue.length; i++) {
    const item = st.queue[i];
    const score = remoteById(item.id);
    if (!score) continue; // 一覧から無くなった譜面
    try {
      const buf = await shuffleBuffer(score, !!error);
      const queue = [...st.queue];
      queue.splice(i, 1);
      queue.splice(st.index, 0, item);
      return { st: { ...st, queue, posMs: i === st.index ? st.posMs : 0 }, item, score, buf };
    } catch (e) {
      // fetch は電波が無いと TypeError を投げる
      error ??= e instanceof TypeError ? new Error('次の譜面を取り寄せられません。電波を確かめてください') : (e as Error);
    }
  }
  throw error ?? new Error('流せる譜面がありません');
}

/** st の曲を開いて鳴らす。読めない譜面は飛ばして次へ進む */
async function runShuffle(st: shuffle.ShuffleState) {
  if (switching) return;
  switching = true;
  autoPlay = true;
  player.keepAwake = true;
  mediaPlaying(); // ボタンを押した直後に呼ぶ（待ったあとではブラウザが再生させない）
  const old = shuffleState;
  shuffleState = st;
  setNextTrack(true);
  stop(true, true);
  let ok = false;
  try {
    updateShuffleBar();
    for (let tries = st.queue.length; tries > 0 && !ok; tries--) {
      loading('次の曲を準備中');
      const got = await takeCurrent(shuffleState);
      shuffleState = got.st;
      updateShuffleBar();
      const name = storedName(got.score);
      const settings = (await store.get(name).catch(() => undefined))?.settings;
      ok = await show({ name, xml: toXml(got.buf), size: got.buf.byteLength, openedAt: Date.now(), settings }, got.item).catch(() => false);
      if (!ok) shuffleState = shuffle.advance(shuffleState, cachedIndex()?.scores ?? [], shuffleOpts);
    }
    if (!ok) throw new Error('流せる譜面がありません');
    startMs = Math.min(shuffleState.posMs, player.duration * 1000);
    shuffle.saveState(shuffleState);
    prefetchShuffle();
    loading('楽器の音を準備中');
    await player.ensureAudio().catch(() => {}); // 失敗したら、下の play() がもう一度試して知らせる
  } catch (e) {
    ok = false;
    shuffleState = old;
    toast((e as Error).message, 4000);
  } finally {
    loading(null);
    switching = false;
    player.keepAwake = false;
    updateShuffleBar();
    if (!ok || !autoPlay) stop(false);
    if (!shuffleState) setNextTrack(false);
  }
  if (ok && autoPlay) await play();
}

let prefetching = false;
const prefetched = new Set<string>(); // 端末にあると分かった版（sha256）
/** 曲の間を短くし、途中で電波が切れても続くように、残りの曲を順に取り寄せておく（全曲でも数MB） */
async function prefetchShuffle() {
  if (prefetching) return;
  prefetching = true;
  try {
    while (shuffleState) {
      const rest = shuffleState.queue.slice(shuffleState.index + 1).map((i) => remoteById(i.id));
      const s = rest.find((x) => x && !prefetched.has(x.sha256));
      if (!s) break;
      await shuffleBuffer(s);
      prefetched.add(s.sha256);
    }
  } catch {
    /* 電波が無い。次の曲に移ったときにまた試す */
  } finally {
    prefetching = false;
  }
}

function shuffleNext() {
  if (shuffleState) runShuffle(shuffle.advance(shuffleState, cachedIndex()?.scores ?? [], shuffleOpts));
}

/** 曲の途中なら頭に戻り、頭の近くなら前の曲へ */
function shufflePrev() {
  if (!shuffleState || switching) return;
  const pos = player.playing ? player.positionMs() : startMs;
  if (pos > 3000 || shuffleState.index === 0) $('#btn-top').click();
  else runShuffle(shuffle.back(shuffleState));
}

/** 曲送りをやめる。続きは端末に残す */
function endShuffle() {
  if (!shuffleState) return;
  saveShufflePos();
  shuffleState = null;
  autoPlay = false;
  setNextTrack(false);
  updateShuffleBar();
}

function renderShufflePanel(note = '') {
  for (const i of document.querySelectorAll<HTMLInputElement>('#panel-shuffle [data-opt]')) {
    i.checked = shuffleOpts[i.dataset.opt as keyof shuffle.ShuffleOptions];
  }
  const count = shuffle.candidates(cachedIndex()?.scores ?? [], shuffleOpts).size;
  $('#shuffle-status').textContent = note || `${count} 曲から1曲ずつ流します。最近開いたファイルには入りません`;
  const start = $('#shuffle-start') as HTMLButtonElement;
  start.disabled = count === 0;
  const saved = shuffleState ? null : shuffle.loadState();
  start.textContent = shuffleState || saved ? '新しい順番ではじめる' : 'はじめる';
  const resume = $('#shuffle-resume');
  resume.hidden = !saved;
  if (saved) {
    const sec = Math.floor(saved.posMs / 1000);
    resume.textContent = `続きから（${saved.queue[saved.index].song} ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}）`;
  }
}

async function openShufflePanel() {
  closeSheets();
  $('#panel-shuffle').hidden = false;
  const c = loadConfig();
  if (!c.token) {
    renderShufflePanel(cachedIndex() ? '' : 'はじめに「プロジェクトの譜面から選ぶ」でトークンを入れてください。');
    return;
  }
  renderShufflePanel(cachedIndex() ? '' : '一覧を読み込み中…');
  try {
    await fetchIndex(c);
    syncShuffle();
    renderShufflePanel();
  } catch (e) {
    renderShufflePanel(cachedIndex() ? '' : (e as Error).message);
  }
}

/** 選び方や一覧が変わったら、流している周（止めているなら覚えている周）の残りを直す */
function syncShuffle() {
  const st = shuffleState ?? shuffle.loadState();
  const scores = cachedIndex()?.scores;
  if (!st || !scores || switching) return;
  const next = shuffle.sync(st, scores, shuffleOpts);
  if (shuffleState) shuffleState = next;
  shuffle.saveState(next);
  updateShuffleBar();
}

for (const input of document.querySelectorAll<HTMLInputElement>('#panel-shuffle [data-opt]')) {
  input.onchange = () => {
    const next = { ...shuffleOpts, [input.dataset.opt!]: input.checked };
    if (!(next.piano || next.parts) || !(next.vocal || next.noVocal)) {
      input.checked = true;
      toast('どちらか1つは選んでください');
      return;
    }
    shuffleOpts = next;
    shuffle.saveOptions(next);
    syncShuffle();
    if (input.dataset.opt === 'vocalPiano' && shuffleState && cur?.item) {
      applyShuffleVocal(cur);
      applySounds();
      restartPlayback();
    }
    renderShufflePanel();
  };
}
$('#btn-shuffle').onclick = openShufflePanel;
$('#btn-shuffle-empty').onclick = openShufflePanel;
$('#shuffle-now').onclick = openShufflePanel;
$('#shuffle-start').onclick = () => {
  closeSheets();
  runShuffle(shuffle.newRound(cachedIndex()?.scores ?? [], shuffleOpts, shuffleState?.queue[shuffleState.index].song));
};
$('#shuffle-resume').onclick = () => {
  const st = shuffle.loadState();
  closeSheets();
  if (st) runShuffle(st);
};
$('#shuffle-next').onclick = shuffleNext;
$('#shuffle-prev').onclick = shufflePrev;
$('#shuffle-end').onclick = () => {
  if (player.playing) play(); // 一時停止
  endShuffle();
  relayout(); // 帯が消えて譜面の高さが変わる
};

// ---------- パート ----------

/** 時間の対応表から小節の並びを作り、MusicXML から小節番号と練習番号を拾って付ける */
function buildMeasures(xml: string, partId?: string): MeasureInfo[] {
  const list: MeasureInfo[] = [];
  const seen = new Set<string>();
  for (const e of timemap) {
    if (e.measureOn && !seen.has(e.measureOn)) {
      seen.add(e.measureOn);
      list.push({ id: e.measureOn, ms: e.tstamp, label: String(list.length + 1) });
    }
  }
  if (!partId) return list;
  const start = xml.indexOf(`id="${partId}"`, Math.max(0, xml.indexOf('</part-list>')));
  if (start < 0) return list;
  const end = xml.indexOf('</part>', start);
  const body = xml.slice(start, end);
  const re = /<measure\s[^>]*?number="([^"]*)"[^>]*>([\s\S]*?)<\/measure>/g;
  let r: RegExpExecArray | null;
  let i = 0;
  while ((r = re.exec(body)) && i < list.length) {
    list[i].label = r[1];
    const reh = /<rehearsal[^>]*>([^<]*)<\/rehearsal>/.exec(r[2]);
    if (reh) list[i].rehearsal = reh[1].trim();
    i++;
  }
  return list;
}

/** 開始位置を小節の番号（measures の何番目か）で決める。null なら曲の頭 */
async function setCue(index: number | null, scroll = true) {
  if (!cur) return;
  const m = index != null ? measures[index] : undefined;
  cur.settings.start = m ? index! : undefined;
  setStartMeasure(m?.id ?? null);
  startMs = m?.ms ?? 0;
  updateCueButton();
  if (player.playing) {
    seekTimemap(startMs);
    lastFollowed = m?.id ?? null;
    await restartAt(startMs);
  } else if (scroll) {
    if (m) {
      const p = await engine.pageOf(m.id);
      if (p) goToPage(p);
    } else goToPage(1);
  }
}

async function restartAt(ms: number) {
  try {
    await player.play(ms);
    syncMedia();
    clearTimeout(loopTimer); // 飛んだ先の音符にすぐ色を付ける
    loop();
  } catch {
    stop(false);
    toast('楽器の音を取ってこられませんでした（初回はネットにつないでください）');
  }
}

function updateCueButton() {
  const m = cur?.settings.start != null ? measures[cur.settings.start] : undefined;
  $('#btn-cue').textContent = m ? `${m.rehearsal ?? ''}${m.rehearsal ? ' ' : ''}${m.label}小節〜` : '頭から';
}

function renderCuePanel() {
  const c = cur;
  if (!c) return;
  const input = $('#cue-measure') as HTMLInputElement;
  const m = c.settings.start != null ? measures[c.settings.start] : undefined;
  input.value = m?.label ?? '';
  input.placeholder = `1〜${measures.at(-1)?.label ?? ''}`;
  const ul = $('#cue-rehearsals');
  ul.innerHTML = '';
  measures.forEach((mm, i) => {
    if (!mm.rehearsal) return;
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'cue-item' + (c.settings.start === i ? ' on' : '');
    b.textContent = `${mm.rehearsal}（${mm.label}小節）`;
    b.onclick = () => {
      setCue(i);
      closeSheets();
    };
    li.appendChild(b);
    ul.appendChild(li);
  });
  $('#cue-rehearsal-head').hidden = ul.children.length === 0;
}

/** 拍の位置（四分音符いくつ目か）を、全体の譜面のテンポでミリ秒に直す */
function qToMs(q: number): number {
  let lo = 0;
  let hi = timemap.length - 1;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (timemap[mid].qstamp <= q) lo = mid;
    else hi = mid - 1;
  }
  const a = timemap[lo];
  const b = timemap[lo + 1];
  if (!b || b.qstamp === a.qstamp) return a.tstamp;
  return a.tstamp + ((q - a.qstamp) / (b.qstamp - a.qstamp)) * (b.tstamp - a.tstamp);
}

/** パートごとの音色を、MIDI のトラックごとに並べ直して再生側に渡す */
function applySounds() {
  const c = cur!;
  const byId = new Map(c.parts.map((p) => [p.id, p]));
  player.trackParts = c.staffKeys.map((k) => k.split(':')[0]);
  for (const p of c.parts) player.setVolume(p.id, c.settings.volumes?.[p.id] ?? 1);
  player.sounds = c.staffKeys.map((k, i) => {
    const part = byId.get(k.split(':')[0])!;
    if (part.percussion) return DRUMS;
    if (c.settings.allPiano) return PIANO;
    const chosen = c.settings.sounds?.[part.id];
    if (chosen && chosen !== AUTO) return chosen;
    return soundForProgram(player.programs[i] ?? 0);
  });
}

/** 楽譜に書かれた楽器から決まる音色（パート画面の「自動」の説明に使う） */
function autoSound(part: PartInfo): string {
  const i = cur!.staffKeys.indexOf(`${part.id}:1`);
  return i >= 0 ? soundForProgram(player.programs[i] ?? 0) : PIANO;
}

function applyMute() {
  const c = cur!;
  const muted = new Set(c.settings.muted);
  player.muted = new Set(c.staffKeys.flatMap((k, i) => (muted.has(k) ? [i] : [])));
}

function renderPartsPanel() {
  const ul = $('#parts');
  ul.innerHTML = '';
  if (!cur) return;
  const { parts, settings } = cur;
  const top = document.createElement('li');
  top.className = 'part';
  top.appendChild(
    checkbox('ドラム以外をすべてピアノで鳴らす', !!settings.allPiano, (on) => {
      settings.allPiano = on;
      applySounds();
      restartPlayback();
      saveSettings();
      renderPartsPanel();
    }),
  );
  ul.appendChild(top);
  for (const p of parts) {
    const li = document.createElement('li');
    li.className = 'part';
    const name = document.createElement('div');
    name.className = 'pname';
    name.textContent = p.name;
    li.appendChild(name);
    if (!p.percussion && !settings.allPiano) li.appendChild(soundSelect(p));
    li.appendChild(volumeSlider(p));

    const show = checkbox('表示', !settings.hidden.includes(p.id), async (on) => {
      settings.hidden = on ? settings.hidden.filter((h) => h !== p.id) : [...settings.hidden, p.id];
      if (settings.hidden.length === parts.length) {
        toast('すべてのパートは隠せません');
        settings.hidden = settings.hidden.filter((h) => h !== p.id);
        renderPartsPanel();
        return;
      }
      stop(true);
      await loadScore();
      saveSettings();
    });
    li.appendChild(show);

    for (const s of range(p.staves)) {
      const key = `${p.id}:${s}`;
      const label = p.staves === 1 ? '音' : p.staves === 2 ? (s === 1 ? '右手の音' : '左手の音') : `${s}段目の音`;
      li.appendChild(
        checkbox(label, !settings.muted.includes(key), (on) => {
          settings.muted = on ? settings.muted.filter((m) => m !== key) : [...settings.muted, key];
          applyMute();
          restartPlayback();
          saveSettings();
        }),
      );
    }
    ul.appendChild(li);
  }
}

function volumeSlider(p: PartInfo) {
  const wrap = document.createElement('label');
  wrap.className = 'volume';
  const input = document.createElement('input');
  input.type = 'range';
  input.min = '0';
  input.max = '150';
  input.step = '5';
  const v = Math.round((cur!.settings.volumes?.[p.id] ?? 1) * 100);
  input.value = String(v);
  const val = document.createElement('span');
  val.textContent = `${v}%`;
  input.oninput = () => {
    const c = cur!;
    const nv = Number(input.value) / 100;
    val.textContent = `${input.value}%`;
    c.settings.volumes = { ...(c.settings.volumes ?? {}), [p.id]: nv };
    player.setVolume(p.id, nv);
    saveSettings();
  };
  wrap.append('音量', input, val);
  return wrap;
}

function soundSelect(p: PartInfo) {
  const sel = document.createElement('select');
  sel.className = 'sound';
  const add = (parent: HTMLElement, value: string, text: string) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    parent.appendChild(o);
  };
  add(sel, AUTO, `自動（${label(autoSound(p))}）`);
  const common = document.createElement('optgroup');
  common.label = 'よく使う音色';
  for (const [k, t] of COMMON) if (k !== DRUMS) add(common, k, t);
  sel.appendChild(common);
  const all = document.createElement('optgroup');
  all.label = 'General MIDI の楽器';
  GM_LIST.forEach((k, i) => add(all, k, `${i + 1}. ${k.replace(/_/g, ' ')}`));
  sel.appendChild(all);
  sel.value = cur!.settings.sounds?.[p.id] ?? AUTO;
  sel.onchange = () => {
    const c = cur!;
    c.settings.sounds = { ...(c.settings.sounds ?? {}), [p.id]: sel.value };
    applySounds();
    restartPlayback();
    saveSettings();
  };
  return sel;
}

/** 再生中なら、変えた音色やミュートでいまの位置から鳴らし直す */
async function restartPlayback() {
  if (!player.playing) {
    player.preload(); // 止まっているときは、次の再生に備えて裏で取ってくる
    return;
  }
  try {
    if (player.needsLoading()) toast('楽器の音を取ってきています', 1500);
    await player.restart();
    syncMedia();
  } catch {
    stop(false);
    toast('楽器の音を取ってこられませんでした（初回はネットにつないでください）');
  }
}

function checkbox(text: string, checked: boolean, onChange: (on: boolean) => void) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.onchange = () => onChange(input.checked);
  label.append(input, text);
  return label;
}

// ---------- 再生 ----------

let loopTimer = 0;

function clearActive() {
  for (const id of active) document.getElementById(id)?.classList.remove('playing');
  active.clear();
}

function seekTimemap(ms: number) {
  clearActive();
  tmIndex = 0;
  while (tmIndex < timemap.length && timemap[tmIndex].tstamp < ms) tmIndex++;
}

async function play() {
  if (!cur) return;
  const btn = $('#btn-play');
  if (player.playing) {
    player.pause();
    startMs = player.positionMs();
    stopLoop();
    mediaPaused();
    syncMedia();
    saveShufflePos();
    return;
  }
  btn.classList.add('on');
  btn.textContent = '⏸';
  mediaPlaying(); // 楽器の音を待つ前に（押した直後でないとブラウザが再生させない）
  try {
    if (player.needsLoading()) loading('楽器の音を準備中');
    await player.ensureAudio();
  } catch (e) {
    toast('楽器の音を準備できませんでした（初回はネットにつないでください）');
    loading(null);
    stopLoop();
    mediaPaused();
    return;
  } finally {
    loading(null);
  }
  seekTimemap(startMs);
  lastFollowed = null;
  await player.play(startMs);
  syncMedia();
  loop();
}

function stopLoop() {
  clearTimeout(loopTimer);
  const btn = $('#btn-play');
  btn.classList.remove('on');
  btn.textContent = '▶';
}

/**
 * keepMedia: 続けて次の曲を鳴らすので、通知を「再生中」のままにしておく。
 * resetPos: 次の再生を開始位置（決めていなければ曲の頭）からにする
 */
function stop(resetPos: boolean, keepMedia = false) {
  player.pause();
  stopLoop();
  clearActive();
  if (resetPos) {
    const m = cur?.settings.start != null ? measures[cur.settings.start] : undefined;
    startMs = m?.ms ?? 0;
  }
  if (!keepMedia) mediaPaused();
  syncMedia();
}

/** ロック画面のシークバーを、いまの位置・テンポに合わせる */
function syncMedia() {
  if (cur) mediaPosition(player.playing ? player.positionMs() : startMs, player.duration, player.rate);
}

/** 譜面上の位置（ミリ秒）へ飛ぶ。止めているときは、次に再生する位置だけ変える */
async function seekTo(ms: number) {
  if (!cur) return;
  ms = Math.max(0, Math.min(ms, player.duration * 1000));
  startMs = ms;
  if (player.playing) {
    seekTimemap(ms);
    lastFollowed = null;
    await restartAt(ms);
  } else syncMedia();
}

// 通知・ロック画面・イヤホンのボタン
setupMediaSession({
  play: () => {
    if (switching) autoPlay = true;
    else if (!player.playing) play();
  },
  pause: () => {
    autoPlay = false;
    if (player.playing) play();
  },
  stop: () => {
    autoPlay = false;
    stop(false);
  },
  previous: () => {
    if (shuffleState) shufflePrev();
    else $('#btn-top').click();
  },
  next: () => shuffleNext(),
  seek: (ms) => seekTo(ms),
  skip: (d) => seekTo((player.playing ? player.positionMs() : startMs) + d),
  // 電話がかかってきたときなど。Web Audio は勝手には止まらないので、こちらも止める
  interrupted: () => {
    autoPlay = false;
    if (player.playing) play();
  },
});

player.onEnd = () => {
  if (shuffleState) {
    shuffleNext();
    return;
  }
  stop(true);
  if (wakeWanted && wakeLock) armWakeIdle(); // 曲が終わってから10分で画面が消えるようにする
};
player.onLoadProgress = (l, t) => {
  if (!$('#loading').hidden) $('#loading-msg').textContent = `楽器の音を準備中 ${l}/${t}`;
};

/** 再生中の音符の色付けと画面送り。毎フレームではなく、次の音符の時刻に合わせて起きる（電池のため） */
function loop() {
  // 画面が見えていないあいだは色付けも画面送りもしない（音は player が鳴らし続ける）。戻ったら追いつく
  if (document.hidden) {
    if (player.playing) loopTimer = window.setTimeout(loop, 1000);
    return;
  }
  const pos = player.positionMs();
  while (tmIndex < timemap.length && timemap[tmIndex].tstamp <= pos) {
    const e = timemap[tmIndex++];
    for (const id of e.off ?? []) {
      active.delete(id);
      document.getElementById(id)?.classList.remove('playing');
    }
    for (const id of e.on ?? []) {
      active.add(id);
      document.getElementById(id)?.classList.add('playing');
    }
    if (e.measureOn) follow(e.measureOn);
  }
  if (!player.playing) return;
  const next = timemap[tmIndex]?.tstamp;
  const wait = next == null ? 500 : (next - player.positionMs()) / player.rate;
  loopTimer = window.setTimeout(loop, Math.min(500, Math.max(8, wait)));
}

/** 再生中の小節が見えるように画面を動かす */
async function follow(measureId: string) {
  if (measureId === lastFollowed) return;
  lastFollowed = measureId;
  const el = document.getElementById(measureId);
  if (cur?.settings.mode === 'scroll' && el) {
    const r = el.getBoundingClientRect();
    const box = scoreEl.getBoundingClientRect();
    if (r.top < box.top || r.bottom > box.bottom - 20) {
      scoreEl.scrollTo({ top: scoreEl.scrollTop + (r.top - box.top) - box.height * 0.15, behavior: 'smooth' });
    }
    return;
  }
  const p = await engine.pageOf(measureId);
  if (p && p !== currentPage()) goToPage(p);
}

function setStartMeasure(id: string | null) {
  if (startMeasure) document.getElementById(startMeasure)?.classList.remove('start-mark');
  startMeasure = id;
  if (id) document.getElementById(id)?.classList.add('start-mark');
}

// ---------- 操作 ----------

function applyModeClass() {
  const mode = cur?.settings.mode ?? 'scroll';
  scoreEl.className = mode;
  $('#btn-mode').textContent = mode === 'scroll' ? '縦' : 'ページ';
}

function closeSheets() {
  $('#panel-files').hidden = true;
  $('#panel-parts').hidden = true;
  $('#panel-cue').hidden = true;
  $('#panel-remote').hidden = true;
  $('#panel-shuffle').hidden = true;
}

$('#btn-files').onclick = () => {
  const open = $('#panel-files').hidden;
  closeSheets();
  if (open) {
    refreshRecent();
    $('#panel-files').hidden = false;
  }
};
$('#btn-parts').onclick = () => {
  const open = $('#panel-parts').hidden;
  closeSheets();
  if (open && cur) {
    renderPartsPanel();
    $('#panel-parts').hidden = false;
  }
};
document.querySelectorAll<HTMLButtonElement>('.sheet .close').forEach((b) => (b.onclick = closeSheets));

const fileInput = $('#file-input') as HTMLInputElement;
$('#btn-open').onclick = () => fileInput.click();
$('#btn-open-empty').onclick = () => fileInput.click();
fileInput.onchange = async () => {
  const f = fileInput.files?.[0];
  fileInput.value = '';
  if (f) await openBuffer(f.name, await f.arrayBuffer());
};

$('#btn-play').onclick = () => play();
// 開始位置（決めていなければ曲の頭）に戻る
$('#btn-top').onclick = async () => {
  if (!cur) return;
  const wasPlaying = player.playing;
  stop(true);
  const m = cur.settings.start != null ? measures[cur.settings.start] : undefined;
  if (m) {
    const p = await engine.pageOf(m.id);
    if (p) goToPage(p);
  } else goToPage(1);
  if (wasPlaying) play();
};

$('#btn-cue').onclick = () => {
  const open = $('#panel-cue').hidden;
  closeSheets();
  if (open && cur) {
    renderCuePanel();
    $('#panel-cue').hidden = false;
  }
};
$('#cue-go').onclick = () => {
  const v = ($('#cue-measure') as HTMLInputElement).value.trim();
  if (!v) return;
  let i = measures.findIndex((m) => m.label === v);
  if (i < 0 && /^\d+$/.test(v)) i = Math.min(measures.length, Math.max(1, Number(v))) - 1;
  if (i < 0 || !measures[i]) {
    toast('その小節が見つかりません');
    return;
  }
  setCue(i);
  closeSheets();
};
($('#cue-measure') as HTMLInputElement).addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#cue-go').click();
});
$('#cue-clear').onclick = () => {
  setCue(null);
  closeSheets();
};

const tempo = $('#tempo') as HTMLInputElement;
tempo.oninput = () => ($('#tempo-val').textContent = `${tempo.value}%`);
tempo.onchange = () => {
  if (!cur) return;
  cur.settings.tempo = Number(tempo.value);
  player.rate = cur.settings.tempo / 100;
  restartPlayback();
  saveSettings();
};

function zoom(factor: number) {
  if (!cur) return;
  const next = Math.round(Math.max(MIN_SCALE, Math.min(MAX_SCALE, cur.settings.scale * factor)));
  if (next === cur.settings.scale) return;
  cur.settings.scale = next;
  saveSettings();
  relayout();
}
$('#btn-zoom-in').onclick = () => zoom(1.2);
$('#btn-zoom-out').onclick = () => zoom(1 / 1.2);

$('#btn-mode').onclick = async () => {
  if (!cur) return;
  cur.settings.mode = cur.settings.mode === 'scroll' ? 'page' : 'scroll';
  applyModeClass();
  saveSettings();
  await relayout();
};

// 譜面のタップ：ページモードの左右の端はめくり、それ以外は小節を選んで再生位置にする
scoreEl.addEventListener('click', async (e) => {
  if (!cur || pinch.active || Date.now() - pinch.endedAt < 300) return;
  const x = e.clientX / scoreEl.clientWidth;
  if (cur.settings.mode === 'page' && (x < 0.2 || x > 0.8)) {
    goToPage(currentPage() + (x < 0.2 ? -1 : 1));
    return;
  }
  const id = measureAt(e.target as Element, e.clientX, e.clientY);
  if (!id) return;
  const i = measures.findIndex((m) => m.id === id);
  if (i < 0) return;
  await setCue(i, false);
  if (!player.playing) toast(`${measures[i].label}小節から再生します`, 1200);
});

/** タップした所の小節を探す。音符の無い所（譜線の間）をタップしても、その小節の枠の中なら選ぶ */
function measureAt(target: Element, x: number, y: number): string | null {
  const direct = target.closest?.('g.measure');
  if (direct) return direct.id;
  const page = target.closest?.('.page');
  if (!page) return null;
  let best: string | null = null;
  let bestDy = Infinity;
  for (const m of page.querySelectorAll<SVGGElement>('g.measure')) {
    const r = m.getBoundingClientRect();
    if (x < r.left || x > r.right) continue;
    const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (dy < bestDy) {
      bestDy = dy;
      best = m.id;
    }
  }
  return bestDy < 60 ? best : null;
}

// ピンチで拡大・縮小。指を離したら新しい大きさで段組みし直す
const pinch = { active: false, startDist: 0, ratio: 1, endedAt: 0, pointers: new Map<number, PointerEvent>() };
function dist() {
  const [a, b] = [...pinch.pointers.values()];
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}
scoreEl.addEventListener('pointerdown', (e) => {
  pinch.pointers.set(e.pointerId, e);
  if (pinch.pointers.size === 2) {
    pinch.active = true;
    pinch.startDist = dist();
    pinch.ratio = 1;
  }
});
scoreEl.addEventListener('pointermove', (e) => {
  if (!pinch.pointers.has(e.pointerId)) return;
  pinch.pointers.set(e.pointerId, e);
  if (pinch.active && pinch.pointers.size === 2) {
    pinch.ratio = dist() / pinch.startDist;
    pagesEl.style.transformOrigin = `${scoreEl.scrollLeft + scoreEl.clientWidth / 2}px ${scoreEl.scrollTop + scoreEl.clientHeight / 2}px`;
    pagesEl.style.transform = `scale(${pinch.ratio})`;
  }
});
function pointerEnd(e: PointerEvent) {
  pinch.pointers.delete(e.pointerId);
  if (pinch.active && pinch.pointers.size < 2) {
    pinch.active = false;
    pinch.endedAt = Date.now();
    pagesEl.style.transform = '';
    if (Math.abs(pinch.ratio - 1) > 0.08) zoom(pinch.ratio);
  }
}
scoreEl.addEventListener('pointerup', pointerEnd);
scoreEl.addEventListener('pointercancel', pointerEnd);

// 画面の向きや大きさが変わったら段組みし直す
let resizeTimer = 0;
let lastSize = '';
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    const size = `${scoreEl.clientWidth}x${scoreEl.clientHeight}`;
    if (cur && size !== lastSize) {
      lastSize = size;
      relayout();
    }
  }, 300);
});

// ページモードでの物理キー（ページめくりペダルは矢印キーや PageDown を送るものが多い）
window.addEventListener('keydown', (e) => {
  if (!cur) return;
  if (['ArrowRight', 'PageDown', 'ArrowDown', ' '].includes(e.key)) {
    e.preventDefault();
    goToPage(currentPage() + 1);
  } else if (['ArrowLeft', 'PageUp', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    goToPage(currentPage() - 1);
  }
});

// ---------- 画面を消さない ----------

// 再生中はずっと、止めているときは最後の操作から WAKE_IDLE_MS のあいだだけ画面を点けておく（電池のため）
const WAKE_IDLE_MS = 10 * 60 * 1000;
let wakeWanted = localStorage.getItem('wake') !== 'off';
let wakeLock: WakeLockSentinel | null = null;
let wakeIdleTimer = 0;
async function requestWake() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && !wakeLock) {
      const lock = await navigator.wakeLock.request('screen');
      wakeLock = lock;
      lock.addEventListener('release', () => {
        if (wakeLock === lock) wakeLock = null;
      });
    }
    armWakeIdle();
  } catch {
    /* 電池残量が少ないときなどは断られる */
  }
  updateWakeBtn();
}
function armWakeIdle() {
  clearTimeout(wakeIdleTimer);
  wakeIdleTimer = window.setTimeout(() => {
    if (player.playing) return armWakeIdle();
    wakeLock?.release().catch(() => {});
    wakeLock = null;
  }, WAKE_IDLE_MS);
}
/** 画面を触ったら、消えていた画面の点けっぱなしを戻し、待ち時間を延ばす */
let lastWakeTouch = 0;
function wakeActivity() {
  if (!wakeWanted || !cur) return;
  const now = Date.now();
  if (wakeLock && now - lastWakeTouch < 10_000) return;
  lastWakeTouch = now;
  requestWake();
}
window.addEventListener('pointerdown', wakeActivity, { passive: true });
window.addEventListener('keydown', wakeActivity);
function updateWakeBtn() {
  $('#btn-wake').classList.toggle('on', wakeWanted);
}
$('#btn-wake').onclick = async () => {
  wakeWanted = !wakeWanted;
  localStorage.setItem('wake', wakeWanted ? 'on' : 'off');
  if (wakeWanted) await requestWake();
  else {
    clearTimeout(wakeIdleTimer);
    await wakeLock?.release();
    wakeLock = null;
  }
  updateWakeBtn();
  toast(wakeWanted ? '画面を消さないようにしました（再生中以外は、操作が10分ないと消えます）' : '画面は通常どおり消えます', 2500);
};
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (wakeWanted && cur) requestWake();
  if (player.playing) {
    // 裏にいたあいだに進んだ位置まで、色付けと画面の位置を合わせる
    seekTimemap(player.positionMs());
    lastFollowed = null;
    clearTimeout(loopTimer);
    loop();
  }
});
updateWakeBtn();

// ---------- 起動 ----------

async function boot() {
  await store.prune().catch(() => {});
  refreshRecent();
  // 共有メニューから送られてきたファイル
  const shared = await store.takeInbox().catch(() => []);
  if (shared.length) {
    history.replaceState(null, '', location.pathname);
    const f = shared[shared.length - 1];
    await openBuffer(f.name, await f.arrayBuffer());
    return;
  }
  // テスト・確認用: ?src=<同じサイトの URL> で開く
  const src = new URLSearchParams(location.search).get('src');
  if (src) {
    const res = await fetch(src);
    if (res.ok) await openBuffer(decodeURIComponent(src.split('/').pop()!), await res.arrayBuffer());
  }
}
boot();

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
