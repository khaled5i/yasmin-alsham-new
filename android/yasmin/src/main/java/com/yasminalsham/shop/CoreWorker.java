package com.yasminalsham.shop;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.util.concurrent.TimeUnit;

/**
 * شبكة أمان كل 15 دقيقة: إذا أندرويد سكّر القلب (CoreService)، بيرجّعه، وبيعمل دورة اتصال بنفسه
 * حتى لو ما قدر يرجّعه (بعض الأجهزة بتمنع تشغيل خدمة من الخلفية).
 */
public final class CoreWorker extends Worker {
    private static final String NAME = "shop-core-safety";

    public CoreWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    public static void schedule(Context context) {
        androidx.work.WorkManager.getInstance(context).enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.KEEP,
                new PeriodicWorkRequest.Builder(CoreWorker.class, 15, TimeUnit.MINUTES).build());
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        if (!CoreService.isRunning()) {
            CoreService.start(context);
            if (DeviceLink.isLinked(context)) DeviceLink.sync(context);
            Tasks.ensureAll(context);
        }
        return Result.success();
    }
}
