package com.yasminalsham.shop;

import android.app.NotificationManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.PowerManager;

import com.yasminalsham.selfupdate.SelfUpdate;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.List;

/** اللي بيشوفه المدير بصفحة «أجهزة المحل» عن هالجهاز. */
final class Report {
    private Report() {}

    static JSONObject build(Context context) throws JSONException {
        JSONObject report = DeviceLink.deviceInfo(context);
        report.put("versionCode", BuildConfig.VERSION_CODE);
        report.put("tasks", Tasks.report(context));
        report.put("update", SelfUpdate.lastStatus(context));
        String ready = SelfUpdate.readyVersion(context, BuildConfig.VERSION_CODE);
        if (ready != null) report.put("updateReady", ready);
        report.put("permissions", permissions(context));
        report.put("oldApps", new JSONArray(OldApps.installed(context)));
        List<String> log = Log.lines(context);
        JSONArray lines = new JSONArray();
        for (int i = 0; i < Math.min(8, log.size()); i++) lines.put(log.get(i));
        report.put("log", lines);
        return report;
    }

    static JSONObject permissions(Context context) throws JSONException {
        JSONObject out = new JSONObject();
        PowerManager power = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        out.put("battery", power == null || Build.VERSION.SDK_INT < 23 || power.isIgnoringBatteryOptimizations(context.getPackageName()));
        out.put("installUpdates", Build.VERSION.SDK_INT < 26 || context.getPackageManager().canRequestPackageInstalls());
        boolean notifications = true;
        if (Build.VERSION.SDK_INT >= 33) {
            notifications = context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        } else {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null && Build.VERSION.SDK_INT >= 24) notifications = manager.areNotificationsEnabled();
        }
        out.put("notifications", notifications);
        return out;
    }
}
