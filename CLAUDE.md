# simple-mxml-viewer

MusicXML をスマホ（Android の Chrome、PWA）で見て鳴らすビューワ。使い方と機能の説明は README.md にある。ここには書き写さない。

## どこに何があるか

- `src/main.ts`: 画面と操作の全部。`src/player.ts`: 音。`src/worker.ts`: Verovio（描画・MIDI）
- `src/shuffle.ts`: ランダム再生の曲順。`src/remote.ts`: 非公開リポジトリの譜面の読み込み。`src/store.ts`: 端末への保存
- `test/`: 画面に触らない処理のテスト（`node --test`）

## 終わったと言う前に

`npm run check` を実行し、テストの件数とビルドの結果の行を返事か PR に貼る。CI も同じものを実行する。落ちたら原因を直し、テストを消したり飛ばしたりしない。

## 気をつけること

- 公開リポジトリなので、譜面・音源・トークンを入れない
- main に入るとそのまま公開される
- 機能を変えたら README.md の「できること」も直す
- IndexedDB の `musicxml-viewer` は `src/sw.ts` も同じ版番号で開く。版を上げるときは両方を直す
