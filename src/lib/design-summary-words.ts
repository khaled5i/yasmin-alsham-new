// «ملخص واضح للتصميم»: الكلام المنطوق في ملخص التصميم يتجاوز حدًّا من الكلمات حتى لا يكفي تسجيل فارغ.
// يُستعمل لحفظ الطلب الجديد ولشروط توليد صورة الفستان.
// الحد سرّي: الرسائل للموظفات لا تذكر الرقم (قرار المالك 2026-12-05).

export const MIN_DESIGN_SUMMARY_WORDS = 10

interface SummaryNoteText { transcription?: string | null; sourceTranscription?: string | null }

/** عدد الكلمات المنطوقة (التفريغ الأصلي أولًا). الملخص الممسوح عمدًا (transcription === '') لا يُحسب. */
export function designSummaryWordCount(notes: SummaryNoteText[] | null | undefined): number {
  return (notes ?? []).reduce((count, note) => {
    if (note.transcription === '') return count
    const text = (note.sourceTranscription || note.transcription || '').trim()
    return count + text.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length
  }, 0)
}

export function designSummaryIsClear(notes: SummaryNoteText[] | null | undefined): boolean {
  return designSummaryWordCount(notes) > MIN_DESIGN_SUMMARY_WORDS
}
