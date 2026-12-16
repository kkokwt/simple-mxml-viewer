// 非公開リポジトリ（既定は kkokwt/repo_pianoarrange）の scores/index.json に載った譜面を
// GitHub の API で読む。トークンは読み取り専用の物を端末の localStorage にだけ置く。
export interface RemoteConfig {
  repo: string;
  branch: string;
  token: string;
}

export interface RemoteScore {
  id: string;
  name: string;
  song: string;
  variant: string;
  kind: string;
  kindLabel: string;
  source: string;
  updated: string;
  path: string;
  size: number;
  sha256: string;
}

export interface RemoteIndex {
  updated: string;
  scores: RemoteScore[];
}

const KEY = 'remote-config';
const INDEX_KEY = 'remote-index';
export const DEFAULT_REMOTE: RemoteConfig = { repo: 'kkokwt/repo_pianoarrange', branch: 'main', token: '' };

export function loadConfig(): RemoteConfig {
  try {
    return { ...DEFAULT_REMOTE, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { ...DEFAULT_REMOTE };
  }
}

export function saveConfig(c: RemoteConfig) {
  localStorage.setItem(KEY, JSON.stringify(c));
}

/** 前に取った一覧（電波が無いときに出す） */
export function cachedIndex(): RemoteIndex | null {
  try {
    return JSON.parse(localStorage.getItem(INDEX_KEY) ?? 'null');
  } catch {
    return null;
  }
}

async function get(c: RemoteConfig, path: string): Promise<Response> {
  const url = `https://api.github.com/repos/${c.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(c.branch)}`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github.raw+json',
      Authorization: `Bearer ${c.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    if (res.status === 401) throw new Error('トークンが正しくないか、期限が切れています');
    if (res.status === 404) throw new Error('見つかりません（リポジトリ名・ブランチ・トークンの対象リポジトリを確かめてください）');
    if (res.status === 403) throw new Error('読む権限がありません（トークンの Contents を Read にしてください）');
    throw new Error(`読み込めませんでした（${res.status}）`);
  }
  return res;
}

export async function fetchIndex(c: RemoteConfig): Promise<RemoteIndex> {
  const idx = (await (await get(c, 'scores/index.json')).json()) as RemoteIndex;
  localStorage.setItem(INDEX_KEY, JSON.stringify(idx));
  return idx;
}

export async function fetchScore(c: RemoteConfig, s: RemoteScore): Promise<ArrayBuffer> {
  return (await get(c, s.path)).arrayBuffer();
}

/** 端末に保存するときの名前（同じ名前なら表示の設定を引き継ぐ） */
export function storedName(s: RemoteScore): string {
  return `${s.song}${s.variant ? ` (${s.variant})` : ''} ${s.kindLabel}.mxl`;
}
