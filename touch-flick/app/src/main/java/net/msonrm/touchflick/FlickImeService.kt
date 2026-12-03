package net.msonrm.touchflick

import android.Manifest
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.inputmethodservice.InputMethodService
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.roundToInt

/**
 * 雑フリックの IME。
 *
 * 清音の盤で かな を打ち、右下の長押しで確定すると、盤を細い帯に縮めて
 * 読み上げ → 音声認識（ノイズなし）→ 一番の候補をそのまま入力欄に入れる。
 *
 * 盤は画面の半分ほどの高さで入力欄に重なる。アプリには細い帯の分しか
 * 場所を取っていないと伝えるので、アプリ側は縮んだりスクロールしたりしない。
 *
 * かながないとき: 右下タップはアプリ側の1字削除、長押しは改行。
 */
class FlickImeService : InputMethodService() {

    private var root: LinearLayout? = null
    private var strip: TextView? = null
    private var pad: FlickPad? = null
    private val buffer = StringBuilder()
    private var busy = false
    private var note: String? = null
    private var speech: KanaSpeech? = null

    private fun dp(v: Int) = TypedValue.applyDimension(
        TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics
    ).roundToInt()

    private val bandHeight get() = dp(44)

    override fun onCreate() {
        super.onCreate()
        speech = KanaSpeech(this)
    }

    override fun onDestroy() {
        speech?.release()
        speech = null
        super.onDestroy()
    }

    override fun onEvaluateFullscreenMode() = false

    override fun onCreateInputView(): View {
        val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
        val bg = if (night) Color.rgb(32, 33, 36) else Color.rgb(236, 239, 241)
        val fg = if (night) Color.rgb(232, 234, 237) else Color.rgb(32, 33, 36)

        val s = TextView(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), 0, dp(12), 0)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            setTextColor(fg)
            maxLines = 1
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, bandHeight)
        }
        // 4段で画面の半分ほど（帯と余白の分を引く）
        val half = resources.displayMetrics.heightPixels / 2
        val keyH = ((half - bandHeight - dp(8)) / 4 - dp(6)).coerceAtLeast(dp(48))
        val side = dp(4)
        val foot = dp(8)
        val p = FlickPad(
            this,
            onKana = { k -> if (!busy) { buffer.append(k); note = null; refresh() } },
            onMod = { op -> if (!busy) modify(op) },
            onBackspace = { if (!busy) backspace() },
            onConfirm = { if (!busy) confirm() },
            keyHeightPx = keyH,
        ).apply {
            setPadding(side, 0, side, foot)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        }
        val r = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bg)
            addView(s)
            addView(p)
        }
        root = r; strip = s; pad = p
        refresh()
        return r
    }

    override fun onStartInputView(info: EditorInfo?, restarting: Boolean) {
        super.onStartInputView(info, restarting)
        if (!restarting) {
            speech?.stop()
            busy = false
            buffer.clear()
            note = null
        }
        expand(true)
        refresh()
    }

    override fun onFinishInputView(finishingInput: Boolean) {
        // 認識の途中で閉じたら取りやめる（入れ先がなくなるので）
        if (busy) {
            speech?.stop()
            busy = false
        }
        super.onFinishInputView(finishingInput)
    }

    /**
     * アプリには帯の分だけ場所を取ったと伝える。盤の残りは入力欄に重なるが、
     * 触れられる範囲は盤全体にする。
     */
    override fun onComputeInsets(outInsets: InputMethodService.Insets) {
        super.onComputeInsets(outInsets)
        val v = root ?: return
        if (!v.isShown || v.height == 0) return
        val loc = IntArray(2)
        v.getLocationInWindow(loc)
        val top = loc[1]
        val bottom = top + v.height
        val band = (bottom - bandHeight).coerceAtLeast(top)
        outInsets.contentTopInsets = band
        outInsets.visibleTopInsets = band
        outInsets.touchableInsets = InputMethodService.Insets.TOUCHABLE_INSETS_REGION
        outInsets.touchableRegion.set(0, top, v.width, bottom)
    }

    private fun expand(open: Boolean) {
        pad?.visibility = if (open) View.VISIBLE else View.GONE
    }

    private fun refresh() {
        val s = strip ?: return
        val n = note
        s.text = when {
            busy -> "認識中…　$buffer"
            n != null && buffer.isNotEmpty() -> "$buffer　（$n）"
            n != null -> n
            buffer.isNotEmpty() -> buffer.toString()
            else -> "かなを打って、右下の長押しで確定"
        }
        s.alpha = if (buffer.isEmpty() && !busy) 0.6f else 1f
    }

    private fun modify(op: ModOp) {
        val (n, rep) = applyMod(buffer, op) ?: return
        buffer.setLength(buffer.length - n)
        buffer.append(rep)
        note = null
        refresh()
    }

    private fun backspace() {
        if (buffer.isNotEmpty()) {
            buffer.setLength(buffer.length - 1)
            note = null
            refresh()
        } else {
            sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)
        }
    }

    private fun confirm() {
        if (buffer.isEmpty()) {
            sendKeyChar('\n')
            return
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            note = "マイクの許可が要ります。アプリ「雑フリック検証」を開いて許可してください"
            refresh()
            return
        }
        val sp = speech ?: return
        val kana = buffer.toString()
        val started = android.os.SystemClock.elapsedRealtime()
        busy = true
        expand(false)
        refresh()
        sp.recognize(kana) { text, reason ->
            if (!busy) return@recognize // 途中で閉じた
            busy = false
            val ic = currentInputConnection
            if (text != null) {
                ic?.commitText(text, 1)
                val sec = (android.os.SystemClock.elapsedRealtime() - started) / 1000f
                note = "%.1f秒で入力（%s・%s送り）".format(
                    sec, SpeedPrefs.rateLabel(SpeedPrefs.rate(this)), SpeedPrefs.feedLabel(SpeedPrefs.feed(this)))
            } else {
                // 認識できなければ、かなのまま入れる
                ic?.commitText(kana, 1)
                note = "${reason ?: "認識できませんでした"}（かなのまま入れました）"
            }
            buffer.clear()
            expand(true)
            refresh()
        }
    }
}
