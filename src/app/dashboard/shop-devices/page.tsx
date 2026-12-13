'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import QRCode from 'qrcode'
import toast from 'react-hot-toast'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Clipboard,
  Download,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react'
import ProtectedWorkerRoute from '@/components/ProtectedWorkerRoute'
import { useAuthStore } from '@/store/authStore'
import {
  SHOP_DEVICE_TASKS,
  assignShopDevicePrintStation,
  createShopDevice,
  deleteShopDevice,
  getShopAppDownload,
  listShopDevices,
  newShopDevicePairingCode,
  renameShopDevice,
  requestShopDeviceUpdate,
  setShopDeviceTask,
  type ShopAppDownload,
  type ShopDevice,
  type ShopDeviceTaskKey,
} from '@/lib/services/shop-devices-service'
import { listTailoringPrintStations } from '@/lib/services/tailoring-print-station-service'
import { listAlterationPrintStations } from '@/lib/services/alteration-print-station-service'

// «أجهزة المحل»: كل تابلت/جوال عليه تطبيق «ياسمين الشام»، والمهام اللي شغالة عليه.
// الجهاز بيتصل كل دقيقة: التغيير من هون بيوصله خلال دقيقة تقريبًا.

const REFRESH_MS = 10_000
const ONLINE_MS = 3 * 60_000

const OLD_APP_LABELS: Record<string, string> = {
  'com.yasminalsham.printbridge': 'محطة طباعة التفصيل القديمة',
  'com.yasminalsham.alterationbridge': 'محطة طباعة التعديلات القديمة',
  'com.yasminalsham.attendancebridge': 'مزامنة الحضور القديمة',
  'com.yasminalsham.whatsappbridge': 'جسر واتساب القديم',
  'com.yasminalsham.assistantbubble': 'فقاعة المساعد القديمة',
}

interface StationOption {
  id: string
  name: string
}

interface PairingReveal {
  deviceName: string
  code: string
  expiresAt: string | null
}

function timeAgo(value: string | null): string {
  if (!value) return 'لسا ما اتصل'
  const ms = Date.now() - new Date(value).getTime()
  if (!Number.isFinite(ms)) return '—'
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return 'هلأ'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `من ${minutes} دقيقة`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `من ${hours} ساعة`
  return new Date(value).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' })
}

function formatCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code
}

function androidSdk(device: ShopDevice): number | null {
  const match = /SDK (\d+)/.exec(device.androidVersion ?? '')
  return match ? Number(match[1]) : null
}

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(done)
  } catch {
    toast.error('تعذر النسخ، انسخه يدويًا.')
  }
}

