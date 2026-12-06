'use client'

import { useEffect } from 'react'
import { create } from 'zustand'

/**
 * ما هو مفتوح أمام المدير الآن، ليفهم المساعد «هالطلب» و«هالتعديل» بلا رقم.
 * من يسجّل: نافذة تفاصيل الطلب (OrderModal)، نافذة تعديل الطلب (EditOrderModal)، وصفحة التعديل
 * (/dashboard/alterations/add: رقم التعديل عند فتح تعديل موجود، ورقم الطلب المرتبط به).
 * التسجيل يُمسح عند الإغلاق؛ الزر العائم يرسل القيم الموجودة لحظة الضغط على «إرسال».
 */
interface AssistantPageContextState {
  orderNumber: string | null
  alterationNumber: string | null
  set: (patch: Partial<Pick<AssistantPageContextState, 'orderNumber' | 'alterationNumber'>>) => void
}

export const useAssistantPageContext = create<AssistantPageContextState>(set => ({
  orderNumber: null,
  alterationNumber: null,
  set: patch => set(patch),
}))

const clean = (value: string | null | undefined) => (typeof value === 'string' && value.trim() ? value.trim() : null)

/**
 * يسجّل ما هو مفتوح ما دام المكوّن ظاهرًا، ويمسحه عند الإغلاق
 * (إلا إن سجّل مكوّن آخر قيمة غيرها في هذه الأثناء).
 */
export function useAssistantContextRegistration(input: { orderNumber?: string | null; alterationNumber?: string | null }) {
  const orderNumber = clean(input.orderNumber)
  const alterationNumber = clean(input.alterationNumber)

  useEffect(() => {
    if (!orderNumber) return
    useAssistantPageContext.getState().set({ orderNumber })
    return () => {
      if (useAssistantPageContext.getState().orderNumber === orderNumber) useAssistantPageContext.getState().set({ orderNumber: null })
    }
  }, [orderNumber])

  useEffect(() => {
    if (!alterationNumber) return
    useAssistantPageContext.getState().set({ alterationNumber })
    return () => {
      if (useAssistantPageContext.getState().alterationNumber === alterationNumber) useAssistantPageContext.getState().set({ alterationNumber: null })
    }
  }, [alterationNumber])
}
