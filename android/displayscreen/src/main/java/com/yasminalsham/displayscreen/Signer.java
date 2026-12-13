package com.yasminalsham.displayscreen;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * نفس حسابات src/lib/server/display-screen.ts: اسم القناة مشتق من السر، وكل رسالة موقّعة HMAC-SHA256.
 * رسالة بلا توقيع صحيح (حدا عرف مفتاح Supabase العام وبعت عالقناة) تنرمى.
 */
final class Signer {
    private Signer() {}

    static boolean configured() {
        return BuildConfig.DISPLAY_SECRET != null && BuildConfig.DISPLAY_SECRET.length() >= 32;
    }

    static String topic() {
        return "display-" + hmacHex("yasmin-display-topic").substring(0, 24);
    }

    static boolean verify(String data, String signature) {
        if (!configured() || data == null || signature == null) return false;
        byte[] expected = hmacHex(data).getBytes(StandardCharsets.US_ASCII);
        byte[] given = signature.toLowerCase(Locale.ROOT).getBytes(StandardCharsets.US_ASCII);
        return MessageDigest.isEqual(expected, given);
    }

    private static String hmacHex(String text) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(BuildConfig.DISPLAY_SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] digest = mac.doFinal(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder builder = new StringBuilder(digest.length * 2);
            for (byte value : digest) builder.append(String.format(Locale.ROOT, "%02x", value));
            return builder.toString();
        } catch (Exception error) {
            throw new IllegalStateException(error);
        }
    }
}
