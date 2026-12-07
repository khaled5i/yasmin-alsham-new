package com.yasminalsham.assistantbubble;

import android.content.Context;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import java.io.File;

/**
 * تسجيل أمر صوتي (m4a/AAC) مع إيقاف تلقائي: سكوت بعد الكلام، أو دقيقة، أو لا كلام خلال 8 ثوانٍ.
 * يُستعمل في VoiceActivity (ضغطة مطوّلة على الفقاعة) والنافذة الصغيرة (زر المايك). كل الاستدعاءات على الخيط الرئيسي.
 */
final class VoiceRecorder {
    interface Listener {
        /** 0..1 لتحريك مؤشر الصوت */
        void level(float level);
        /** انتهى التسجيل وفيه كلام: الملف جاهز للإرسال */
        void finished(File file);
        void failed(String message);
    }

    private static final long MAX_MS = 60_000;
    private static final long SILENCE_MS = 1_800;
    private static final long NO_SPEECH_MS = 8_000;
    private static final int SPEECH_LEVEL = 2_200;
    private static final int QUIET_LEVEL = 1_100;
    private static final long MIN_MS = 700;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Context context;
    private final Listener listener;
    private MediaRecorder recorder;
    private File file;
    private long startedAt;
    private long lastLoud;
    private boolean heard;

    VoiceRecorder(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
    }

    boolean isRecording() { return recorder != null; }

    @SuppressWarnings("deprecation")
    void start() {
        if (recorder != null) return;
        try {
            file = new File(context.getCacheDir(), "voice-" + System.currentTimeMillis() + ".m4a");
            recorder = Build.VERSION.SDK_INT >= 31 ? new MediaRecorder(context) : new MediaRecorder();
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC);
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            recorder.setAudioSamplingRate(16_000);
            recorder.setAudioEncodingBitRate(48_000);
            recorder.setOutputFile(file.getAbsolutePath());
            recorder.prepare();
            recorder.start();
        } catch (Exception error) {
            release();
            listener.failed("المايك مشغول أو ما اشتغل.");
            return;
        }
        startedAt = System.currentTimeMillis();
        lastLoud = startedAt;
        heard = false;
        main.post(meter);
    }

    private final Runnable meter = new Runnable() {
        @Override public void run() {
            if (recorder == null) return;
            long now = System.currentTimeMillis();
            int amplitude;
            try { amplitude = recorder.getMaxAmplitude(); } catch (Exception error) { amplitude = 0; }
            if (amplitude > SPEECH_LEVEL) heard = true;
            if (amplitude > QUIET_LEVEL) lastLoud = now;
            listener.level(Math.min(1f, amplitude / 9000f));
            if (now - startedAt > MAX_MS || heard && now - lastLoud > SILENCE_MS) { stop(); return; }
            if (!heard && now - startedAt > NO_SPEECH_MS) {
                cancel();
                listener.failed("ما سمعت شي. احكي أقرب للجوال.");
                return;
            }
            main.postDelayed(this, 100);
        }
    };

    /** إيقاف وإرسال الملف (إن كان أطول من لحظة). */
    void stop() {
        if (recorder == null) return;
        main.removeCallbacks(meter);
        long length = System.currentTimeMillis() - startedAt;
        release();
        if (length < MIN_MS) { delete(); listener.failed("قصير كتير. احكي أمرك."); return; }
        listener.finished(file);
    }

    /** إلغاء بلا إرسال. */
    void cancel() {
        main.removeCallbacks(meter);
        release();
        delete();
    }

    void delete() {
        if (file != null) //noinspection ResultOfMethodCallIgnored
            file.delete();
    }

    private void release() {
        if (recorder == null) return;
        try { recorder.stop(); } catch (Exception ignored) { /* أقصر من اللازم */ }
        try { recorder.release(); } catch (Exception ignored) { /* */ }
        recorder = null;
    }
}
