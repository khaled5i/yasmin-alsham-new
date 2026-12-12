package com.yasminalsham.whatsappbridge;

import android.Manifest;
import android.app.Notification;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.os.Bundle;
import android.provider.ContactsContract;
import android.service.notification.StatusBarNotification;

import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.json.JSONObject;

/**
 * إشعار واتساب (MessagingStyle) ⇒ رسائل للموقع.
 * واتساب يعيد نشر إشعار المحادثة بكل رسائلها غير المقروءة مع كل رسالة جديدة، فكل رسالة تأخذ مفتاحًا
 * ثابتًا (اسم المحادثة + الاتجاه + الوقت + النص) والتكرار يُرمى محليًا وبالموقع.
 * المجموعات والقنوات والحالات تُتجاهل؛ المحادثات الفردية فقط.
 */
final class NotificationParser {
    static final Set<String> PACKAGES = Set.of("com.whatsapp.w4b", "com.whatsapp");
    private static final Pattern JID = Pattern.compile("(\\d{8,15})@(s\\.whatsapp\\.net|c\\.us)");
    private static final Pattern NOT_PERSONAL = Pattern.compile("@(g\\.us|broadcast|newsletter)|status@");
    private static final Pattern PHONE_TITLE = Pattern.compile("^[+\\d][\\d\\s\\-()\\u200e\\u200f\\u202a\\u202c]{7,22}$");

    private NotificationParser() {}

