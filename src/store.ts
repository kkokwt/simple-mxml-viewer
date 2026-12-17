// 端末の中（IndexedDB）に開いたファイルと表示の設定を保存する
export interface FileSettings {
  scale: number;
  mode: 'scroll' | 'page';
  hidden: string[];
  muted: string[]; // "パートid:譜表番号"
  tempo: number;
  sounds?: Record<string, string>; // パートid → 音色（無いか 'auto' なら楽譜の楽器）
  allPiano?: boolean; // すべてピアノで鳴らす
  v?: number; // 設定の版。2 から打楽器を最初から鳴らす
  volumes?: Record<string, number>; // パートid → 音量（1 が元の大きさ）
  start?: number; // 開始位置の小節（何番目か、0 から）。開いている間だけ使い、端末には残さない
}

export interface StoredFile {
  name: string;
  xml: string;
  size: number;
  openedAt: number;
  settings?: FileSettings;
  remote?: { id: string; sha256: string }; // プロジェクトの譜面から開いたとき、どの版か
}

const DB = 'musicxml-viewer';
/** 端末に残す最近のファイルの数。これより古いものは開いたときに消す */
export const KEEP_RECENT = 5;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'name' });
      if (!db.objectStoreNames.contains('inbox')) db.createObjectStore('inbox', { autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => resolve(req.result);
        t.onerror = () => reject(t.error);
      }),
  );
}

export const store = {
  put: (f: StoredFile) => tx('files', 'readwrite', (s) => s.put(f)),
  get: (name: string) => tx<StoredFile | undefined>('files', 'readonly', (s) => s.get(name)),
  remove: (name: string) => tx('files', 'readwrite', (s) => s.delete(name)),
  async list(): Promise<Omit<StoredFile, 'xml'>[]> {
    const all = await tx<StoredFile[]>('files', 'readonly', (s) => s.getAll());
    return all
      .map(({ xml: _x, ...rest }) => rest)
      .sort((a, b) => b.openedAt - a.openedAt);
  },
  /** 新しい順に KEEP_RECENT 件だけ残し、残りを消す */
  async prune(): Promise<void> {
    const list = await store.list();
    for (const f of list.slice(KEEP_RECENT)) await store.remove(f.name);
  },
  /** 共有メニューから受け取ったファイル（service worker が inbox に入れる）を取り出す */
  async takeInbox(): Promise<File[]> {
    const files = await tx<File[]>('inbox', 'readonly', (s) => s.getAll());
    await tx('inbox', 'readwrite', (s) => s.clear());
    return files;
  },
};
