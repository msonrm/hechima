package net.msonrm.touchflick

import android.content.Context
import android.graphics.Color
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.widget.GridLayout
import android.widget.TextView
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * 清音だけのフリック盤（3列×4段）。
 *
 * 濁点・半濁点・小書き・長音・促音のキーはない。左下は「濁点・っ・拗音」キーで、
 * 直前の字を変える。
 * - タップ: 濁点 → 半濁点 → 元（は→ば→ぱ→は、か→が→か）。あ行・や行は小書き⇔元、う→ぅ→ゔ→う
 * - 上か下へフリック: 「っ」を付ける（跳ねる）
 * - 左か右へフリック: 拗音にする（か→きゃ、く→きゅ、こ→きょ）
 * 重ねられる（さ→タップ→ざ→横→じゃ→縦→じゃっ）。同じフリックをもう一度しても戻さない。
 * 右下は一字消す。IME では長押しで確定（onConfirm があるとき）。
 *
 * フリックの向き: 中央=あ段、左=い段、上=う段、右=え段、下=お段。
 */
class FlickPad(
    context: Context,
    private val onKana: (String) -> Unit,
    private val onMod: (ModOp) -> Unit,
    private val onBackspace: () -> Unit,
    /** 右下キーの長押し。null なら長押しなし。 */
    private val onConfirm: (() -> Unit)? = null,
    /** キー一つの高さ（px）。null なら 58dp。 */
    private val keyHeightPx: Int? = null,
) : GridLayout(context) {

    private fun dp(v: Int) = TypedValue.applyDimension(
        TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics
    ).roundToInt()

    init {
        columnCount = 3
        rowCount = 4
        val keys: List<Key> = listOf(
            Kana("あいうえお"), Kana("かきくけこ"), Kana("さしすせそ"),
            Kana("たちつてと"), Kana("なにぬねの"), Kana("はひふへほ"),
            Kana("まみむめも"), Kana("や ゆ よ"), Kana("らりるれろ"),
            Mod, Kana("わをん  "),
            if (onConfirm == null) Action("消す", "⌫", null) { onBackspace() }
            else Action("⌫ タップ", "長押しで確定", onConfirm) { onBackspace() },
        )
        keys.forEach { addView(keyView(it)) }
    }

    // 端の「戻る」ジェスチャーに左右のフリックを取られないよう、盤の上では無効にする
    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        super.onLayout(changed, l, t, r, b)
        systemGestureExclusionRects = listOf(Rect(0, 0, width, height))
    }

    private sealed interface Key
    /** 中央・左・上・右・下の順に5字。空白はその向きに字がないことを表す。 */
    private class Kana(val chars: String) : Key
    private class Action(val label: String, val sub: String, val long: (() -> Unit)?, val run: () -> Unit) : Key
    /** 左下の 濁点・っ・拗音 キー。 */
    private object Mod : Key

    private fun keyBackground(pressed: Boolean) = GradientDrawable().apply {
        cornerRadius = dp(8).toFloat()
        setColor(if (pressed) Color.argb(90, 120, 140, 200) else Color.argb(40, 128, 128, 128))
    }

    private fun keyView(key: Key): TextView = TextView(context).apply {
        gravity = Gravity.CENTER
        setTypeface(typeface, Typeface.BOLD)
        background = keyBackground(false)
        layoutParams = GridLayout.LayoutParams(
            GridLayout.spec(GridLayout.UNDEFINED, 1f),
            GridLayout.spec(GridLayout.UNDEFINED, 1f),
        ).apply {
            width = 0
            height = keyHeightPx ?: dp(58)
            setMargins(dp(3), dp(3), dp(3), dp(3))
        }
        when (key) {
            is Kana -> {
                val idle = key.chars[0].toString()
                text = idle
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 24f)
                var downX = 0f
                var downY = 0f
                fun pick(dx: Float, dy: Float): String {
                    val th = dp(22)
                    val i = when {
                        abs(dx) < th && abs(dy) < th -> 0
                        abs(dx) >= abs(dy) -> if (dx < 0) 1 else 3
                        else -> if (dy < 0) 2 else 4
                    }
                    return key.chars.getOrNull(i)?.toString()?.trim().orEmpty()
                }
                setOnTouchListener { v, e ->
                    when (e.actionMasked) {
                        MotionEvent.ACTION_DOWN -> {
                            downX = e.rawX; downY = e.rawY
                            // 盤に触れている間は、外側のスクロールに指の動きを取られないようにする
                            v.parent?.requestDisallowInterceptTouchEvent(true)
                            background = keyBackground(true)
                            true
                        }
                        MotionEvent.ACTION_MOVE -> {
                            text = pick(e.rawX - downX, e.rawY - downY).ifEmpty { idle }
                            true
                        }
                        MotionEvent.ACTION_UP -> {
                            val c = pick(e.rawX - downX, e.rawY - downY)
                            text = idle
                            background = keyBackground(false)
                            if (c.isNotEmpty()) {
                                v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                onKana(c)
                            }
                            true
                        }
                        MotionEvent.ACTION_CANCEL -> {
                            text = idle
                            background = keyBackground(false)
                            true
                        }
                        else -> false
                    }
                }
            }
            is Mod -> {
                val idle = "゛゜ タップ\nっ↕　ゃ↔"
                text = idle
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                var downX = 0f
                var downY = 0f
                fun pick(dx: Float, dy: Float): ModOp {
                    val th = dp(22)
                    return when {
                        abs(dx) < th && abs(dy) < th -> ModOp.DAKUTEN
                        abs(dx) >= abs(dy) -> ModOp.YOON
                        else -> ModOp.SOKUON
                    }
                }
                fun preview(op: ModOp) = when (op) {
                    ModOp.DAKUTEN -> "゛゜"
                    ModOp.SOKUON -> "っ"
                    ModOp.YOON -> "ゃゅょ"
                }
                setOnTouchListener { v, e ->
                    when (e.actionMasked) {
                        MotionEvent.ACTION_DOWN -> {
                            downX = e.rawX; downY = e.rawY
                            v.parent?.requestDisallowInterceptTouchEvent(true)
                            background = keyBackground(true)
                            true
                        }
                        MotionEvent.ACTION_MOVE -> {
                            setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
                            text = preview(pick(e.rawX - downX, e.rawY - downY))
                            true
                        }
                        MotionEvent.ACTION_UP -> {
                            val op = pick(e.rawX - downX, e.rawY - downY)
                            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                            text = idle
                            background = keyBackground(false)
                            v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                            onMod(op)
                            true
                        }
                        MotionEvent.ACTION_CANCEL -> {
                            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                            text = idle
                            background = keyBackground(false)
                            true
                        }
                        else -> false
                    }
                }
            }
            is Action -> {
                text = "${key.label}\n${key.sub}"
                setTextSize(TypedValue.COMPLEX_UNIT_SP, if (key.long == null) 14f else 12f)
                var longFired = false
                val longPress = Runnable {
                    longFired = true
                    background = keyBackground(false)
                    performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                    key.long?.invoke()
                }
                setOnTouchListener { v, e ->
                    when (e.actionMasked) {
                        MotionEvent.ACTION_DOWN -> {
                            v.parent?.requestDisallowInterceptTouchEvent(true)
                            background = keyBackground(true)
                            longFired = false
                            if (key.long != null) postDelayed(longPress, 500)
                            true
                        }
                        MotionEvent.ACTION_UP -> {
                            removeCallbacks(longPress)
                            if (!longFired) {
                                background = keyBackground(false)
                                v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                key.run()
                            }
                            true
                        }
                        MotionEvent.ACTION_CANCEL -> {
                            removeCallbacks(longPress)
                            background = keyBackground(false)
                            true
                        }
                        else -> false
                    }
                }
            }
        }
    }
}

