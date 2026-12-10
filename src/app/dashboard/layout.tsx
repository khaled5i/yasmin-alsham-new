import DashboardSessionBoundary from '@/components/DashboardSessionBoundary'
import NewStoreOrderPopup from '@/components/fabric-store/NewStoreOrderPopup'
import StaffDeviceMarker from '@/components/StaffDeviceMarker'
import AssistantWidget from '@/components/assistant/AssistantWidget'
import WorkshopIdentityGate from '@/components/workshop/WorkshopIdentityGate'
import QualityQuestionOverlay from '@/components/quality/QualityQuestionOverlay'

export default function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  // «مين أنت؟» يحيط بفاحص الجلسة: على تابلت الورشة المسجَّل لا يُركَّب شيء حتى يُختار الاسم.
  // على أي جهاز آخر يمرّر أبناءه كما هم.
  return (
    <WorkshopIdentityGate>
      <DashboardSessionBoundary>
        {children}
        <NewStoreOrderPopup />
        <StaffDeviceMarker />
        <AssistantWidget />
        {/* «عندك سؤال» ملء الشاشة لصاحب الاختبار، في أي صفحة من اللوحة */}
        <QualityQuestionOverlay />
      </DashboardSessionBoundary>
    </WorkshopIdentityGate>
  )
}
