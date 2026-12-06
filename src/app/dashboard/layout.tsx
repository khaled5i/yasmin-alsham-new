import DashboardSessionBoundary from '@/components/DashboardSessionBoundary'
import NewStoreOrderPopup from '@/components/fabric-store/NewStoreOrderPopup'
import StaffDeviceMarker from '@/components/StaffDeviceMarker'
import AssistantWidget from '@/components/assistant/AssistantWidget'

export default function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <DashboardSessionBoundary>
      {children}
      <NewStoreOrderPopup />
      <StaffDeviceMarker />
      <AssistantWidget />
    </DashboardSessionBoundary>
  )
}
