# ブラウザで回す確認（手動）

`site/scripts/` 直下の検査（`check-*.mjs`）は `npm run build` の先頭で走るが、ここにあるのは
**実際のページをヘッドレス Chromium で打鍵・測定する確認**で、ビルドには組み込んでいない。
CSS の寸法やスクロールの挙動は node のテストでは見えないので、画面まわりを直したら手で回す。

## 準備

`playwright-core` は `package.json` に入れていない（ビルドに要らないため）。どこか別の場所に入れて、
`PW_DIR` で指すか、そのディレクトリから実行する（ESM なので `NODE_PATH` は効かない）:

```bash
mkdir -p /tmp/pw && (cd /tmp/pw && npm i playwright-core)
PW_DIR=/tmp/pw node site/scripts/browser/check-hitaki-isuka.mjs
```

ブラウザ本体は Playwright のキャッシュ（`~/.cache/ms-playwright/chromium_headless_shell-*`）から探す。
別の場所なら `CHROME_PATH` で指定する。

## スクリプト

| | 見るもの |
|---|---|
| `check-hitaki-isuka.mjs [base]` | `/hitaki-isuka/`: 両配列の打鍵（子音が薄く出る・空きキーは無反応）、説明図とエディタが一画面に収まるか、読み込み中にページが勝手に動かないか |
| `check-scroll-flick.mjs [base]` | `/scroll-flick/`: 静止中のタップ、盤面が右へ動く間の押下 = 左フリック、下へ動く間 = 上フリック（盤面は 26 秒周期で勝手に動くので、動き出しを待って押す。実行に十数秒かかる） |
| `check-remote.mjs [base]` | `/remote/`: 受け手の QR の URL を送り手で開いてつながる・盤面のタップが受け手に入る・゛゜小が受け手の末尾に効く・変換と確定・**どちらを読み込み直してもつなぎ直せる**・**配列図**（薙刀式の単打 / 親指を押しながら（多指）/ 同時押し / 変換と確定、AZIK の待っている打鍵が受け手に見える）。2 ページを同じ機械で開くので、2 台の直結（mDNS 等）は見えない。既定の base は本番 |
| `check-phonics.mjs [base] [screenshot.png]` | `/phonics/`: 偽のゲームパッド（`navigator.getGamepads` の差し替え）で、音を打つ・候補の先頭・右スティック↓ の確定と 2 回目のピリオド・左スティックの候補送り・LT の Shift・バックスペース・数字・o + r・RT の単押しの ə・サジェスト（見た目・選んで確定・完全一致が無いときは確定しない）・カーソル移動と L3・案内図 |
| `relay-local.mjs [dist] [port]` | `check-remote.mjs` 用の Worker の代役（静的配信 + `/api/pair/<room>` の中継）。**workerd が 39 ビット環境で起動しない**ので置いた。`ws` が要る（`npm i ws` を `PW_DIR` に） |

`base` の既定は `http://localhost:4789`（`cd site && npm run build && npx vite preview --port 4789 --strictPort`）。
本番（`https://luffa-lang-labo.dev`）にも向けられる。

## 罠

- **プレビューを止めるときに `pkill -f "vite preview"` と書かない。** 同じコマンド行（コミットメッセージや
  PR 本文も含む）に `vite preview` の文字列があると、自分のシェルまで止まる。
  `kill $(pgrep -f 'vit[e] preview')` のように括弧でずらす
- **デプロイ直後は CDN が一部のファイルに古い応答を返すことがある。** URL に `?cb=` を付ける
  （スクリプトは付けている）。付けずに測ると、直したはずの挙動が再現して見える
- Playwright に「変換」「英数」キーは無い。`dispatchEvent(new KeyboardEvent("keydown", { code: "Lang2" }))` で送る。
  ラボでは Ctrl+Shift+; が英字モードへの切り替えまで届かない（原因は未調査）
