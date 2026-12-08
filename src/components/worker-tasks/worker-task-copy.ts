/**
 * نصوص مهام العامل بثلاث لغات (الهندية لغة العمال الافتراضية) — 8 ديسمبر 2026.
 */
import type { DashboardLanguage } from '@/hooks/useTranslation'

type Copy = Record<DashboardLanguage, string>
type Fn<A extends unknown[]> = Record<DashboardLanguage, (...args: A) => string>

export const pickCopy = (language: DashboardLanguage, copy: Copy) => copy[language]

export const ALTERATION_TYPE_COPY: Record<string, Copy> = {
  first_proof: { ar: 'تعديل البروفا الأولى', en: 'First proof alteration', hi: 'पहले प्रूफ़ का बदलाव' },
  second_proof: { ar: 'تعديل البروفا الثانية', en: 'Second proof alteration', hi: 'दूसरे प्रूफ़ का बदलाव' },
  after_delivery: { ar: 'تعديل بعد التسليم', en: 'After-delivery alteration', hi: 'डिलीवरी के बाद का बदलाव' },
}

export const TASK_COPY = {
  alterationsTitle: { ar: 'تعديلات تحتاج زر «انتهى التعديل»', en: 'Alterations — press when finished', hi: 'बदलाव — पूरा होते ही बटन दबाएँ' },
  alterationNo: { ar: 'تعديل رقم', en: 'Alteration no.', hi: 'बदलाव नंबर' },
  addedOn: { ar: 'أُضيف', en: 'Added', hi: 'जोड़ा गया' },
  markDone: { ar: 'انتهى التعديل', en: 'Alteration finished', hi: 'बदलाव पूरा हुआ' },
  doneUndo: { ar: 'انتهى ✓ — اضغط للتراجع', en: 'Finished ✓ — tap to undo', hi: 'पूरा हुआ ✓ — वापस लेने के लिए दबाएँ' },
  doneSaved: { ar: 'تم تسجيل انتهاء التعديل', en: 'Alteration marked finished', hi: 'बदलाव पूरा दर्ज हो गया' },
  undoSaved: { ar: 'تم التراجع', en: 'Undone', hi: 'वापस ले लिया' },
  saveError: { ar: 'ما انحفظ، جرّب مرة ثانية', en: 'Not saved, try again', hi: 'सेव नहीं हुआ, फिर से कोशिश करें' },
  returnedBanner: {
    ar: 'هذا الفستان كان منتهياً وجاءه تعديل جديد. بعد ما تخلّص التعديل اضغط «انتهى التعديل».',
    en: 'This dress was finished and a new alteration came. When you finish it, press “Alteration finished”.',
    hi: 'यह ड्रेस पूरी हो चुकी थी और इस पर नया बदलाव आया है। बदलाव पूरा होते ही “बदलाव पूरा हुआ” दबाएँ।',
  },
  dueToday: { ar: 'اليوم موعد تسليم الفستان — عند الانتهاء اضغط «إنهاء الطلب»', en: 'Dress delivery is today — press “Complete order” when done', hi: 'आज ड्रेस की डिलीवरी है — पूरा होते ही “ऑर्डर पूरा करें” दबाएँ' },
  duePassed: { ar: 'فات موعد تسليم الفستان — عند الانتهاء اضغط «إنهاء الطلب»', en: 'Dress delivery date has passed — press “Complete order” when done', hi: 'ड्रेस की डिलीवरी की तारीख निकल गई — पूरा होते ही “ऑर्डर पूरा करें” दबाएँ' },

  // منع الإنهاء
  blockSecondProofTitle: { ar: 'لا يمكن إنهاء الفستان', en: 'You cannot finish this dress', hi: 'यह ड्रेस पूरी नहीं हो सकती' },
  blockSecondProof: {
    ar: 'من غير الممكن أن يكون الفستان منتهياً والبروفا الثانية لم تنتهِ. اضغط أولاً «البروفا الثانية جاهزة» في وقتها الحقيقي.',
    en: 'The dress cannot be finished while the second proof is not finished. First press “Second proof ready” at the real time it was ready.',
    hi: 'जब तक दूसरा प्रूफ़ पूरा नहीं हुआ, ड्रेस पूरी नहीं हो सकती। पहले “दूसरा प्रूफ़ तैयार” बटन दबाएँ — उसी समय जब प्रूफ़ सच में तैयार हुआ।',
  },
  blockSecondProofAlteration: {
    ar: 'في تعديل على البروفا الثانية لسا ما علّمت إنه انتهى. اضغط «انتهى التعديل» أولاً، وبعدها أنهِ الفستان.',
    en: 'A second-proof alteration is not marked finished. Press “Alteration finished” first, then finish the dress.',
    hi: 'दूसरे प्रूफ़ का एक बदलाव अभी पूरा दर्ज नहीं हुआ है। पहले “बदलाव पूरा हुआ” दबाएँ, फिर ड्रेस पूरी करें।',
  },
  understood: { ar: 'فهمت', en: 'Understood', hi: 'समझ गया' },

  // نوافذ التذكير
  reminderBadge: { ar: 'تذكير', en: 'Reminder', hi: 'रिमाइंडर' },
  warningBadge: { ar: 'تنبيه مهم', en: 'Important', hi: 'ज़रूरी चेतावनी' },
  order: { ar: 'طلب', en: 'Order', hi: 'ऑर्डर' },
  spuTitle: { ar: 'البروفا الثانية انتهت وأنت ما علّمت الزر!', en: 'The second proof is over and you did not press the button!', hi: 'दूसरा प्रूफ़ हो चुका है और आपने बटन नहीं दबाया!' },
  spuBody: {
    ar: 'انضاف تعديل على البروفا الثانية لهالفستان، يعني البروفا الثانية خلصت والزبونة قاست، بس أنت ما ضغطت «البروفا الثانية جاهزة». ليش ما علّمته؟ رجاءً التزم تضغط الزر بنفس الوقت اللي تخلص فيه البروفا فعلاً، تجنباً للمشاكل.',
    en: 'A second-proof alteration was added to this dress, so the second proof is already finished and the customer tried it on — but you never pressed “Second proof ready”. Why not? Please always press the button at the moment the proof is really finished, to avoid problems.',
    hi: 'इस ड्रेस पर दूसरे प्रूफ़ का बदलाव आ गया है, यानी दूसरा प्रूफ़ पूरा हो चुका है और ग्राहक ने पहनकर देख लिया — लेकिन आपने “दूसरा प्रूफ़ तैयार” बटन नहीं दबाया। क्यों नहीं दबाया? कृपया हमेशा उसी समय बटन दबाएँ जब प्रूफ़ सच में पूरा हो, ताकि कोई दिक्कत न हो।',
  },
  spuAction: { ar: 'فهمت — علّمها الآن', en: 'Understood — mark it now', hi: 'समझ गया — अभी दर्ज करें' },
  spdTodayTitle: { ar: 'اليوم موعد البروفا الثانية', en: 'Today is the second proof date', hi: 'आज दूसरे प्रूफ़ की तारीख है' },
  spdLateTitle: { ar: 'فات موعد البروفا الثانية', en: 'The second proof date has passed', hi: 'दूसरे प्रूफ़ की तारीख निकल गई' },
  spdBody: { ar: 'هل خلّصت البروفا الثانية لهالزبونة؟', en: 'Have you finished the second proof for this customer?', hi: 'क्या आपने इस ग्राहक का दूसरा प्रूफ़ पूरा कर लिया?' },
  spdYes: { ar: 'نعم، البروفا الثانية جاهزة', en: 'Yes, second proof is ready', hi: 'हाँ, दूसरा प्रूफ़ तैयार है' },
  notYet: { ar: 'لسا', en: 'Not yet', hi: 'अभी नहीं' },
  altsTitle: { ar: 'انضاف تعديل جديد وأنت ما علّمت السابق', en: 'A new alteration came and you did not mark the previous one', hi: 'नया बदलाव आ गया और आपने पिछला पूरा दर्ज नहीं किया' },
  altsBody: {
    ar: 'انضاف تعديل أحدث على هالفستان، يعني التعديل السابق خلص، بس أنت ما ضغطت «انتهى التعديل». رجاءً اضغط الزر بنفس الوقت اللي يخلص فيه التعديل فعلاً.',
    en: 'A newer alteration was added to this dress, so the previous one is finished — but you did not press “Alteration finished”. Please press the button at the moment the alteration is really finished.',
    hi: 'इस ड्रेस पर नया बदलाव आ गया है, यानी पिछला बदलाव पूरा हो चुका है — लेकिन आपने “बदलाव पूरा हुआ” नहीं दबाया। कृपया उसी समय बटन दबाएँ जब बदलाव सच में पूरा हो।',
  },
  altsAction: { ar: 'فهمت — علّم السابق منتهي', en: 'Understood — mark the previous one finished', hi: 'समझ गया — पिछला बदलाव पूरा दर्ज करें' },
  altoTitle: { ar: 'تعديل لسا ما تعلّم إنه انتهى', en: 'An alteration is not marked finished yet', hi: 'एक बदलाव अभी पूरा दर्ज नहीं हुआ' },
  altoYes: { ar: 'نعم، خلّصته', en: 'Yes, I finished it', hi: 'हाँ, पूरा कर लिया' },
  close: { ar: 'إغلاق', en: 'Close', hi: 'बंद करें' },
} satisfies Record<string, Copy>

export const TASK_FN = {
  altoBody: {
    ar: (days: number) => `هالتعديل انضاف من ${days} ${days === 1 ? 'يوم' : days === 2 ? 'يومين' : 'أيام'}. خلّصته؟`,
    en: (days: number) => `This alteration was added ${days} day${days === 1 ? '' : 's'} ago. Have you finished it?`,
    hi: (days: number) => `यह बदलाव ${days} दिन पहले जोड़ा गया था। क्या आपने इसे पूरा कर लिया?`,
  },
  lateDays: {
    ar: (days: number) => `متأخرة ${days} ${days === 1 ? 'يوم' : days === 2 ? 'يومين' : 'أيام'}`,
    en: (days: number) => `${days} day${days === 1 ? '' : 's'} late`,
    hi: (days: number) => `${days} दिन देर`,
  },
} satisfies Record<string, Fn<[number]>>