function ShopDevicesDashboard() {
  const user = useAuthStore((state) => state.user)
  const isAdmin = user?.role === 'admin'

  const [devices, setDevices] = useState<ShopDevice[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [pairing, setPairing] = useState<PairingReveal | null>(null)
  const [download, setDownload] = useState<ShopAppDownload | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [qr, setQr] = useState<string | null>(null)
  const [tailoringStations, setTailoringStations] = useState<StationOption[]>([])
  const [alterationStations, setAlterationStations] = useState<StationOption[]>([])
  const [, setTick] = useState(0)

  const load = useCallback(async () => {
    try {
      setDevices(await listShopDevices())
      setLoadError(null)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'تعذر تحميل الأجهزة.')
    }
  }, [])

  useEffect(() => {
    if (!isAdmin) return
    void load()
    const timer = window.setInterval(() => {
      void load()
      setTick((value) => value + 1)
    }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [isAdmin, load])

  useEffect(() => {
    if (!isAdmin) return
    getShopAppDownload()
      .then((value) => setDownload(value))
      .catch((error) => setDownloadError(error instanceof Error ? error.message : 'تعذر'))
    listTailoringPrintStations()
      .then((list) => setTailoringStations(list.stations.map((s) => ({ id: s.id, name: s.name }))))
      .catch(() => undefined)
    listAlterationPrintStations()
      .then((list) => setAlterationStations(list.stations.map((s) => ({ id: s.id, name: s.name }))))
      .catch(() => undefined)
  }, [isAdmin])

  const run = useCallback(
    async (key: string, action: () => Promise<void>, success?: string) => {
      setBusy(key)
      try {
        await action()
        if (success) toast.success(success)
        await load()
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'ما زبط.')
      } finally {
        setBusy(null)
      }
    },
    [load]
  )

  const showDownloadQr = async () => {
    setBusy('download')
    try {
      const fresh = await getShopAppDownload()
      setDownload(fresh)
      setQr(await QRCode.toDataURL(fresh.url, { margin: 1, width: 320, errorCorrectionLevel: 'L' }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تجهيز رابط التنزيل.')
    } finally {
      setBusy(null)
    }
  }

  const addDevice = () =>
    run('create', async () => {
      const result = await createShopDevice(newName)
      setNewName('')
      setPairing({ deviceName: result.device.name, code: result.pairingCode, expiresAt: result.device.pairingExpiresAt })
    })

  const relink = (device: ShopDevice) => {
    if (device.linked && !window.confirm(`«${device.name}» رح ينفك ربطه لحتى تكتب الرمز الجديد عليه. متأكد؟`)) return
    void run(`relink:${device.id}`, async () => {
      const result = await newShopDevicePairingCode(device.id)
      setPairing({ deviceName: result.device.name, code: result.pairingCode, expiresAt: result.device.pairingExpiresAt })
    })
  }

  const rename = (device: ShopDevice) => {
    const name = window.prompt('اسم الجهاز (مثال: تابلت الاستقبال الرئيسي)', device.name)
    if (!name || name.trim() === device.name) return
    void run(`rename:${device.id}`, () => renameShopDevice(device.id, name), 'تغيّر الاسم.')
  }

  const remove = (device: ShopDevice) => {
    if (!window.confirm(`حذف «${device.name}» من القائمة؟ التطبيق عليه بينفك ربطه، والمهام بتضل متل ما هي عليه.`)) return
    void run(`delete:${device.id}`, () => deleteShopDevice(device.id), 'انحذف الجهاز.')
  }

  const toggleTask = (device: ShopDevice, task: ShopDeviceTaskKey, enabled: boolean) => {
    const title = SHOP_DEVICE_TASKS.find((item) => item.key === task)?.title ?? task
    if (!enabled && !window.confirm(`إطفاء «${title}» على «${device.name}»؟`)) return
    void run(
      `task:${device.id}:${task}`,
      () => setShopDeviceTask(device.id, task, enabled),
      enabled ? `«${title}» رح تشتغل على الجهاز خلال دقيقة.` : `«${title}» رح تنطفي خلال دقيقة.`
    )
  }

  const assignStation = (device: ShopDevice, branch: 'tailoring' | 'alterations', stationId: string, stationName: string) => {
    if (!stationId) return
    if (
      !window.confirm(
        `ربط «${device.name}» بمحطة «${stationName}»؟\nأي جهاز تاني مربوط بنفس المحطة رح يوقف فورًا، وهالجهاز بيستلمها خلال دقيقة.`
      )
    ) {
      return
    }
    void run(
      `station:${device.id}:${branch}`,
      () => assignShopDevicePrintStation(device.id, branch, stationId),
      'انبعت الربط: الجهاز بيستلم المحطة خلال دقيقة.'
    )
  }

  const sorted = useMemo(
    () => (devices ?? []).slice().sort((a, b) => Number(b.linked) - Number(a.linked) || a.name.localeCompare(b.name, 'ar')),
    [devices]
  )

  if (!isAdmin) {
    return (
      <main dir="rtl" className="grid min-h-screen place-items-center bg-[#f1eee7] p-6 text-stone-950">
        <section className="max-w-md rounded-3xl border border-stone-300 bg-white p-7 text-center shadow-xl">
          <ShieldCheck className="mx-auto mb-4 h-10 w-10 text-rose-800" />
          <h1 className="text-xl font-black">أجهزة المحل للمدير الأكبر فقط</h1>
          <Link href="/dashboard" className="mt-5 inline-flex items-center gap-2 rounded-xl bg-stone-950 px-4 py-2.5 text-sm font-black text-white">
            <ArrowRight className="h-4 w-4" />
            العودة
          </Link>
        </section>
      </main>
    )
  }

  return (
    <main dir="rtl" className="min-h-screen bg-[#f1eee7] px-4 py-6 text-stone-950 sm:px-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link href="/dashboard" aria-label="العودة" className="rounded-xl border border-stone-300 bg-white p-2 text-stone-700 hover:bg-stone-50">
              <ArrowRight className="h-5 w-5" />
            </Link>
            <div>
              <h1 className="text-2xl font-black">أجهزة المحل</h1>
              <p className="text-sm text-stone-600">تطبيق «ياسمين الشام» على كل تابلت وجوال: شغّل وطفّي المهام من هون.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-2 rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm font-bold text-stone-700 hover:bg-stone-50"
          >
            <RefreshCw className="h-4 w-4" />
            تحديث
          </button>
        </header>

        {/* ---------------------------------------------------------------- التنزيل والإضافة */}
        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-3xl border border-stone-300 bg-white p-5 shadow-sm">
            <div className="flex items-center gap-2 text-lg font-black">
              <Download className="h-5 w-5 text-rose-800" />
              تركيب التطبيق على جهاز
            </div>
            <p className="mt-1 text-sm leading-6 text-stone-600">
              {download
                ? `آخر نسخة: ${download.versionName} · ${(download.size / 1048576).toFixed(1)} ميغا. بعد أول تركيب التطبيق بيحدّث حاله.`
                : downloadError ?? 'عم يحمّل…'}
            </p>
            <ol className="mt-3 list-decimal space-y-1 pr-5 text-sm leading-6 text-stone-700">
              <li>من الجهاز: امسح الرمز بالكاميرا (أو افتح الرابط) ونزّل الملف.</li>
              <li>افتحه واسمح «التثبيت من هذا المصدر» وثبّته.</li>
              <li>افتح «ياسمين الشام» واكتب رمز الربط من «إضافة جهاز».</li>
            </ol>
            <button
              type="button"
              disabled={busy === 'download' || !download}
              onClick={() => void showDownloadQr()}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-rose-900 px-4 py-2.5 text-sm font-black text-white disabled:opacity-50"
            >
              {busy === 'download' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Smartphone className="h-4 w-4" />}
              اعرض رمز التنزيل
            </button>
            {qr && download ? (
              <div className="mt-4 flex flex-col items-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={qr} alt="رمز تنزيل تطبيق ياسمين الشام" className="h-56 w-56 rounded-xl border border-stone-200" />
                <button
                  type="button"
                  onClick={() => void copy(download.url, 'نُسخ رابط التنزيل.')}
                  className="inline-flex items-center gap-2 text-xs font-bold text-stone-600 underline"
                >
                  <Clipboard className="h-3.5 w-3.5" />
                  انسخ الرابط (صالح 6 ساعات)
                </button>
              </div>
            ) : null}
          </div>

          <div className="rounded-3xl border border-stone-300 bg-white p-5 shadow-sm">
            <div className="flex items-center gap-2 text-lg font-black">
              <Plus className="h-5 w-5 text-rose-800" />
              إضافة جهاز
            </div>
            <p className="mt-1 text-sm leading-6 text-stone-600">اكتب اسم يدلّ على الجهاز، وبيطلعلك رمز تكتبه بالتطبيق عليه (صالح 30 دقيقة).</p>
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="مثال: تابلت الاستقبال الرئيسي"
              maxLength={60}
              className="mt-3 w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm focus:border-rose-700 focus:outline-none"
            />
            <button
              type="button"
              disabled={!newName.trim() || busy === 'create'}
              onClick={() => void addDevice()}
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-stone-950 px-4 py-2.5 text-sm font-black text-white disabled:opacity-50"
            >
              {busy === 'create' ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
              اعمل رمز ربط
            </button>
          </div>
        </section>

        {pairing ? (
          <section className="relative rounded-3xl border-2 border-rose-800 bg-rose-50 p-5 text-center shadow-md">
            <button type="button" onClick={() => setPairing(null)} aria-label="إخفاء" className="absolute left-3 top-3 rounded-lg p-1 text-rose-900 hover:bg-rose-100">
              <X className="h-5 w-5" />
            </button>
            <p className="text-sm font-bold text-rose-950">رمز ربط «{pairing.deviceName}»: اكتبه بتطبيق «ياسمين الشام» على الجهاز</p>
            <p dir="ltr" className="my-3 font-mono text-5xl font-black tracking-[0.25em] text-rose-950">
              {formatCode(pairing.code)}
            </p>
            <p className="text-xs text-rose-900">ينتهي {pairing.expiresAt ? new Date(pairing.expiresAt).toLocaleTimeString('ar-SA-u-nu-latn', { timeStyle: 'short' }) : 'بعد 30 دقيقة'} · بيشتغل مرة وحدة بس</p>
          </section>
        ) : null}

        {loadError ? (
          <div className="flex items-center gap-2 rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm font-bold text-rose-900">
            <AlertTriangle className="h-5 w-5" />
            {loadError}
          </div>
        ) : null}

        {/* ---------------------------------------------------------------- الأجهزة */}
        {devices === null && !loadError ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-7 w-7 animate-spin text-stone-500" />
          </div>
        ) : null}

        {devices && devices.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-stone-400 bg-white/60 p-8 text-center text-sm text-stone-600">
            لسا ما في أجهزة. ركّب التطبيق على أول تابلت وأضفه من «إضافة جهاز».
          </div>
        ) : null}

        <div className="space-y-4">
          {sorted.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              busy={busy}
              latest={download}
              tailoringStations={tailoringStations}
              alterationStations={alterationStations}
              onToggle={toggleTask}
              onAssign={assignStation}
              onRelink={relink}
              onRename={rename}
              onDelete={remove}
              onUpdate={(item) => void run(`update:${item.id}`, () => requestShopDeviceUpdate(item.id), 'الجهاز رح يشيّك على التحديث خلال دقيقة.')}
            />
          ))}
        </div>
      </div>
    </main>
  )
}

