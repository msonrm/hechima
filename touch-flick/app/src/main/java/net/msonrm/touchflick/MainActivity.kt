package net.msonrm.touchflick

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.text.InputType
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt
import kotlin.random.Random

/**
 * 雑フリック入力の検証アプリ。
 *
 * かな文 → 端末の読み上げ(TextToSpeech)で WAV を作る → 16kHz に変換 → ノイズを混ぜる
 * → パイプで Android の音声認識(SpeechRecognizer, EXTRA_AUDIO_SOURCE)に渡す。
 * スピーカーもマイクも使わない。
 */
class MainActivity : Activity() {

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()

    private var tts: TextToSpeech? = null
    private var ttsReady = false

    /** 読み上げで作った音声（16kHz モノラル、無音の前後余白なし）。 */
    private var clean: FloatArray? = null
    private var cleanText: String? = null
    private var cleanRate: Float? = null
    private var cleanMs: Long = 0

    private var recognizer: SpeechRecognizer? = null
    private var readEnd: ParcelFileDescriptor? = null
    private var timeout: Runnable? = null
    private var busy = false

    private lateinit var input: EditText
    private lateinit var engineGroup: RadioGroup
    private lateinit var noiseBar: SeekBar
    private lateinit var noiseLabel: TextView
    private lateinit var verbose: CheckBox
    private lateinit var status: TextView
    private lateinit var log: TextView
    private val actionButtons = mutableListOf<Button>()

    // ---- ノイズ量 -----------------------------------------------------------
    // SNR(dB)。null はノイズなし。値が小さいほどノイズが大きい。
    private val snrSteps: List<Int?> = listOf(null, 30, 25, 20, 15, 10, 5, 0, -5, -10)

    private fun snrLabel(snr: Int?) = if (snr == null) "ノイズなし" else "SNR ${snr} dB"

