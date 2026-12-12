# simple-mxml-viewer（譜面ビューワ・PWA）

MusicXML（ピアノ譜・パートごとの総譜）を、スマホ（Android）で見て、ピアノの音で鳴らすための Web アプリ。
ホーム画面に追加するとアプリとして動き、一度開けばオフラインでも使える。

公開先: https://kkokwt.github.io/simple-mxml-viewer/ （Android の Chrome で開き、メニューの「ホーム画面に追加」／「アプリをインストール」）

## できること

- 端末のファイル（.musicxml / .mxl）を開く。Android の「共有」からこのアプリに送っても開ける
- 譜面の表示（Verovio で描画。日本語の練習番号も出る）、ピンチと ＋／− で拡大・縮小
- めくり方の切り替え：「縦」は縦スクロール、「ページ」は左右の端をタップしてめくる（矢印キー・PageDown のペダルも可）
- 再生：ピアノの音で鳴らし、鳴っている音符を赤くして画面が追いかける。小節をタップするとそこから再生。テンポ 50〜150%
- パート：パートごとに表示／非表示、音のオン／オフ（ピアノは右手・左手を別に）。ドラムは最初から音をオフ
- 最近開いたファイルの一覧（端末の中に保存し、外には送らない）。大きさ・めくり方・パートの設定もファイルごとに覚える
- 画面を消さない（☀ ボタン）

ピアノの音（Splendid Grand Piano のサンプル）は初めて再生したときに smpldsnds.github.io から取ってきて、以後は端末に保存したものを使う。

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