interface DeviceCardProps {
  device: ShopDevice
  busy: string | null
  latest: ShopAppDownload | null
  tailoringStations: StationOption[]
  alterationStations: StationOption[]
  onToggle: (device: ShopDevice, task: ShopDeviceTaskKey, enabled: boolean) => void
  onAssign: (device: ShopDevice, branch: 'tailoring' | 'alterations', stationId: string, stationName: string) => void
  onRelink: (device: ShopDevice) => void
  onRename: (device: ShopDevice) => void
  onDelete: (device: ShopDevice) => void
  onUpdate: (device: ShopDevice) => void
}

function DeviceCard({
  device,
  busy,
  latest,
  tailoringStations,
  alterationStations,
  onToggle,
  onAssign,
  onRelink,
  onRename,
  onDelete,
  onUpdate,
}: DeviceCardProps) {
  const online = !!device.lastSeenAt && Date.now() - new Date(device.lastSeenAt).getTime() < ONLINE_MS
  const sdk = androidSdk(device)
  const outdated = !!latest && !!device.appVersionCode && device.appVersionCode < latest.versionCode
  const { permissions, oldApps } = device.report
  const warnings: string[] = []
  if (device.linked && permissions.battery === false) warnings.push('توفير البطارية شغّال على التطبيق: أندرويد ممكن يوقفه والشاشة مطفية.')
  if (device.linked && permissions.installUpdates === false) warnings.push('إذن «تثبيت التحديثات» مش مسموح: التحديثات ما رح تتثبّت لحالها.')
  if (device.linked && permissions.notifications === false) warnings.push('الإشعارات مطفية على الجهاز.')
  for (const pkg of oldApps) warnings.push(`لسا مركّب عليه «${OLD_APP_LABELS[pkg] ?? pkg}»: احذفه من شاشة التطبيق.`)

  return (
    <article className="rounded-3xl border border-stone-300 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={`h-3 w-3 shrink-0 rounded-full ${
                !device.linked ? 'bg-stone-300' : online ? 'bg-emerald-500 shadow-[0_0_0_4px_rgba(16,185,129,0.15)]' : 'bg-rose-500'
              }`}
            />
            <h2 className="truncate text-lg font-black">{device.name}</h2>
            <button type="button" onClick={() => onRename(device)} aria-label="تغيير الاسم" className="rounded-lg p-1 text-stone-500 hover:bg-stone-100">
              <Pencil className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-1 text-xs text-stone-600">
            {device.linked
              ? `${online ? 'متصل' : 'مش متصل'} · آخر اتصال ${timeAgo(device.lastSeenAt)}`
              : device.pairingPending
                ? 'بانتظار كتابة رمز الربط على الجهاز'
                : 'مش مربوط: اعمل رمز ربط جديد'}
            {device.deviceModel ? ` · ${device.deviceModel}` : ''}
            {device.androidVersion ? ` · أندرويد ${device.androidVersion}` : ''}
          </p>
          {device.linked ? (
            <p className={`mt-1 text-xs font-bold ${outdated ? 'text-amber-700' : 'text-stone-500'}`}>
              النسخة {device.appVersionName ?? '—'}
              {outdated ? ` · في نسخة أحدث (${latest?.versionName})` : ''}
              {device.report.updateReady ? ` · نزّل ${device.report.updateReady} وعم يستنى التثبيت` : ''}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {device.linked ? (
            <button
              type="button"
              disabled={busy === `update:${device.id}`}
              onClick={() => onUpdate(device)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              شيّك على تحديث
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy === `relink:${device.id}`}
            onClick={() => onRelink(device)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
          >
            <KeyRound className="h-3.5 w-3.5" />
            رمز ربط جديد
          </button>
          <button
            type="button"
            disabled={busy === `delete:${device.id}`}
            onClick={() => onDelete(device)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 px-3 py-1.5 text-xs font-bold text-rose-800 hover:bg-rose-50 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            حذف
          </button>
        </div>
      </div>

      {warnings.length ? (
        <ul className="mt-3 space-y-1 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-900">
          {warnings.map((warning) => (
            <li key={warning} className="flex gap-1.5">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {warning}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        {SHOP_DEVICE_TASKS.map((task) => {
          const on = device.tasks[task.key] === true
          const report = device.report.tasks[task.key]
          const unsupported = sdk !== null && sdk < task.minAndroidSdk
          const key = `task:${device.id}:${task.key}`
          const stations = task.key === 'tailoring_print' ? tailoringStations : task.key === 'alteration_print' ? alterationStations : null
          const branch = task.key === 'tailoring_print' ? 'tailoring' : 'alterations'
          const tone = !on
            ? 'border-stone-200 bg-stone-50'
            : !report || !device.linked
              ? 'border-sky-200 bg-sky-50'
              : report.ok
                ? 'border-emerald-200 bg-emerald-50'
                : report.configured
                  ? 'border-amber-200 bg-amber-50'
                  : 'border-rose-200 bg-rose-50'
          return (
            <div key={task.key} className={`rounded-2xl border p-3 ${tone}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-black">{task.title}</p>
                  <p className="text-[11px] text-stone-500">{task.detail}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-label={task.title}
                  disabled={busy === key || (unsupported && !on)}
                  onClick={() => onToggle(device, task.key, !on)}
                  className={`relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-40 ${on ? 'bg-emerald-600' : 'bg-stone-300'}`}
                >
                  <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'right-1' : 'right-6'}`} />
                  {busy === key ? <Loader2 className="absolute inset-0 m-auto h-4 w-4 animate-spin text-white" /> : null}
                </button>
              </div>
              {unsupported ? <p className="mt-1.5 text-[11px] font-bold text-rose-800">أندرويد هالجهاز أقدم من اللازم لهالمهمة</p> : null}
              {on && report?.line ? (
                <p className="mt-1.5 flex items-start gap-1 text-xs leading-5 text-stone-700">
                  {report.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />}
                  {report.line}
                </p>
              ) : on && device.linked ? (
                <p className="mt-1.5 text-xs text-sky-800">رح تشتغل بالاتصال الجاي…</p>
              ) : null}
              {stations && device.linked ? (
                <label className="mt-2 flex items-center gap-2 text-xs text-stone-600">
                  <Printer className="h-3.5 w-3.5 shrink-0" />
                  <select
                    value=""
                    disabled={busy === `station:${device.id}:${branch}` || !stations.length}
                    onChange={(event) => {
                      const option = stations.find((item) => item.id === event.target.value)
                      if (option) onAssign(device, branch, option.id, option.name)
                    }}
                    className="w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs"
                  >
                    <option value="">{stations.length ? 'اربطه بمحطة طباعة…' : 'ما في محطات'}</option>
                    {stations.map((station) => (
                      <option key={station.id} value={station.id}>
                        {station.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
          )
        })}
      </div>

      {device.report.log.length ? (
        <details className="mt-3 text-xs text-stone-600">
          <summary className="cursor-pointer font-bold">آخر الأحداث على الجهاز</summary>
          <ul dir="rtl" className="mt-2 space-y-0.5 font-mono text-[11px] leading-5">
            {device.report.log.map((line, index) => (
              <li key={`${index}-${line}`}>{line}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </article>
  )
}

export default function ShopDevicesPage() {
  return (
    <ProtectedWorkerRoute staffPermission={'settings.print_stations'}>
      <ShopDevicesDashboard />
    </ProtectedWorkerRoute>
  )
}