    static List<JSONObject> parse(Context context, StatusBarNotification sbn) {
        List<JSONObject> out = new ArrayList<>();
        Notification notification = sbn.getNotification();
        if (notification == null || (notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return out;
        NotificationCompat.MessagingStyle style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notification);
        if (style == null || style.isGroupConversation()) return out;

        String tag = sbn.getTag() == null ? "" : sbn.getTag();
        String shortcut = notification.getShortcutId() == null ? "" : notification.getShortcutId();
        if (NOT_PERSONAL.matcher(tag + " " + shortcut).find()) return out;

        Bundle extras = notification.extras;
        CharSequence conversationTitle = style.getConversationTitle();
        CharSequence notificationTitle = extras == null ? null : extras.getCharSequence(Notification.EXTRA_TITLE);
        Person user = style.getUser();
        String userName = user == null || user.getName() == null ? "" : user.getName().toString();

        for (NotificationCompat.MessagingStyle.Message message : style.getMessages()) {
            try {
                Person sender = message.getPerson();
                String senderName = sender == null || sender.getName() == null ? "" : sender.getName().toString();
                boolean outgoing = sender == null || (!userName.isEmpty() && userName.equals(senderName));
                String title = clean(firstNonEmpty(conversationTitle, outgoing ? null : senderName, notificationTitle));
                if (title.isEmpty()) continue;

                String text = message.getText() == null ? "" : message.getText().toString().trim();
                String mime = message.getDataMimeType() == null ? "" : message.getDataMimeType();
                if (text.isEmpty() && mime.startsWith("image/")) text = "📷";
                if (text.isEmpty()) continue;
                long timestamp = message.getTimestamp() > 0 ? message.getTimestamp() : sbn.getPostTime();

                String[] phone = resolvePhone(context, tag, shortcut, sender, title);
                String direction = outgoing ? "out" : "in";
                JSONObject debug = new JSONObject().put("pkg", sbn.getPackageName()).put("how", phone[1]);
                if (!tag.isEmpty()) debug.put("tag", cut(tag));
                if (!shortcut.isEmpty()) debug.put("shortcut", cut(shortcut));
                if (sender != null && sender.getKey() != null) debug.put("personKey", cut(sender.getKey()));
                if (sender != null && sender.getUri() != null) debug.put("personUri", cut(sender.getUri()));

                JSONObject item = new JSONObject()
                        .put("key", sha256(title + "|" + direction + "|" + timestamp + "|" + text))
                        .put("title", title.length() > 160 ? title.substring(0, 160) : title)
                        .put("direction", direction)
                        .put("type", typeOf(text, mime))
                        .put("text", text.length() > 6000 ? text.substring(0, 6000) : text)
                        .put("sentAt", Store.iso(timestamp))
                        .put("debug", debug);
                if (!phone[0].isEmpty()) item.put("phone", phone[0]);
                out.add(item);
            } catch (Exception ignored) {
                // رسالة واحدة غريبة ما توقف البقية
            }
        }
        return out;
    }

    /** نوع الرسالة من رمز واتساب بأول النص (🎤 فويس، 📷 صورة…). */
    static String typeOf(String text, String mime) {
        if (mime.startsWith("image/")) return "image";
        String lower = text.toLowerCase(Locale.ROOT);
        if (text.startsWith("🎤") || lower.startsWith("voice message") || text.startsWith("رسالة صوتية")) return "audio";
        if (text.startsWith("🎵")) return "audio";
        if (text.startsWith("📷") || text.startsWith("🖼")) return "image";
        if (text.startsWith("🎥") || text.startsWith("📹") || text.startsWith("👾")) return "video";
        if (text.startsWith("📄") || text.startsWith("📎")) return "document";
        if (text.startsWith("📍") || text.startsWith("🗺")) return "location";
        if (text.startsWith("👤")) return "contacts";
        if (lower.startsWith("sticker") || text.startsWith("ملصق")) return "sticker";
        return "text";
    }

    /** { رقم دولي بلا + أو "", كيف عرفناه } */
    static String[] resolvePhone(Context context, String tag, String shortcut, Person sender, String title) {
        for (String[] source : new String[][] {
                {tag, "tag"}, {shortcut, "shortcut"},
                {sender == null ? null : sender.getKey(), "personKey"}, {sender == null ? null : sender.getUri(), "personUri"}}) {
            if (source[0] == null) continue;
            Matcher jid = JID.matcher(source[0]);
            if (jid.find()) return new String[] {jid.group(1), source[1]};
            if (source[0].startsWith("tel:")) {
                String phone = normalize(source[0].substring(4));
                if (!phone.isEmpty()) return new String[] {phone, source[1]};
            }
        }
        if (PHONE_TITLE.matcher(title).matches()) {
            String phone = normalize(title);
            if (!phone.isEmpty()) return new String[] {phone, "title"};
        }
        String fromContacts = contactNumber(context, title);
        if (!fromContacts.isEmpty()) return new String[] {fromContacts, "contacts"};
        return new String[] {"", "none"};
    }

    /** رقم الاسم بجهات اتصال الجوال، فقط إذا الاسم إله رقم واحد. */
    private static String contactNumber(Context context, String name) {
        if (context.checkSelfPermission(Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) return "";
        Set<String> numbers = new LinkedHashSet<>();
        try (Cursor cursor = context.getContentResolver().query(ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                new String[] {ContactsContract.CommonDataKinds.Phone.NUMBER},
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " = ?", new String[] {name}, null)) {
            while (cursor != null && cursor.moveToNext()) {
                String phone = normalize(cursor.getString(0));
                if (!phone.isEmpty()) numbers.add(phone);
            }
        } catch (Exception error) {
            return "";
        }
        return numbers.size() == 1 ? numbers.iterator().next() : "";
    }

    /** 0551234567 / +966 55 123 4567 / 00966… ⇒ 966551234567 */
    static String normalize(String raw) {
        if (raw == null) return "";
        String digits = raw.replaceAll("\\D", "");
        if (digits.startsWith("00")) digits = digits.substring(2);
        if (digits.length() == 10 && digits.startsWith("05")) digits = "966" + digits.substring(1);
        else if (digits.length() == 9 && digits.startsWith("5")) digits = "966" + digits;
        return digits.length() >= 8 && digits.length() <= 15 ? digits : "";
    }

    private static String firstNonEmpty(CharSequence... values) {
        for (CharSequence value : values) if (value != null && value.toString().trim().length() > 0) return value.toString();
        return "";
    }

    /** واتساب يحط علامات اتجاه حول الأرقام والأسماء. */
    private static String clean(String value) {
        return value.replaceAll("[\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]", "").trim();
    }

    private static String cut(String value) {
        return value.length() > 300 ? value.substring(0, 300) : value;
    }

    static String sha256(String value) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        StringBuilder hex = new StringBuilder();
        for (byte b : digest) hex.append(String.format(Locale.ROOT, "%02x", b));
        return hex.toString();
    }
}
