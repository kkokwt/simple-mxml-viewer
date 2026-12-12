// Verovio を UI スレッドから離して動かす。メッセージは {id, cmd, args} → {id, result | error}
import createVerovioModule from 'verovio/wasm';
import { VerovioToolkit } from 'verovio/esm';

let tk: VerovioToolkit | null = null;
let drumTk: VerovioToolkit | null = null; // 打楽器のパートだけを読む別の toolkit
const ready = createVerovioModule().then((M) => {
  tk = new VerovioToolkit(M);
  drumTk = new VerovioToolkit(M);
});

type Cmd =
  | { cmd: 'load'; args: { xml: string; options: Record<string, unknown> } }
  | { cmd: 'layout'; args: { options: Record<string, unknown> } }
  | { cmd: 'render'; args: { page: number } }
  | { cmd: 'midi'; args: Record<string, never> }
  | { cmd: 'timemap'; args: Record<string, never> }
  | { cmd: 'pageOf'; args: { id: string } }
  | { cmd: 'timeOf'; args: { id: string } }
  | { cmd: 'drums'; args: { xml: string } };

self.onmessage = async (e: MessageEvent<{ id: number } & Cmd>) => {
  const { id } = e.data;
  try {
    await ready;
    const t = tk!;
    let result: unknown;
    switch (e.data.cmd) {
      case 'load': {
        t.setOptions(e.data.args.options);
        if (!t.loadData(e.data.args.xml)) throw new Error('譜面を読み込めませんでした');
        result = t.getPageCount();
        break;
      }
      case 'layout':
        t.setOptions(e.data.args.options);
        t.redoLayout();
        result = t.getPageCount();
        break;
      case 'render':
        result = t.renderToSVG(e.data.args.page);
        break;
      case 'midi':
        result = t.renderToMIDI();
        break;
      case 'timemap':
        result = t.renderToTimemap({ includeMeasures: true });
        break;
      case 'pageOf':
        result = t.getPageWithElement(e.data.args.id);
        break;
      case 'timeOf':
        result = t.getTimeForElement(e.data.args.id);
        break;
      case 'drums': {
        // Verovio の MIDI では打楽器の音高が 0 になるので、譜面上の位置（loc）と符頭を読んで返す。
        // 大きな総譜のままだと要素を探すのが遅いので、打楽器のパートだけの譜面で調べる。
        // 時刻は拍（qstamp）で返し、テンポは全体の譜面の対応表で秒に直す
        const d = drumTk!;
        d.setOptions({ breaks: 'none' });
        if (!d.loadData(e.data.args.xml)) throw new Error('打楽器のパートを読み込めませんでした');
        const hits: { q: number; loc: number; x: boolean }[] = [];
        for (const ev of d.renderToTimemap()) {
          for (const nid of ev.on ?? []) {
            const a = d.getElementAttr(nid) as Record<string, string>;
            if (a.loc === undefined) continue;
            hits.push({ q: ev.qstamp ?? 0, loc: Number(a.loc), x: a['head.shape'] === 'x' || a['head.shape'] === '+' });
          }
        }
        result = hits;
        break;
      }
    }
    (self as unknown as Worker).postMessage({ id, result });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String((err as Error)?.message ?? err) });
  }
};
