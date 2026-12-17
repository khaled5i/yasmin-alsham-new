// جسر واتساب المؤقت: جوال المحل (android/whatsappbridge) ⇒ الموقع، لحين موافقة Meta.
// ثوابت مشتركة بين المسار (src/app/api/whatsapp/device/route.ts) وجسر المالك (scripts/whatsapp/device-sync.mjs)
// وأدوات المساعد. بلا مسارات @/ لأن الجسر يحمّلها مباشرة.

/** صفوف whatsapp_messages الملتقطة من إشعارات جوال المحل. */
export const DEVICE_PHONE_ID = 'device'
/** صفوف مستوردة من نسخة الجوال الاحتياطية (كاملة، بالاتجاهين). */
export const BACKUP_PHONE_ID = 'backup'
/** رقم المحل كما يظهر (نفس صفوف النسخة الاحتياطية). */
export const SHOP_BUSINESS_NUMBER = '966598862609'

/** صفوف ليست من الربط الرسمي: قراءة فقط، ولا تفتح نافذة الرد من رقم المحل. */
export const OFFLINE_PHONE_IDS = [DEVICE_PHONE_ID, BACKUP_PHONE_ID] as const
export const isOfflinePhoneId = (phoneNumberId: string | null | undefined) =>
  phoneNumberId === DEVICE_PHONE_ID || phoneNumberId === BACKUP_PHONE_ID

/** الحاوية الخاصة: voice/<اسم ملف واتساب>، backups/<يوم>/<جزء>، status/heartbeat.json */
export const DEVICE_BUCKET = 'whatsapp-device'
/** الجوال يرفع عبر /api/whatsapp/device/upload/ (حدّ جسم الطلب على Vercel 4.5 ميغا): قطع 4 ميغا. */
export const DEVICE_PART_BYTES = 4 * 1024 * 1024
export const DEVICE_VOICE_MAX_BYTES = DEVICE_PART_BYTES
export const DEVICE_MAX_PARTS = 999

/** PTT-20261207-WA0034.opus — نفس اسم الملف في message_media.file_path بالنسخة الاحتياطية. */
export const VOICE_FILE_RE = /^PTT-\d{8}-WA\d{3,6}\.(opus|ogg|m4a|aac|amr)$/i
export const voiceStoragePath = (fileName: string) => `voice/${fileName}`

/** يوم النسخة الاحتياطية (yyyy-mm-dd-<ثواني آخر تعديل>) حتى لا تختلط نسختان بنفس اليوم. */
export const BACKUP_ID_RE = /^\d{4}-\d{2}-\d{2}-\d{6,12}$/
export const backupPartPath = (backupId: string, part: number) => `backups/${backupId}/part-${String(part).padStart(3, '0')}`
export const BACKUP_PART_NAME_RE = /^part-\d{3}$/
export const backupManifestPath = (backupId: string) => `backups/${backupId}/manifest.json`

/**
 * من ديسمبر 2026 واتساب للأعمال يكتب النسخة الكاملة (msgstore.db.crypt15) نادرًا، وكل ليلة ملفًا صغيرًا
 * بتغييرات اليوم: Databases/msgstore-increment-<n>.db.crypt15. الجوال يرفع كل واحد كما هو (قطعة وحدة):
 * increments/<backupId للنسخة الكاملة>/increment-<n بأربع خانات>-<ثواني آخر تعديل>.crypt15
 * والاسم المرسَل: <backupId>/increment-<n>-<ثواني>.
 */
export const INCREMENT_NAME_RE = /^increment-(\d{1,4})-(\d{6,12})$/
export const incrementPath = (backupId: string, index: number, modifiedSeconds: number) =>
  `increments/${backupId}/increment-${String(index).padStart(4, '0')}-${modifiedSeconds}.crypt15`
export const HEARTBEAT_PATH = 'status/heartbeat.json'
