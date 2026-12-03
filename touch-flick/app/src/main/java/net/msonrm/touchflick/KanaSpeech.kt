package net.msonrm.touchflick

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/**
 * IME 用の、ノイズなしの かな文 → 読み上げ → 音声認識。
 * 検証画面（MainActivity）と同じ仕組みを、一回ぶんだけ短くまとめたもの。
 * 読み上げは等速、音声は待たずに一気に送る（実機で、一気に送ると認識が 4 秒ほどから
 * 0.3〜0.5 秒ほどに縮み、読み上げを速くしてもほぼ変わらなかったため）。
 * 呼び出しも結果もメインスレッド。
 */
class KanaSpeech(private val context: Context) {

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var ttsError: String? = null
    private var recognizer: SpeechRecognizer? = null
    private var readEnd: ParcelFileDescriptor? = null
    private var timeout: Runnable? = null

    init {
        tts = TextToSpeech(context) { code ->
            main.post {
                val t = tts ?: return@post
                if (code != TextToSpeech.SUCCESS) {
                    ttsError = "読み上げエンジンを起動できません"
                } else {
                    val lang = t.setLanguage(Locale.JAPAN)
                    if (lang == TextToSpeech.LANG_MISSING_DATA || lang == TextToSpeech.LANG_NOT_SUPPORTED) {
                        ttsError = "読み上げが日本語に対応していません"
                    } else ttsReady = true
                }
            }
        }
    }

    fun release() {
        stop()
        tts?.shutdown()
        tts = null
        worker.shutdownNow()
    }

    fun stop() {
        timeout?.let { main.removeCallbacks(it) }
        timeout = null
        recognizer?.let { it.cancel(); it.destroy() }
        recognizer = null
        try { readEnd?.close() } catch (_: IOException) {}
        readEnd = null
    }

    /**
     * kana を認識して、一番の候補を返す。最終結果が空なら最後の途中結果を使う。
     * 失敗したら text=null と理由。
     */
    fun recognize(
        kana: String,
        rate: Float = 1f,
        feed: Float = 0f,
        tail: Float = 1.5f,
        done: (text: String?, reason: String?) -> Unit,
    ) {
        stop()
        val t = tts
        if (t == null || !ttsReady) {
            done(null, ttsError ?: "読み上げエンジンの準備中です")
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            done(null, "音声認識サービスが見つかりません")
            return
        }
        val file = File(context.cacheDir, "ime_tts.wav")
        file.delete()
        val id = "ime" + SystemClock.elapsedRealtime()
        t.setSpeechRate(rate)
        t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) {
                if (utteranceId != id) return
                worker.execute {
                    try {
                        val wav = readWav(file)
                        val pcm = toPcm(resample(wav.samples, wav.sampleRate, RATE), tail)
                        main.post { listen(pcm, feed, done) }
                    } catch (e: Exception) {
                        main.post { done(null, "読み上げ音声を読めません") }
                    }
                }
            }
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) { onError(utteranceId, -1) }
            override fun onError(utteranceId: String?, errorCode: Int) {
                if (utteranceId != id) return
                main.post { done(null, "読み上げに失敗しました（$errorCode）") }
            }
        })
        if (t.synthesizeToFile(toKatakana(kana), Bundle(), file, id) != TextToSpeech.SUCCESS) {
            done(null, "読み上げを開始できません")
        }
    }

    /** 前後に無音の余白をつけて 16bit PCM にする。 */
    private fun toPcm(sig: FloatArray, tailSec: Float): ByteArray {
        val head = (RATE * 0.3).toInt()
        val tail = (RATE * tailSec).toInt()
        val bb = ByteBuffer.allocate((head + sig.size + tail) * 2).order(ByteOrder.LITTLE_ENDIAN)
        repeat(head) { bb.putShort(0) }
        for (s in sig) bb.putShort((s.coerceIn(-1f, 1f) * 32767f).roundToInt().toShort())
        repeat(tail) { bb.putShort(0) }
        return bb.array()
    }

    private fun listen(pcm: ByteArray, feed: Float, done: (String?, String?) -> Unit) {
        val rec = SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = rec
        val pipe = ParcelFileDescriptor.createPipe()
        readEnd = pipe[0]
        val writeEnd = pipe[1]
        var finished = false
        var lastPartial = ""
        fun finish(text: String?, reason: String?) {
            if (finished) return
            finished = true
            stop()
            done(text, reason)
        }
        rec.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partialResults: Bundle?) {
                val p = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                if (!p.isNullOrBlank()) lastPartial = p
            }
            override fun onResults(results: Bundle?) {
                val best = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    ?.firstOrNull { it.isNotBlank() }
                when {
                    best != null -> finish(best, null)
                    lastPartial.isNotEmpty() -> finish(lastPartial, null)
                    else -> finish(null, "聞き取れませんでした")
                }
            }
            override fun onError(error: Int) {
                if (lastPartial.isNotEmpty()) { finish(lastPartial, null); return }
                val why = when (error) {
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
                        "マイクの許可がありません。アプリ「雑フリック検証」を開いて許可してください"
                    SpeechRecognizer.ERROR_NO_MATCH -> "聞き取れませんでした"
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "通信できませんでした"
                    else -> "認識エラー（$error）"
                }
                finish(null, why)
            }
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ja-JP")
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0])
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, RATE)
        }
        rec.startListening(intent)
        // 選んだ速さで流す（実時間・2倍・4倍・一気）
        Thread {
            try {
                ParcelFileDescriptor.AutoCloseOutputStream(writeEnd).use { os ->
                    writePaced(os, pcm, RATE, feed)
                }
            } catch (_: IOException) {
            } catch (_: InterruptedException) {
            }
        }.apply { isDaemon = true; start() }
        val tm = Runnable { finish(lastPartial.ifEmpty { null }, if (lastPartial.isEmpty()) "時間切れ" else null) }
        timeout = tm
        main.postDelayed(tm, 20_000)
    }

    companion object {
        const val RATE = 16000
    }
}