    // ---- 画面 -----------------------------------------------------------------

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(buildUi())
        status("読み上げエンジンを準備中…")
        tts = TextToSpeech(this) { code ->
            main.post { onTtsInit(code) }
        }
    }

    override fun onDestroy() {
        finishRecognition()
        tts?.shutdown()
        worker.shutdownNow()
        super.onDestroy()
    }

    private fun dp(v: Int) = TypedValue.applyDimension(
        TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics
    ).roundToInt()

    private fun buildUi(): View {
        val scroll = ScrollView(this)
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(24))
        }
        scroll.addView(col)
        // targetSdk 35 は全画面表示になるので、システムバーとキーボードの分だけ余白を足す
        scroll.setOnApplyWindowInsetsListener { v, insets ->
            val b = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime())
            v.setPadding(b.left, b.top, b.right, b.bottom)
            insets
        }

        fun heading(text: String) = TextView(this).apply {
            this.text = text
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTypeface(typeface, Typeface.BOLD)
            setPadding(0, dp(16), 0, dp(4))
        }.also { col.addView(it) }

        fun button(text: String, onClick: () -> Unit) = Button(this).apply {
            this.text = text
            isAllCaps = false
            setOnClickListener { onClick() }
        }

        col.addView(TextView(this).apply {
            text = "雑フリック検証"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
            setTypeface(typeface, Typeface.BOLD)
        })
        col.addView(TextView(this).apply {
            text = "かな文を読み上げ音声にし、ノイズを混ぜて、音声認識に直接渡します。スピーカーとマイクは使いません。"
            setPadding(0, dp(4), 0, 0)
        })

        heading("IMEとして使う")
        col.addView(TextView(this).apply {
            text = "キーボード「雑フリック」として、ほかのアプリでも使えます。" +
                "①マイクを許可 → ②設定で「雑フリック」をオン → ③キーボードを切り替え。" +
                "右下はタップで1字消す、長押しで確定（読み上げ→認識→一番の候補を入力）。" +
                "かながないときは、タップでアプリ側の1字削除、長押しで改行です。"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        })
        val imeRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        imeRow.addView(button("①マイク許可") {
            if (ensureMic { status("マイクを許可しました。") }) status("マイクは許可済みです。")
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        imeRow.addView(button("②設定を開く") {
            startActivity(Intent(Settings.ACTION_INPUT_METHOD_SETTINGS))
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        imeRow.addView(button("③切り替え") {
            getSystemService(InputMethodManager::class.java).showInputMethodPicker()
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        col.addView(imeRow)
        col.addView(EditText(this).apply {
            hint = "ここで試せます（ふつうのキーボード入力欄）"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            minLines = 2
        })

        heading("1. かな文")
        input = EditText(this).apply {
            setText("きょうわいいてんきですね")
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            minLines = 2
            // 下のフリック盤で打つので、端末のキーボードは出さない
            showSoftInputOnFocus = false
        }
        col.addView(input)

        // 清音だけのフリック盤。左下は直前の字に 濁点・っ・拗音 を付ける。
        col.addView(TextView(this).apply {
            text = "清音だけのフリック盤。左下のキーで直前の字を変えます。" +
                "タップで濁点→半濁点→元（は→ば→ぱ→は）、あ行・や行は小さい字（ふ→あ→タップで ふぁ、う→ぅ→ゔ）、" +
                "上か下へフリックで「っ」、" +
                "左か右へフリックで拗音（か→きゃ）。重ねられます（さ→タップ→横→じゃ）。" +
                "伸ばす音は母音で打ちます（こおひい）。"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(0, dp(8), 0, dp(4))
        })
        col.addView(FlickPad(this,
            onKana = { k -> insertKana(k) },
            onMod = { op -> modify(op) },
            onBackspace = { backspace() },
        ), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        val padRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val padRecognize = button("認識する") { runOnce() }
        val padSweep = button("全段階で認識") { runSweep() }
        actionButtons += padRecognize
        actionButtons += padSweep
        padRow.addView(padRecognize, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        padRow.addView(padSweep, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        padRow.addView(button("全部消す") { input.setText("") }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        col.addView(padRow)

        col.addView(TextView(this).apply {
            text = "例文"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTypeface(typeface, Typeface.BOLD)
            setPadding(0, dp(8), 0, 0)
        })
        // 見ないで打ったときに起きそうな打ち間違えの例。
        // 隣のキー: 同じ向きのまま隣のキーに滑る（き→し、て→ね）。
        // 向き違い: 同じキーで弾く向きを間違える（わ→を、き→け）。
        // 読み上げはカタカナにして渡すので、助詞の は・へ は音で打つ（きょうわ）。
        // 濁点・小書き抜け: ゛や小書きのキーを押し忘れる（ょ→よ、で→て）。
        val samples = listOf(
            "正しい" to "きょうわいいてんきですね",
            "隣のキー" to "しょうわいいねんきですね",
            "向き違い" to "きょうをいいてんけですね",
            "濁点・小書き抜け" to "きようわいいてんきてすね",
            "ぜんぶ混ぜ" to "きよおわいいねんけでずね",
            "正しい" to "あしたのかいぎわじゅうじからです",
            "ぜんぶ混ぜ" to "あしたにかいきわしゆうしかろてす",
            // フリック盤で打てる形（清音だけ、長音は母音、っ は抜く）
            "外来語" to "そふとをつくりました",
            "長音を母音で" to "こおひいをのみにいこう",
            "っ抜き＋清音" to "ちょとまてくたさい",
            "っ抜き（実在語）＋清音" to "さきかいきかおわりました",
        )
        val sampleRow = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        samples.forEach { (kind, s) ->
            sampleRow.addView(button("$kind: $s") { input.setText(s); input.setSelection(s.length) }.apply {
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                isAllCaps = false
            })
        }
        col.addView(sampleRow)

        heading("2. 認識エンジン")
        engineGroup = RadioGroup(this).apply {
            orientation = RadioGroup.VERTICAL
            addView(RadioButton(this@MainActivity).apply {
                id = ID_CLOUD; text = "標準（通常はGoogleのクラウド認識）"
            })
            addView(RadioButton(this@MainActivity).apply {
                id = ID_ON_DEVICE; text = "端末内（オンデバイス認識）"
            })
            this.check(ID_CLOUD)
        }
        col.addView(engineGroup)
        val supportRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        supportRow.addView(button("日本語の対応を確認") { checkSupport() }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        supportRow.addView(button("端末内モデルを入れる") { downloadModel() }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        col.addView(supportRow)

        heading("3. ノイズ量")
        noiseLabel = TextView(this)
        noiseBar = SeekBar(this).apply {
            max = snrSteps.size - 1
            progress = 0
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(sb: SeekBar, p: Int, fromUser: Boolean) {
                    noiseLabel.text = snrLabel(snrSteps[p]) + "（白色雑音。SNRが小さいほどうるさい）"
                }
                override fun onStartTrackingTouch(sb: SeekBar) {}
                override fun onStopTrackingTouch(sb: SeekBar) {}
            })
        }
        noiseLabel.text = snrLabel(snrSteps[0]) + "（白色雑音。SNRが小さいほどうるさい）"
        col.addView(noiseLabel)
        col.addView(noiseBar)

        heading("4. 速さ（検証画面だけ）")
        col.addView(TextView(this).apply {
            text = "読み上げを速くする・音声を実時間より速く送る・末尾の無音を詰める、で認識を速くできるか試します。" +
                "IME は等速の読み上げ・一気送りに固定しています。"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        })
        fun choice(title: String, options: List<Float>, label: (Float) -> String, current: Float, pick: (Float) -> Unit) {
            col.addView(TextView(this).apply {
                text = title
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                setPadding(0, dp(6), 0, 0)
            })
            val g = RadioGroup(this).apply { orientation = RadioGroup.HORIZONTAL }
            options.forEachIndexed { i, v ->
                g.addView(RadioButton(this).apply {
                    id = View.generateViewId()
                    text = label(v)
                    isChecked = v == current
                    setOnCheckedChangeListener { _, on -> if (on) pick(v) }
                })
            }
            col.addView(g)
        }
        choice("読み上げ速度", SpeedPrefs.RATES, SpeedPrefs::rateLabel, SpeedPrefs.rate(this)) { SpeedPrefs.setRate(this, it) }
        choice("送る速さ（実時間＝マイクと同じ）", SpeedPrefs.FEEDS, SpeedPrefs::feedLabel, SpeedPrefs.feed(this)) { SpeedPrefs.setFeed(this, it) }
        choice("末尾の無音（終わりの判定を待つ分）", SpeedPrefs.TAILS, SpeedPrefs::tailLabel, SpeedPrefs.tail(this)) { SpeedPrefs.setTail(this, it) }
        val compare = button("速さの組み合わせを比べる（読み上げ4×送り4、ノイズなし）") { runCompare() }
        actionButtons += compare
        col.addView(compare)

        heading("5. 実行")
        verbose = CheckBox(this).apply {
            text = "経過を詳しく記録する"
            isChecked = true
        }
        col.addView(verbose)
        listOf(
            button("認識する（読み上げ→ノイズ→認識）") { runOnce() },
            button("ノイズを変えて全段階で認識") { runSweep() },
            button("いまのノイズで聴いてみる") { listen() },
            button("マイクに切り替わっていないか確かめる（無音を渡す）") { runSilenceTest() },
        ).forEach { b ->
            actionButtons += b
            col.addView(b)
        }

        heading("状態")
        status = TextView(this).apply { setTextIsSelectable(true) }
        col.addView(status)

        heading("結果")
        log = TextView(this).apply {
            setTextIsSelectable(true)
            typeface = Typeface.MONOSPACE
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        }
        col.addView(log)
        col.addView(button("結果を消す") { log.text = "" })

        return scroll
    }

    private fun status(msg: String) {
        status.text = msg
    }

    private fun log(line: String) {
        log.append(line + "\n")
    }

    // ---- フリック盤からの入力 -------------------------------------------------

    /** カーソル位置。どこにもなければ末尾。 */
    private fun cursor(): Pair<Int, Int> {
        val n = input.text.length
        val a = input.selectionStart
        val b = input.selectionEnd
        if (a < 0 || b < 0) return n to n
        return minOf(a, b) to maxOf(a, b)
    }

    private fun insertKana(k: String) {
        val (start, end) = cursor()
        input.text.replace(start, end, k)
    }

    /** 左下キー。直前の字に 濁点・っ・拗音 を付ける。変えられなければ何もしない。 */
    private fun modify(op: ModOp) {
        val t = input.text
        val (pos, _) = cursor()
        val (len, rep) = applyMod(t.subSequence(0, pos), op) ?: return
        t.replace(pos - len, pos, rep)
    }

    private fun backspace() {
        val t = input.text
        val (start, end) = cursor()
        if (start != end) t.delete(start, end)
        else if (start > 0) t.delete(start - 1, start)
    }

    private fun setBusy(b: Boolean) {
        busy = b
        actionButtons.forEach { it.isEnabled = !b }
        // 全段階の認識は40秒ほどかかる。途中で画面が消えるとアプリが裏に回り、
        // マイクの許可が効かなくなって INSUFFICIENT_PERMISSIONS になるので、作業中は画面をつけておく。
        if (b) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private var inFront = false
    override fun onResume() { super.onResume(); inFront = true }
    override fun onPause() { inFront = false; super.onPause() }

    private fun micGranted() =
        checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun currentSnr(): Int? = snrSteps[noiseBar.progress]

    private fun onDevice() = engineGroup.checkedRadioButtonId == ID_ON_DEVICE

    // ---- 読み上げ ---------------------------------------------------------------

    private fun onTtsInit(code: Int) {
        val t = tts ?: return
        if (code != TextToSpeech.SUCCESS) {
            status("読み上げエンジンを起動できませんでした（コード $code）。設定の「テキスト読み上げの出力」を確認してください。")
            return
        }
        val lang = t.setLanguage(Locale.JAPAN)
        if (lang == TextToSpeech.LANG_MISSING_DATA || lang == TextToSpeech.LANG_NOT_SUPPORTED) {
            status("読み上げエンジン（${t.defaultEngine}）が日本語に対応していないか、音声データがありません。")
            return
        }
        ttsReady = true
        status("準備できました。読み上げエンジン: ${t.defaultEngine}")
    }

    /** かな文を読み上げて 16kHz モノラルの波形にする。キャッシュがあれば使う。 */
    private fun synthesize(rate: Float = SpeedPrefs.rate(this), onReady: (FloatArray, Long) -> Unit) {
        val text = input.text.toString().trim()
        if (text.isEmpty()) {
            status("かな文を入れてください。")
            setBusy(false)
            return
        }
        val cached = clean
        if (cached != null && cleanText == text && cleanRate == rate) {
            onReady(cached, cleanMs)
            return
        }
        val t = tts
        if (t == null || !ttsReady) {
            status("読み上げエンジンがまだ使えません。")
            setBusy(false)
            return
        }
        val file = File(cacheDir, "tts.wav")
        file.delete()
        val id = "u" + SystemClock.elapsedRealtime()
        val started = SystemClock.elapsedRealtime()
        status("読み上げ音声を作成中…（${SpeedPrefs.rateLabel(rate)}）")
        t.setSpeechRate(rate)
        t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) {
                if (utteranceId != id) return
                worker.execute {
                    try {
                        val wav = readWav(file)
                        val mono16k = resample(wav.samples, wav.sampleRate, RATE)
                        val ms = SystemClock.elapsedRealtime() - started
                        main.post {
                            clean = mono16k
                            cleanText = text
                            cleanRate = rate
                            cleanMs = ms
                            log("読み上げ(${SpeedPrefs.rateLabel(rate)})「${toKatakana(text)}」: ${wav.sampleRate}Hz ${wav.channels}ch ${wav.bits}bit → 16kHz, " +
                                "%.2f秒, 作成 %dms".format(mono16k.size / RATE.toFloat(), ms))
                            onReady(mono16k, ms)
                        }
                    } catch (e: Exception) {
                        main.post {
                            status("読み上げ音声を読めませんでした: ${e.message}")
                            setBusy(false)
                        }
                    }
                }
            }
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                onError(utteranceId, -1)
            }
            override fun onError(utteranceId: String?, errorCode: Int) {
                if (utteranceId != id) return
                main.post {
                    status("読み上げ音声の作成に失敗しました（コード $errorCode）。")
                    setBusy(false)
                }
            }
        })
        // ひらがなのままだと無声化などで崩れるので、カタカナにして読ませる
        val r = t.synthesizeToFile(toKatakana(text), Bundle(), file, id)
        if (r != TextToSpeech.SUCCESS) {
            status("読み上げ音声の作成を開始できませんでした。")
            setBusy(false)
        }
    }

    // ---- ノイズと PCM --------------------------------------------------------------

    /** 前後に余白をつけ、指定 SNR の白色雑音を全体に混ぜて 16bit PCM にする。 */
    private fun mix(cleanSig: FloatArray, snr: Int?, seed: Int = 1, tailSec: Float = SpeedPrefs.tail(this)): ByteArray {
        val head = (RATE * 0.3).toInt()
        val tail = (RATE * tailSec).toInt()
        val out = FloatArray(head + cleanSig.size + tail)
        System.arraycopy(cleanSig, 0, out, head, cleanSig.size)
        if (snr != null) {
            var sum = 0.0
            for (s in cleanSig) sum += s * s
            val speechRms = sqrt(sum / cleanSig.size.coerceAtLeast(1))
            val noiseRms = speechRms / 10.0.pow(snr / 20.0)
            val rnd = Random(seed)
            for (i in out.indices) out[i] += (gaussian(rnd) * noiseRms).toFloat()
        }
        val bb = ByteBuffer.allocate(out.size * 2).order(ByteOrder.LITTLE_ENDIAN)
        for (s in out) {
            val v = (s.coerceIn(-1f, 1f) * 32767f).roundToInt()
            bb.putShort(v.toShort())
        }
        return bb.array()
    }

    private fun gaussian(r: Random): Double {
        // Box-Muller
        val u1 = r.nextDouble().coerceAtLeast(1e-12)
        val u2 = r.nextDouble()
        return sqrt(-2.0 * ln(u1)) * cos(2.0 * PI * u2)
    }

    private fun listen() {
        if (busy) return
        setBusy(true)
        synthesize { sig, _ ->
            val pcm = mix(sig, currentSnr())
            status("再生中（${snrLabel(currentSnr())}）")
            worker.execute {
                val track = AudioTrack.Builder()
                    .setAudioAttributes(AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    .setAudioFormat(AudioFormat.Builder()
                        .setSampleRate(RATE)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .setBufferSizeInBytes(pcm.size)
                    .build()
                track.write(pcm, 0, pcm.size)
                track.play()
                Thread.sleep(pcm.size / 2 * 1000L / RATE + 200)
                track.release()
                main.post {
                    status("再生しました。")
                    setBusy(false)
                }
            }
        }
    }

    // ---- 認識 ---------------------------------------------------------------------

    private data class Outcome(val snr: Int?, val text: String, val ms: Long)

    private fun runOnce() {
        if (busy) return
        if (!ensureMic { runOnce() }) return
        setBusy(true)
        synthesize { sig, _ ->
            val snr = currentSnr()
            recognize(sig, snr) { o ->
                status("完了しました。")
                setBusy(false)
            }
        }
    }

    private fun runSweep() {
        if (busy) return
        if (!ensureMic { runSweep() }) return
        setBusy(true)
        synthesize { sig, _ ->
            val results = mutableListOf<Outcome>()
            var retried = -1
            fun step(i: Int) {
                if (i >= snrSteps.size) {
                    log("―― 全段階のまとめ（${engineName()}）")
                    log("入力: ${cleanText}")
                    results.forEach { log("%-10s %s".format(snrLabel(it.snr), it.text)) }
                    status("全段階の認識が終わりました。")
                    setBusy(false)
                    return
                }
                recognize(sig, snrSteps[i]) { o ->
                    // 許可はあるのに INSUFFICIENT_PERMISSIONS なら、一度だけ待ってやり直す
                    if (o.text == "（INSUFFICIENT_PERMISSIONS）" && micGranted() && retried != i) {
                        retried = i
                        log("    → 許可はあるので、1秒待ってこの段をやり直します。")
                        main.postDelayed({ step(i) }, 1000)
                        return@recognize
                    }
                    results += o
                    // 認識エンジンを続けて呼ぶと BUSY になることがあるので少し待つ
                    main.postDelayed({ step(i + 1) }, 600)
                }
            }
            step(0)
        }
    }

    /**
     * 読み上げ速度×送る速さの組み合わせを順に試し、かかった時間と結果を並べる。
     * ノイズなし、末尾の無音は選んでいる値。
     */
    private fun runCompare() {
        if (busy) return
        if (!ensureMic { runCompare() }) return
        setBusy(true)
        data class Row(val rate: Float, val feed: Float, val synthMs: Long, val recMs: Long, val text: String)
        val rows = mutableListOf<Row>()
        val rates = SpeedPrefs.RATES
        val feeds = SpeedPrefs.FEEDS
        val tail = SpeedPrefs.tail(this)
        var retried = -1
        fun step(i: Int) {
            if (i >= rates.size * feeds.size) {
                log("―― 速さの比べ（${engineName()}、ノイズなし、末尾の無音 ${SpeedPrefs.tailLabel(tail)}）")
                log("入力: ${cleanText}")
                log("読み上げ 送り   合計(読み上げ+認識)  結果")
                rows.forEach { r ->
                    log("%-6s %-5s %5dms (%d+%d)  %s".format(
                        SpeedPrefs.rateLabel(r.rate), SpeedPrefs.feedLabel(r.feed),
                        r.synthMs + r.recMs, r.synthMs, r.recMs, r.text))
                }
                // 送る速さごとに、どれも結果が出なかったら「受け付けられなかった」と書く
                feeds.forEach { f ->
                    val mine = rows.filter { it.feed == f }
                    if (mine.isNotEmpty() && mine.all { it.text.startsWith("（") && !it.text.endsWith("（途中）") })
                        log("→ ${SpeedPrefs.feedLabel(f)}送りは、どの読み上げ速度でも結果が出ませんでした（認識側が受け付けていない可能性）。")
                }
                rows.minByOrNull { it.synthMs + it.recMs }?.let {
                    log("→ 最短: ${SpeedPrefs.rateLabel(it.rate)}・${SpeedPrefs.feedLabel(it.feed)}送り（${it.synthMs + it.recMs}ms）")
                }
                status("速さの比べが終わりました。")
                setBusy(false)
                return
            }
            val rate = rates[i / feeds.size]
            val feed = feeds[i % feeds.size]
            synthesize(rate) { sig, synthMs ->
                // 同じ読み上げ速度の2回目以降はキャッシュなので、作成時間は1回目の値を使う
                recognize(sig, null, "${SpeedPrefs.rateLabel(rate)}・${SpeedPrefs.feedLabel(feed)}送り", feed) { o ->
                    if (o.text == "（INSUFFICIENT_PERMISSIONS）" && micGranted() && retried != i) {
                        retried = i
                        log("    → 許可はあるので、1秒待ってやり直します。")
                        main.postDelayed({ step(i) }, 1000)
                        return@recognize
                    }
                    rows += Row(rate, feed, synthMs, o.ms, o.text)
                    main.postDelayed({ step(i + 1) }, 600)
                }
            }
        }
        step(0)
    }

    /**
     * 無音だけを渡す。認識中に声を出して、その声が文字になればマイクに切り替わっている。
     * 何も返らなければ（NO_MATCH など）、渡した音声が使われている。
     */
    private fun runSilenceTest() {
        if (busy) return
        if (!ensureMic { runSilenceTest() }) return
        setBusy(true)
        status("無音を渡しています。いまから数秒、スマホに向かって何か話してください。")
        recognize(FloatArray(RATE * 4), null, "無音テスト") { o ->
            log("  → 話した言葉が出ていればマイクに切り替わっています。NO_MATCH や空なら、渡した音声が使われています。")
            status("無音テストが終わりました。")
            setBusy(false)
        }
    }

    // ---- マイク権限 ------------------------------------------------------------
    // 音声を直接渡す場合も、Android は呼び出し側に RECORD_AUDIO を求める
    // （RecognitionService.checkPermissionAndStartDataDelivery）。マイクは開かない。

    private var afterMicGranted: (() -> Unit)? = null

    /** 許可済みなら true。未許可なら許可を求め、許可されたら [then] を実行する。 */
    private fun ensureMic(then: () -> Unit): Boolean {
        if (hasMicPermission()) return true
        afterMicGranted = then
        status("Android の音声認識を呼ぶにはマイクの許可が要ります（音声は直接渡し、マイクは使いません）。")
        requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
        return false
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_MIC) return
        val next = afterMicGranted
        afterMicGranted = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            next?.invoke()
        } else {
            status("マイクの許可がないと、Android の音声認識は呼べません。")
        }
    }

    private fun engineName() = if (onDevice()) "端末内" else "標準"

    private fun newRecognizer(): SpeechRecognizer? {
        return if (onDevice()) {
            if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(this)) {
                status("この端末では端末内認識が使えません。")
                null
            } else SpeechRecognizer.createOnDeviceSpeechRecognizer(this)
        } else {
            if (!SpeechRecognizer.isRecognitionAvailable(this)) {
                status("音声認識サービスが見つかりません。")
                null
            } else SpeechRecognizer.createSpeechRecognizer(this)
        }
    }

    private fun recognize(
        sig: FloatArray, snr: Int?, label: String? = null,
        feed: Float = SpeedPrefs.feed(this),
        done: (Outcome) -> Unit,
    ) {
        finishRecognition()
        val rec = newRecognizer()
        if (rec == null) {
            done(Outcome(snr, "（認識エンジンなし）", 0))
            return
        }
        recognizer = rec
        val pcm = mix(sig, snr)
        val pipe = ParcelFileDescriptor.createPipe()
        readEnd = pipe[0]
        val writeEnd = pipe[1]
        val started = SystemClock.elapsedRealtime()
        var finished = false
        var audioRead = false
        val trace = StringBuilder()
        var rmsMax = -100f
        var rmsCount = 0
        var lastPartial = ""
        val written = AtomicInteger(0)
        val writeDoneAt = AtomicLong(-1)
        val writeBroken = AtomicLong(-1)
        fun mark(ev: String) { trace.append(ev).append('@').append(SystemClock.elapsedRealtime() - started).append(' ') }

        fun finish(text: String, line: String) {
            if (finished) return
            finished = true
            val ms = SystemClock.elapsedRealtime() - started
            log("[${engineName()} ${label ?: snrLabel(snr)}] $line（${ms}ms）")
            if (verbose.isChecked) {
                val w = written.get()
                val wState = when {
                    writeDoneAt.get() >= 0 -> "送り終え@${writeDoneAt.get()}"
                    writeBroken.get() >= 0 -> "途中で閉じられた@${writeBroken.get()}"
                    else -> "送信中"
                }
                log("    経過: ${trace.toString().trim().ifEmpty { "なし" }}")
                log("    送った音声: $w / ${pcm.size} バイト（$wState、${SpeedPrefs.feedLabel(feed)}送り）")
                log("    音量通知: ${rmsCount}回, 最大 %.1f dB".format(rmsMax) +
                    if (lastPartial.isNotEmpty()) ", 途中結果: $lastPartial" else "")
            }
            finishRecognition()
            done(Outcome(snr, text, ms))
        }

        rec.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                mark("準備")
                status("認識中…（${engineName()}、${label ?: snrLabel(snr)}）")
            }
            override fun onBeginningOfSpeech() { audioRead = true; mark("発話開始") }
            override fun onRmsChanged(rmsdB: Float) {
                rmsCount++
                if (rmsdB > rmsMax) rmsMax = rmsdB
            }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() { mark("発話終了") }
            override fun onPartialResults(partialResults: Bundle?) {
                val p = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                if (!p.isNullOrBlank()) lastPartial = p
            }
            override fun onEvent(eventType: Int, params: Bundle?) { mark("event$eventType") }
            // 区切りごとの結果（端末によってはこちらに最終結果が来る）
            override fun onSegmentResults(segmentResults: Bundle) {
                mark("区切り結果")
                val p = segmentResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                if (!p.isNullOrBlank()) lastPartial = p
            }

            override fun onError(error: Int) {
                val name = errorName(error)
                val hint = when (error) {
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
                        " マイクの許可が要ります（いま: 許可=${if (micGranted()) "あり" else "なし"}、" +
                            "画面の前面=${if (inFront) "はい" else "いいえ"}）。"
                    SpeechRecognizer.ERROR_NO_MATCH ->
                        " 何も聞き取れませんでした。"
                    SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED,
                    SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
                        " 日本語が使えません。端末内なら「端末内モデルを入れる」を試してください。"
                    else -> ""
                }
                finish("（$name）", "エラー: $name.$hint")
            }

            override fun onResults(results: Bundle?) {
                val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                val conf = results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)
                mark("結果")
                if (list.isEmpty() || list.all { it.isBlank() }) {
                    val keys = results?.keySet()?.joinToString(",")?.ifEmpty { "なし" } ?: "なし"
                    if (lastPartial.isNotEmpty()) {
                        // Google の認識エンジンは、音声を直接渡すと最終結果を空で返すことがある。
                        // 途中結果には文字が出ているので、最後の途中結果を答えとして使う。
                        finish("$lastPartial（途中）",
                            "最終結果は空でした（中身のキー: $keys）。最後の途中結果を使います\n  1. $lastPartial")
                    } else {
                        finish("（空）", "結果が空でした（中身のキー: $keys）")
                    }
                    return
                }
                val lines = list.mapIndexed { i, s ->
                    val c = conf?.getOrNull(i)?.let { " (%.2f)".format(it) } ?: ""
                    "  ${i + 1}. $s$c"
                }.joinToString("\n")
                finish(list[0], "結果\n$lines")
            }
        })

        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ja-JP")
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0])
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, RATE)
        }
        rec.startListening(intent)

        // 音声を書き込む。相手が読まないと書き込みが止まるので、専用のスレッドにする
        // （認識エンジンが読み口を閉じれば例外で抜ける）。
        Thread {
            try {
                ParcelFileDescriptor.AutoCloseOutputStream(writeEnd).use { os ->
                    writePaced(os, pcm, RATE, feed) { written.set(it) }
                }
                writeDoneAt.set(SystemClock.elapsedRealtime() - started)
            } catch (e: IOException) {
                // 認識が先に終わって読み口が閉じられた
                writeBroken.set(SystemClock.elapsedRealtime() - started)
            } catch (e: InterruptedException) {
                writeBroken.set(SystemClock.elapsedRealtime() - started)
            }
        }.apply { isDaemon = true; start() }

        val t = Runnable { finish("（時間切れ）", "20秒たっても結果が出ませんでした" +
            if (!audioRead) "。音声入力が読まれていない可能性があります。" else "") }
        timeout = t
        main.postDelayed(t, 20_000)
    }

    private fun finishRecognition() {
        timeout?.let { main.removeCallbacks(it) }
        timeout = null
        recognizer?.let {
            it.cancel()
            it.destroy()
        }
        recognizer = null
        try { readEnd?.close() } catch (_: IOException) {}
        readEnd = null
    }

    // ---- 対応確認とモデル -----------------------------------------------------------

    private fun checkSupport() {
        if (busy) return
        val rec = newRecognizer() ?: return
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ja-JP")
        }
        status("日本語の対応を確認中…")
        rec.checkRecognitionSupport(intent, mainExecutor, object : RecognitionSupportCallback {
            override fun onSupportResult(s: RecognitionSupport) {
                fun has(l: List<String>) = l.any { it.startsWith("ja") }
                log("[${engineName()}] 日本語: " +
                    "端末内に導入済み=${has(s.installedOnDeviceLanguages)}, " +
                    "導入待ち=${has(s.pendingOnDeviceLanguages)}, " +
                    "端末内で対応=${has(s.supportedOnDeviceLanguages)}, " +
                    "オンライン対応=${has(s.onlineLanguages)}")
                status("確認しました。")
                rec.destroy()
            }
            override fun onError(error: Int) {
                log("[${engineName()}] 対応確認エラー: ${errorName(error)}")
                status("確認できませんでした。")
                rec.destroy()
            }
        })
    }

    private fun downloadModel() {
        if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(this)) {
            status("この端末では端末内認識が使えません。")
            return
        }
        val rec = SpeechRecognizer.createOnDeviceSpeechRecognizer(this)
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ja-JP")
        }
        rec.triggerModelDownload(intent)
        status("日本語の端末内モデルのダウンロードを依頼しました。しばらくして「日本語の対応を確認」で確かめてください。")
        main.postDelayed({ rec.destroy() }, 3000)
    }

    private fun hasMicPermission() =
        checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun errorName(e: Int) = when (e) {
        SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "NETWORK_TIMEOUT"
        SpeechRecognizer.ERROR_NETWORK -> "NETWORK"
        SpeechRecognizer.ERROR_AUDIO -> "AUDIO"
        SpeechRecognizer.ERROR_SERVER -> "SERVER"
        SpeechRecognizer.ERROR_CLIENT -> "CLIENT"
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "SPEECH_TIMEOUT"
        SpeechRecognizer.ERROR_NO_MATCH -> "NO_MATCH"
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "RECOGNIZER_BUSY"
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "INSUFFICIENT_PERMISSIONS"
        SpeechRecognizer.ERROR_TOO_MANY_REQUESTS -> "TOO_MANY_REQUESTS"
        SpeechRecognizer.ERROR_SERVER_DISCONNECTED -> "SERVER_DISCONNECTED"
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> "LANGUAGE_NOT_SUPPORTED"
        SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "LANGUAGE_UNAVAILABLE"
        SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT -> "CANNOT_CHECK_SUPPORT"
        else -> "エラー$e"
    }

    companion object {
        const val RATE = 16000
        const val ID_CLOUD = 1001
        const val ID_ON_DEVICE = 1002
        const val REQ_MIC = 2001
    }
}

