'use client'

// «التصميم النهائي» داخل قسم «تعليقات على التصميم»: نسخة ثانية من محرر الرسم خلفيتها نصفا صورة
// الفستان المولّدة (أمام/خلف)، بحالة مستقلة تمامًا عن الرسمة الأصلية. التبديل بين الوضعين لا يفكّ
// أي نسخة: غير النشطة تبقى مرسومة بلا ظهور، فتبقى أبعادها صحيحة ويُولَّد مركّبها عند الحفظ سليمًا.

import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { PenLine, Sparkles } from 'lucide-react'
import InteractiveImageAnnotation, {
  type DrawingPath, type ImageAnnotation, type InteractiveImageAnnotationRef, type SavedDesignComment,
} from './InteractiveImageAnnotation'
import { finalDesignView, uploadFinalDesignImages, type DesignMode, type FinalDesignComment } from '@/lib/final-design'
import { useTranslation } from '@/hooks/useTranslation'

export interface FinalDesignEditorRef {
  /** يثبّت رسم العرض الحالي في تعليقه، ويرفع الصور، ويعيد قائمة التصميم النهائي بالروابط. */
  flush: () => Promise<FinalDesignComment[]>
}

interface FinalDesignEditorProps {
  /** القيمة الابتدائية فقط؛ لاستبدالها (توليد جديد) يُعاد تركيب المكوّن بمفتاح جديد. */
  comments: FinalDesignComment[]
  onCommentsChange: (comments: FinalDesignComment[]) => void
  disabled?: boolean
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const FinalDesignEditor = forwardRef<FinalDesignEditorRef, FinalDesignEditorProps>(function FinalDesignEditor(
  { comments, onCommentsChange, disabled = false }, ref,
) {
  const annotationRef = useRef<InteractiveImageAnnotationRef>(null)
  const front = finalDesignView(comments, 'front')
  const [annotations, setAnnotations] = useState<ImageAnnotation[]>(() => front?.annotations ?? [])
  const [drawings, setDrawings] = useState<DrawingPath[]>(() => front?.drawings ?? [])
  const [localComments, setLocalComments] = useState<FinalDesignComment[]>(comments)
  const [customImage, setCustomImage] = useState<File | null>(null)

  const stateRef = useRef({ annotations, drawings, localComments, customImage })
  stateRef.current = { annotations, drawings, localComments, customImage }
  const latestRef = useRef<FinalDesignComment[]>(comments)
  const pendingRef = useRef<Promise<void>>(Promise.resolve())
  const onChangeRef = useRef(onCommentsChange)
  onChangeRef.current = onCommentsChange
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // المحرر يعمل على النسخة المحلية فورًا (قد تحمل صورة مركّبة base64)، والأب يستلم نسخة بروابط بعد الرفع.
  const commit = useCallback((next: FinalDesignComment[]) => {
    setLocalComments(next)
    stateRef.current = { ...stateRef.current, localComments: next }
    pendingRef.current = pendingRef.current.then(async () => {
      let uploaded = next
      try { uploaded = await uploadFinalDesignImages(next) } catch { /* يبقى base64 ويُرفع مع الطلب */ }
      latestRef.current = uploaded
      if (mounted.current) onChangeRef.current(uploaded)
    })
  }, [])

  const handleSavedCommentsChange = useCallback((next: SavedDesignComment[]) => {
    commit(next as FinalDesignComment[])
  }, [commit])

  useImperativeHandle(ref, () => ({
    flush: async () => {
      const editor = annotationRef.current
      const { annotations: working, drawings: workingDrawings, localComments: current, customImage: file } = stateRef.current
      if (editor) {
        const view = editor.getCurrentView()
        const slot = finalDesignView(current, view)
        const changed = Boolean(file) || !sameJson(slot?.annotations ?? [], working) || !sameJson(slot?.drawings ?? [], workingDrawings)
        if (changed) {
          if (working.length > 0 || workingDrawings.length > 0) {
            await editor.saveCurrentComment()
          } else if (slot) {
            // مُسح كل الرسم من هذا العرض: يرجع إلى صورة التصميم النظيفة.
            commit(current.map(comment => comment.id === slot.id
              ? { ...comment, annotations: [], drawings: [], compositeImage: comment.image, timestamp: Date.now() }
              : comment))
          }
        }
      }
      await pendingRef.current
      return latestRef.current
    },
  }), [commit])

  return (
    <InteractiveImageAnnotation
      ref={annotationRef}
      imageSrc="/front2.png"
      initialView="front"
      annotations={annotations}
      onAnnotationsChange={setAnnotations}
      drawings={drawings}
      onDrawingsChange={setDrawings}
      customImage={customImage}
      onImageChange={setCustomImage}
      savedComments={localComments}
      onSavedCommentsChange={handleSavedCommentsChange}
      disabled={disabled}
      hideDesignSummary
    />
  )
})

export default FinalDesignEditor

/** مفتاح التبديل أعلى قسم «تعليقات على التصميم». */
export function DesignModeToggle({ mode, onChange, finalAvailable, disabled = false }: {
  mode: DesignMode
  onChange: (mode: DesignMode) => void
  finalAvailable: boolean
  disabled?: boolean
}) {
  const { isArabic } = useTranslation()
  const tr = (ar: string, en: string) => (isArabic ? ar : en)
  const options: { value: DesignMode; label: string; icon: ReactNode }[] = [
    { value: 'sketch', label: tr('الرسمة الأصلية', 'Original sketch'), icon: <PenLine className="h-4 w-4" /> },
    { value: 'final', label: tr('التصميم النهائي', 'Final design'), icon: <Sparkles className="h-4 w-4" /> },
  ]
  return (
    <div className="mb-4">
      <div role="radiogroup" aria-label={tr('نوع التصميم', 'Design type')} className="grid grid-cols-2 gap-1 rounded-2xl bg-pink-50 p-1">
        {options.map(option => {
          const active = mode === option.value
          const unavailable = option.value === 'final' && !finalAvailable
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled || unavailable}
              onClick={() => onChange(option.value)}
              className={`flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 text-sm font-bold transition ${
                active ? 'bg-white text-pink-700 shadow-sm' : 'text-gray-600 hover:text-pink-700'
              } disabled:cursor-not-allowed disabled:opacity-45`}
            >
              {option.icon}
              {option.label}
            </button>
          )
        })}
      </div>
      {!finalAvailable && (
        <p className="mt-2 text-xs text-gray-500">
          {tr('يظهر «التصميم النهائي» بعد توليد صورة الفستان بالذكاء الاصطناعي.', 'The final design appears after generating the AI dress image.')}
        </p>
      )}
    </div>
  )
}

/**
 * طبقة لكل وضع: غير النشطة تبقى في الصفحة بعرضها الكامل لكن مخفية وغير تفاعلية، حتى لا تضيع حالة
 * المحرر (العرض الحالي والخلفيات) ويبقى توليد صورته المركّبة صحيحًا. الأب يضع الطبقتين داخل حاوية relative.
 * لا z-index ولا isolate هنا: المحرر يرسم نوافذ fixed داخله (ملء الشاشة) ويجب ألا تُحبس في سياق تراكب جديد.
 */
export function DesignLayer({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <div
      className={active ? undefined : 'pointer-events-none invisible absolute inset-x-0 top-0 [&_*]:pointer-events-none'}
      aria-hidden={!active}
      inert={!active}
    >
      {children}
    </div>
  )
}
