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
 * 濁点・半濁点・小書き・長音・促音のキーはない。左下は「拗音・っ」キーで、
 * 押すたびに直前の字を順に変える（か→かっ→きゃ→きゃっ→か）。拗音は
 * あ段→ゃ、う段→ゅ、お段→ょ。拗音にならない字は 字→字っ→字 と回る。「ん」は変えない。
 * 右下は一字消す。
 *
 * フリックの向き: 中央=あ段、左=い段、上=う段、右=え段、下=お段。
 */
class FlickPad(
    context: Context,
    private val onKana: (String) -> Unit,
    private val onYoon: () -> Unit,
    private val onBackspace: () -> Unit,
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
            Action("拗音・っ", "か→かっ→きゃ") { onYoon() }, Kana("わをん  "), Action("消す", "⌫") { onBackspace() },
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
    private class Action(val label: String, val sub: String, val run: () -> Unit) : Key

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
            height = dp(58)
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
            is Action -> {
                text = "${key.label}\n${key.sub}"
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                setOnTouchListener { v, e ->
                    when (e.actionMasked) {
                        MotionEvent.ACTION_DOWN -> {
                            v.parent?.requestDisallowInterceptTouchEvent(true)
                            background = keyBackground(true)
                            true
                        }
                        MotionEvent.ACTION_UP -> {
                            background = keyBackground(false)
                            v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                            key.run()
                            true
                        }
                        MotionEvent.ACTION_CANCEL -> { background = keyBackground(false); true }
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

/** 拗音形（きゃ）から元の字（か）へ。 */
private val YOON_BACK: Map<String, Char> = YOON.entries.associate { (k, v) -> v to k }

private fun isKana(c: Char) = c in 'ぁ'..'ゖ' && c != 'っ' && c != 'ん' &&
    c !in "ぁぃぅぇぉゃゅょゎゕゖ"

/**
 * 左下キーの順送り。カーソルの前の文字列を見て、末尾から何字を何に置き換えるかを返す。
 * か → かっ → きゃ → きゃっ → か。拗音にならない字は き → きっ → き。
 * 変えられないときは null。
 */
fun cycleSmall(before: CharSequence): Pair<Int, String>? {
    val n = before.length
    if (n == 0) return null
    fun tail(k: Int) = if (n >= k) before.subSequence(n - k, n).toString() else ""
    // きゃっ → か
    if (tail(1) == "っ" && n >= 3) YOON_BACK[tail(3).dropLast(1)]?.let { return 3 to it.toString() }
    // きゃ → きゃっ
    if (n >= 2 && YOON_BACK.containsKey(tail(2))) return 0 to "っ"
    // かっ → きゃ、きっ → き
    if (tail(1) == "っ" && n >= 2 && isKana(before[n - 2])) {
        val c = before[n - 2]
        return toYoon(c)?.let { 2 to it } ?: (2 to c.toString())
    }
    // か → かっ
    if (isKana(before[n - 1])) return 0 to "っ"
    return null
}