/** 拗音化の対応表。か→きゃ、く→きゅ、こ→きょ のように、行のい段の字＋小書きにする。 */
private val YOON: Map<Char, String> = buildMap {
    for (row in listOf("かきくけこ", "さしすせそ", "たちつてと", "なにぬねの", "はひふへほ", "まみむめも", "らりるれろ")) {
        val i = row[1]
        put(row[0], "${i}ゃ")
        put(row[2], "${i}ゅ")
        put(row[4], "${i}ょ")
    }
}

/** 直前の字の拗音形。変えられない字なら null。 */
fun toYoon(c: Char): String? = YOON[c]

/** 左下キーの操作。 */
enum class ModOp { DAKUTEN, SOKUON, YOON }

private const val PLAIN_D = "かきくけこさしすせそたちつてとはひふへほ"
private const val DAKU = "がぎぐげござじずぜぞだぢづでどばびぶべぼ"
private const val PLAIN_H = "はひふへほ"
private const val HANDAKU = "ぱぴぷぺぽ"

/** 濁点・半濁点を外した字。 */
private fun plainOf(c: Char): Char {
    DAKU.indexOf(c).let { if (it >= 0) return PLAIN_D[it] }
    HANDAKU.indexOf(c).let { if (it >= 0) return PLAIN_H[it] }
    return c
}

