// التحديث الذاتي لتطبيقات المحل على أندرويد (الفقاعة، جسر واتساب…): بدل ما ينبعت ملف APK لكل تحديث،
// التطبيق بيشيّك على الموقع، بينزّل النسخة الجديدة، وبيطلع إشعار «تحديث جديد — اضغط للتثبيت».
//
// النسخ بحاوية خاصة (app-updates): التطبيقات فيها مفاتيح سرية، فما في أي رابط عام.
//   <app>/latest.json            ← { versionCode, versionName, size, sha256, parts, notes, publishedAt }
//   <app>/<versionCode>/part-NNN ← الملف مقسوم قطع ≤ 4 ميغا (حدّ Vercel 4.5 للرد، وتنزيل الجوال المباشر من Supabase بينقطع)
// النشر من كمبيوتر المالك: scripts/app-updates/publish.mjs. التنزيل: src/app/api/app-updates/route.ts.
// يُحمَّل من الموقع ومن سكربتات node (بلا مسارات @/).

export const APP_UPDATES_BUCKET = 'app-updates'
/** التطبيقات اللي بتحدّث حالها: المفتاح = اسم الموديول بمجلد android/. */
export const UPDATABLE_APPS = {
  assistantbubble: { name: 'فقاعة المساعد', packageName: 'com.yasminalsham.assistantbubble' },
  whatsappbridge: { name: 'جسر واتساب', packageName: 'com.yasminalsham.whatsappbridge' },
  // التطبيق الموحّد لكل أجهزة المحل (android/yasmin): بيحل محل الطباعة والحضور والجسر والفقاعة.
  yasmin: { name: 'ياسمين الشام', packageName: 'com.yasminalsham.shop' },
} as const
export type UpdatableApp = keyof typeof UPDATABLE_APPS
export const isUpdatableApp = (value: unknown): value is UpdatableApp =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(UPDATABLE_APPS, value)

export const APP_UPDATE_PART_BYTES = 4 * 1024 * 1024
export const APP_UPDATE_MAX_PARTS = 50

export interface AppUpdateManifest {
  app: UpdatableApp
  versionCode: number
  versionName: string
  size: number
  sha256: string
  parts: number
  notes: string
  publishedAt: string
}

export const latestPath = (app: UpdatableApp) => `${app}/latest.json`
export const partPath = (app: UpdatableApp, versionCode: number, part: number) =>
  `${app}/${versionCode}/part-${String(part).padStart(3, '0')}`
/** الملف الكامل (لأول تركيب من «أجهزة المحل»): بس للتطبيق الموحّد. */
export const fullApkPath = (app: UpdatableApp, versionCode: number) => `${app}/${versionCode}/${app}.apk`

/** الرسالة الموقّعة: "<ts>.<app>.manifest" للسؤال عن آخر نسخة، و"<ts>.<app>.<versionCode>.<part>" لقطعة. */
export const manifestMessage = (ts: string, app: string) => `${ts}.${app}.manifest`
export const partMessage = (ts: string, app: string, versionCode: number, part: number) => `${ts}.${app}.${versionCode}.${part}`
