# simple-mxml-viewer（譜面ビューワ・PWA）

MusicXML（ピアノ譜・パートごとの総譜）を、スマホ（Android）で見て、パートごとの楽器の音で鳴らすための Web アプリ。
ホーム画面に追加するとアプリとして動き、一度開けばオフラインでも使える。

公開先: https://kkokwt.github.io/simple-mxml-viewer/ （Android の Chrome で開き、メニューの「ホーム画面に追加」／「アプリをインストール」）

## できること

- 端末のファイル（.musicxml / .mxl）を開く。Android の「共有」からこのアプリに送っても開ける
- プロジェクトの譜面から選ぶ：非公開リポジトリ（既定は kkokwt/repo_pianoarrange）の `scores/index.json` に載った最新の譜面を曲ごとの一覧から開く。GitHub の Fine-grained token（そのリポジトリだけ、Contents を Read-only）を一度入れて使い、トークンは端末の中にだけ保存する。新しい版が出た譜面には「新しい版」と出る。一度開いた版は端末に残るので電波が無くても開ける
- 譜面の表示（Verovio で描画。日本語の練習番号も出る）、ピンチと ＋／− で拡大・縮小
- めくり方の切り替え：「縦」は縦スクロール、「ページ」は左右の端をタップしてめくる（矢印キー・PageDown のペダルも可）
- 再生：パートごとに楽譜の楽器の音（General MIDI の 128 種類とドラム）で鳴らし、鳴っている音符を赤くして画面が追いかける。テンポ 50〜150%
- 開始位置：譜面の小節をタップするか、「頭から」ボタンで小節番号・練習番号を選ぶ。⏮ と曲の終わりでここに戻る。ファイルごとに覚える
- パート：パートごとに表示／非表示、音のオン／オフ（ピアノは右手・左手を別に）、音色と音量（0〜150%）の変更。「ドラム以外をすべてピアノで鳴らす」もできる
- 最近開いたファイルの一覧（端末の中に保存し、外には送らない）。大きさ・めくり方・パートの設定もファイルごとに覚える
- 画面を消さない（☀ ボタン）

楽器の音は、初めて鳴らしたときに取ってきて、以後は端末に保存したものを使う。

- ピアノ: Splendid Grand Piano のサンプル（smpldsnds.github.io）
- ドラム: ドラムマシン LM-2 のサンプル（smpldsnds.github.io）。Verovio の MIDI では打楽器の音高が出ないので、音符の譜面上の位置と符頭（F4 キック、C5 スネア、E5 タム、G5×ハイハット、A5×シンバルなど）から決める
- その他の楽器: MusyngKite の soundfont（gleitz.github.io）

## 開発

```sh
npm install
npm run dev      # 開発用サーバ
npm run build    # dist/ に書き出す
npm run preview  # 書き出したものを確かめる（service worker も動く）
```

確認用に `?src=<同じサイト内のパス>` を付けると、そのファイルを開いた状態で起動する。

## 公開

`.github/workflows/pages.yml` が main への push で `dist/` を GitHub Pages に置く（Settings → Pages の Source は「GitHub Actions」）。プルリクエストではビルドだけ確かめる。
