# touch-flick — 雑フリック入力の実験（Android）

画面を見ずにひらがなだけのフリックを「雑に」打ち、そのかな文を読み上げ音声にして
音声認識に聞かせれば、漢字かな交じり文に直してもらえるのでは、という実験。
精度より発想のデモが目的。

このフォルダの最初のアプリ（**雑フリック検証**）は、その一番あやしい所だけを確かめる。

> かな文 → 端末の読み上げ（TextToSpeech）で WAV を作る → 16kHz に変換 → 白色雑音を混ぜる
> → パイプで Android の音声認識（SpeechRecognizer）に渡す

スピーカーもマイクも使わない。音声は `RecognizerIntent.EXTRA_AUDIO_SOURCE`（Android 13 / API 33 〜）
で直接渡す。

## なぜ Web ではなく Android アプリか

Chrome の `SpeechRecognition.start(audioTrack)`（マイクの代わりに音声トラックを渡す）は
PC 版 Chrome 135〜 だけで、Android 版 Chrome は未対応（2026-12 時点、caniuse）。
Pixel で「音声を内部で受け渡す」には Android の API を直接使うしかない。

## 確かめたいこと

1. 認識エンジンが `EXTRA_AUDIO_SOURCE` の音声を本当に読むか。
   API の説明では「対応していない認識エンジンはマイクを開く」。
   - 読み上げた内容に近い文が返る → 音声入力が通っている
   - 「マイクに切り替わっていないか確かめる」は無音だけを渡す。その間に話した言葉が文字になれば
     マイクに切り替わっている。`NO_MATCH` や空なら渡した音声が使われている。
   - 音声を直接渡す場合も、Android は呼び出し側にマイク権限（RECORD_AUDIO）を求める
     （`RecognitionService` の権限チェック）。許可がないと即座に `INSUFFICIENT_PERMISSIONS` になるので、
     アプリは認識の前に許可を求める。
2. 「標準（通常は Google のクラウド認識）」と「端末内」のどちらで通るか。
3. ノイズ量（SNR）を変えると、雑なかな文の認識結果がどう変わるか。

## 使い方（Pixel）

1. GitHub の Actions →「touch-flick Android build」の最新の実行を開き、
   Artifacts の `touch-flick-probe-debug-apk` をダウンロードする（zip）。
2. zip を開いて中の `.apk` をタップしてインストールする（提供元不明のアプリの許可が要る）。
   - CI の実行ごとにデバッグ署名が変わるので、更新するときは一度アンインストールしてから入れる。
3. アプリ「雑フリック検証」を開き、かな文を選んで「認識する」。
   - 「いまのノイズで聴いてみる」で、認識に渡している音を耳で確かめられる（これだけはスピーカーを使う）。
   - 初回はマイクの許可を求められる（上記の理由。マイクで録音はしない）。
   - 「ノイズを変えて全段階で認識」で、ノイズなし〜 SNR -10 dB を順に認識し、最後に一覧を出す。
   - 端末内認識で日本語が使えないときは「日本語の対応を確認」「端末内モデルを入れる」。

## ビルド

Mac なしで GitHub Actions がビルドする（`.github/workflows/touch-flick-android.yml`、
`touch-flick/**` が変わったときだけ動く。サイトのデプロイとは無関係）。
手元でビルドする場合は Android SDK を入れて `./gradlew assembleDebug`。

最小 SDK 33 / target 35。依存は Android 標準 API と Kotlin 標準ライブラリだけ。
