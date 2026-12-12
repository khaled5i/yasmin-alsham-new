package com.yasminalsham.whatsappbridge;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.io.File;
import java.io.FileInputStream;
import java.util.List;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * دورة سريعة (عند كل إشعار واتساب + كل 15 دقيقة): الرسائل بالطابور ⇒ الموقع، الفويسات الجديدة ⇒ التخزين، ثم نبضة.
 * أي فشل يبقي الشي بمكانه للدورة الجاية.
 */
public final class SyncWorker extends Worker {
    private static final int BATCH = 200;
    private static final int VOICES_PER_RUN = 80;
    /** نفس حدّ قطعة الرفع عبر الموقع. */
    private static final long VOICE_MAX_BYTES = BackupWorker.PART_BYTES;
    /** الفويس اللي لسا عم ينكتب ما نلمسه. */
    private static final long VOICE_SETTLE_MS = 8_000;

    public SyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        boolean failed = false;
        com.yasminalsham.selfupdate.SelfUpdate.maybeCheck(context, Updates.config(), 0);
        try {
            flushMessages(context);
            Store.ok(context, "sync");
        } catch (Exception error) {
            Store.error(context, "sync", error);
            failed = true;
        }
        try {
            uploadVoices(context);
            Store.ok(context, "voice");
        } catch (Exception error) {
            Store.error(context, "voice", error);
            failed = true;
        }
        try {
            Api.post(new JSONObject().put("step", "ping").put("stats", Store.stats(context)));
        } catch (Exception ignored) { /* النبضة مش ضرورية */ }
        return failed && getRunAttemptCount() < 5 ? Result.retry() : Result.success();
    }

    /** دورتين بنفس الوقت (إشعار + دورية) ما لازم يرسلوا نفس الدفعة ويحذفوا مرتين. */
    static synchronized void flushMessages(Context context) throws Exception {
        while (true) {
            List<JSONObject> batch = Store.peek(context, BATCH);
            if (batch.isEmpty()) return;
            JSONArray messages = new JSONArray();
            for (JSONObject message : batch) messages.put(message);
            Api.post(new JSONObject().put("step", "messages").put("messages", messages));
            Store.drop(context, batch.size());
        }
    }

    static synchronized void uploadVoices(Context context) throws Exception {
        if (!WaFiles.canRead()) return;
        long now = System.currentTimeMillis();
        int done = 0;
        for (File file : WaFiles.voiceNotes(Store.VOICE_START_MS)) {
            if (done >= VOICES_PER_RUN) break;
            String name = file.getName();
            if (Store.voiceDone(context, name) || now - file.lastModified() < VOICE_SETTLE_MS) continue;
            long size = file.length();
            if (size > VOICE_MAX_BYTES) { Store.markVoice(context, name); continue; } // أطول من 45 دقيقة تقريبًا: نتركه
            byte[] data = new byte[(int) size];
            try (FileInputStream input = new FileInputStream(file)) {
                int read = 0;
                while (read < data.length) {
                    int step = input.read(data, read, data.length - read);
                    if (step < 0) throw new java.io.IOException("الفويس انقص أثناء القراءة: " + name);
                    read += step;
                }
            }
            Api.upload("voice", name, data);
            Api.post(new JSONObject().put("step", "voice-done").put("name", name).put("savedAt", Store.iso(file.lastModified())));
            Store.markVoice(context, name);
            done++;
        }
    }
}