/** 0=清音、1=濁点、2=半濁点。 */
private fun levelOf(c: Char) = when {
    DAKU.indexOf(c) >= 0 -> 1
    HANDAKU.indexOf(c) >= 0 -> 2
    else -> 0
}

private fun withLevel(plain: Char, level: Int): Char? = when (level) {
    0 -> plain
    1 -> PLAIN_D.indexOf(plain).takeIf { it >= 0 }?.let { DAKU[it] }
    2 -> PLAIN_H.indexOf(plain).takeIf { it >= 0 }?.let { HANDAKU[it] }
    else -> null
}

private fun isKana(c: Char) = c in 'ぁ'..'ゖ' && c != 'っ' && c != 'ん' &&
    c !in "ぁぃぅぇぉゃゅょゎゕゖ"

/** あ行・や行のタップ: 小書き⇔元。う だけは う→ぅ→ゔ→う と一周（外来音用）。 */
private val SMALL_CYCLE: Map<Char, Char> = mapOf(
    'あ' to 'ぁ', 'ぁ' to 'あ', 'い' to 'ぃ', 'ぃ' to 'い',
    'う' to 'ぅ', 'ぅ' to 'ゔ', 'ゔ' to 'う',
    'え' to 'ぇ', 'ぇ' to 'え', 'お' to 'ぉ', 'ぉ' to 'お',
    'や' to 'ゃ', 'ゃ' to 'や', 'ゆ' to 'ゅ', 'ゅ' to 'ゆ', 'よ' to 'ょ', 'ょ' to 'よ',
)

/** 拗音の頭になれる い段の字（濁点・半濁点つきも含む）。 */
private fun isYoonHead(c: Char) = plainOf(c) in "きしちにひみり"

/**
 * 左下キー。カーソルの前の文字列の最後の一音（例: か、きゃ、じゃっ）を見て、
 * 末尾から何字を何に置き換えるかを返す。変えないときは null。
 *
 * - DAKUTEN: 頭の字を 清音 → 濁点 → 半濁点 → 清音 と回す（半濁点のない字は 清音⇄濁点）。
 *   あ行・や行は 小書き⇔元（ふ→あ→タップ で ふぁ）。う は う→ぅ→ゔ→う。
 * - SOKUON: 「っ」を付ける。もう付いていれば何もしない
 * - YOON: か→きゃ のように拗音にする。濁点は保つ（ざ→じゃ、ぱ→ぴゃ）。もう拗音なら何もしない
 */
fun applyMod(before: CharSequence, op: ModOp): Pair<Int, String>? {
    val n = before.length
    var end = n
    val sokuon = end >= 2 && before[end - 1] == 'っ'
    if (sokuon) end--
    // 最後の一音の頭の字と、拗音の小書き（なければ null）
    val start: Int
    val small: Char?
    if (end >= 2 && before[end - 1] in "ゃゅょ" && isYoonHead(before[end - 2])) {
        start = end - 2; small = before[end - 1]
    } else if (end >= 1 && (isKana(before[end - 1]) || before[end - 1] in SMALL_CYCLE)) {
        start = end - 1; small = null
    } else return null
    val head = before[start]
    val tailLen = n - start

    fun build(h: Char, sm: Char?, so: Boolean) = buildString {
        append(h); if (sm != null) append(sm); if (so) append('っ')
    }

    val result = when (op) {
        ModOp.DAKUTEN -> {
            if (small == null) SMALL_CYCLE[head]?.let { return tailLen to build(it, null, sokuon) }
            val plain = plainOf(head)
            val next = (levelOf(head) + 1..levelOf(head) + 3)
                .map { it % 3 }
                .firstNotNullOfOrNull { lv -> withLevel(plain, lv)?.takeIf { lv == 0 || it != plain } }
            if (next == null || next == head) return null
            build(next, small, sokuon)
        }
        ModOp.SOKUON -> {
            if (sokuon) return null
            build(head, small, true)
        }
        ModOp.YOON -> {
            if (small != null) return null
            val y = toYoon(plainOf(head)) ?: return null // 例: "きゃ"
            val h = withLevel(y[0], levelOf(head)) ?: y[0]
            build(h, y[1], sokuon)
        }
    }
    return tailLen to result
}
