// worker を Promise で呼ぶ薄い窓口
let seq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
worker.onmessage = (e) => {
  const p = pending.get(e.data.id);
  if (!p) return;
  pending.delete(e.data.id);
  if (e.data.error) p.reject(new Error(e.data.error));
  else p.resolve(e.data.result);
};

function call<T>(cmd: string, args: object = {}): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, cmd, args });
  });
}

export interface TimemapEntry {
  tstamp: number;
  qstamp: number;
  on?: string[];
  off?: string[];
  measureOn?: string;
  tempo?: number;
}

export const engine = {
  load: (xml: string, options: object) => call<number>('load', { xml, options }),
  layout: (options: object) => call<number>('layout', { options }),
  render: (page: number) => call<string>('render', { page }),
  midi: () => call<string>('midi'),
  timemap: () => call<TimemapEntry[]>('timemap'),
  pageOf: (id: string) => call<number>('pageOf', { id }),
  timeOf: (id: string) => call<number>('timeOf', { id }),
  drums: (xml: string) => call<{ q: number; loc: number; x: boolean }[]>('drums', { xml }),
};