// ---- WAV 読み込みとリサンプル --------------------------------------------------------

class Wav(val samples: FloatArray, val sampleRate: Int, val channels: Int, val bits: Int)

/** PCM 16bit の WAV を読み、モノラルの float 波形にする。 */
fun readWav(file: File): Wav {
    val bytes = file.readBytes()
    val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    require(bytes.size > 12 && String(bytes, 0, 4) == "RIFF" && String(bytes, 8, 4) == "WAVE") { "WAVではありません" }
    var pos = 12
    var rate = 0
    var ch = 0
    var bits = 0
    var fmtTag = 0
    var dataOff = -1
    var dataLen = 0
    while (pos + 8 <= bytes.size) {
        val id = String(bytes, pos, 4)
        val len = bb.getInt(pos + 4)
        val body = pos + 8
        when (id) {
            "fmt " -> {
                fmtTag = bb.getShort(body).toInt() and 0xffff
                ch = bb.getShort(body + 2).toInt()
                rate = bb.getInt(body + 4)
                bits = bb.getShort(body + 14).toInt()
            }
            "data" -> {
                dataOff = body
                // 書き込み途中のヘッダで長さが 0 や過大になっている場合に備える
                dataLen = if (len <= 0 || body + len > bytes.size) bytes.size - body else len
            }
        }
        if (dataOff >= 0) break
        pos = body + len + (len and 1)
    }
    require(dataOff >= 0 && rate > 0) { "WAVの中身が見つかりません" }
    require(fmtTag == 1 && bits == 16) { "16bit PCM 以外の形式です（形式 $fmtTag, ${bits}bit）" }
    val frames = dataLen / (2 * ch)
    val out = FloatArray(frames)
    for (i in 0 until frames) {
        var acc = 0f
        for (c in 0 until ch) acc += bb.getShort(dataOff + (i * ch + c) * 2) / 32768f
        out[i] = acc / ch
    }
    return Wav(out, rate, ch, bits)
}

/** 線形補間で簡易リサンプル（下げるときは移動平均で軽く帯域を落とす）。 */
fun resample(src: FloatArray, from: Int, to: Int): FloatArray {
    if (from == to) return src
    val input = if (from > to) {
        val w = (from.toDouble() / to).roundToInt().coerceAtLeast(1)
        if (w <= 1) src else FloatArray(src.size) { i ->
            var s = 0f
            var n = 0
            for (k in (i - w / 2) until (i - w / 2 + w)) {
                if (k in src.indices) { s += src[k]; n++ }
            }
            if (n == 0) 0f else s / n
        }
    } else src
    val outLen = (input.size.toLong() * to / from).toInt()
    val ratio = from.toDouble() / to
    return FloatArray(outLen) { i ->
        val x = i * ratio
        val i0 = x.toInt()
        val f = (x - i0).toFloat()
        val a = input.getOrElse(i0) { 0f }
        val b = input.getOrElse(i0 + 1) { a }
        a + (b - a) * f
    }
}
