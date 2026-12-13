package com.yasminalsham.shop;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;

import java.util.ArrayList;
import java.util.List;

/**
 * التطبيقات القديمة اللي حلّ محلها «ياسمين الشام». إذا ضلّت مركّبة بتشتغل مع الجديد
 * (مثلًا محطتين طباعة على نفس التابلت)، فالشاشة الرئيسية بتطلب حذفها بزر.
 * (لازم تكون بـ <queries> بالـ manifest وإلا أندرويد 11+ بيخبّيها.)
 */
public final class OldApps {
    public static final String[][] APPS = {
            {"com.yasminalsham.printbridge", "محطة طباعة ياسمين الشام (التفصيل)"},
            {"com.yasminalsham.alterationbridge", "محطة طباعة التعديلات"},
            {"com.yasminalsham.attendancebridge", "مزامنة حضور ياسمين الشام"},
            {"com.yasminalsham.whatsappbridge", "جسر واتساب"},
            {"com.yasminalsham.assistantbubble", "فقاعة المساعد"},
    };

    private OldApps() {}

    public static List<String> installed(Context context) {
        List<String> out = new ArrayList<>();
        PackageManager pm = context.getPackageManager();
        for (String[] app : APPS) {
            try {
                pm.getPackageInfo(app[0], 0);
                out.add(app[0]);
            } catch (PackageManager.NameNotFoundException ignored) {
            } catch (RuntimeException ignored) {
            }
        }
        return out;
    }

    public static String label(String packageName) {
        for (String[] app : APPS) if (app[0].equals(packageName)) return app[1];
        return packageName;
    }

    public static Intent uninstall(String packageName) {
        @SuppressWarnings("deprecation")
        Intent intent = new Intent(Intent.ACTION_DELETE, Uri.parse("package:" + packageName));
        return intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }
}
