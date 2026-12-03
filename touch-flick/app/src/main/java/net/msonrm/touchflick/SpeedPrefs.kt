package net.msonrm.touchflick

import android.content.Context

/**
 * 認識を速くする実験の設定（検証画面だけ）。IME は等速・一気送りに固定。
 * - 読み上げ速度: TextToSpeech.setSpeechRate に渡す倍率
 * - 送る速さ: 音声をパイプに流す速さ（実時間の何倍か）。0 は待たずに一気に送る
 * - 末尾の無音: 読み上げのあとに足す無音の秒数（終わりの判定を待つ分）
 */
object SpeedPrefs {
    val RATES = listOf(1.0f, 1.25f, 1.5f, 2.0f)
    val FEEDS = listOf(1f, 2f, 4f, 0f)
    val TAILS = listOf(1.5f, 0.8f, 0.4f)

    private const val NAME = "speed"

    private fun prefs(c: Context) = c.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    fun rate(c: Context) = prefs(c).getFloat("rate", 1.0f)
    fun feed(c: Context) = prefs(c).getFloat("feed", 0f)
    fun tail(c: Context) = prefs(c).getFloat("tail", 1.5f)

    fun setRate(c: Context, v: Float) = prefs(c).edit().putFloat("rate", v).apply()
    fun setFeed(c: Context, v: Float) = prefs(c).edit().putFloat("feed", v).apply()
    fun setTail(c: Context, v: Float) = prefs(c).edit().putFloat("tail", v).apply()

    fun rateLabel(v: Float) = "%s倍".format(fmt(v))
    fun feedLabel(v: Float) = if (v == 0f) "一気" else if (v == 1f) "実時間" else "${fmt(v)}倍"
    fun tailLabel(v: Float) = "${fmt(v)}秒"

    private fun fmt(v: Float) = if (v == v.toInt().toFloat()) v.toInt().toString() else v.toString()
}

/**
 * pcm をパイプに書く。feed は実時間の何倍で流すか（0 は待たない）。
 * 書いたバイト数を onProgress で知らせる。相手が閉じたら IOException。
 */
fun writePaced(os: java.io.OutputStream, pcm: ByteArray, rate: Int, feed: Float, onProgress: (Int) -> Unit = {}) {
    var off = 0
    val chunk = rate / 10 * 2 // 100ms ぶん
    val t0 = android.os.SystemClock.elapsedRealtime()
    while (off < pcm.size) {
        val n = minOf(chunk, pcm.size - off)
        os.write(pcm, off, n)
        off += n
        onProgress(off)
        if (feed > 0f) {
            // off バイト = off/2/rate 秒ぶんの音声。それを feed 倍の速さで流す
            val due = t0 + (off / 2 * 1000L / rate / feed).toLong()
            val wait = due - android.os.SystemClock.elapsedRealtime()
            if (wait > 0) Thread.sleep(wait)
        }
    }
    os.flush()
}

/**
 * 読み上げに渡す直前に、ひらがなをカタカナにする（ゔ→ヴ も）。
 * ひらがなのままだと「そふと」の ふ が無声化して聞こえず「相当」になったりする。
 * カタカナなら外来語は字のとおり読まれるが、助詞の は・へ も字のとおり（ハ・ヘ）読まれるので、
 * 助詞は音で打つ（きょうわ、がっこうえ）。を はそのままでよい（オと読まれる）。
 */
fun toKatakana(s: CharSequence): String = buildString(s.length) {
    for (c in s) append(if (c in '\u3041'..'\u3096') c + 0x60 else c)
}
