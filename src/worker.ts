// Verovio を UI スレッドから離して動かす。メッセージは {id, cmd, args} → {id, result | error}
import createVerovioModule from 'verovio/wasm';
import { VerovioToolkit } from 'verovio/esm';

let tk: VerovioToolkit | null = null;
const ready = createVerovioModule().then((M) => {
  tk = new VerovioToolkit(M);
});

type Cmd =
  | { cmd: 'load'; args: { xml: string; options: Record<string, unknown> } }
  | { cmd: 'layout'; args: { options: Record<string, unknown> } }
  | { cmd: 'render'; args: { page: number } }
  | { cmd: 'midi'; args: Record<string, never> }
  | { cmd: 'timemap'; args: Record<string, never> }
  | { cmd: 'pageOf'; args: { id: string } }
  | { cmd: 'timeOf'; args: { id: string } };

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
    }
    (self as unknown as Worker).postMessage({ id, result });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String((err as Error)?.message ?? err) });
  }
};
