// @ts-nocheck
'use client'

import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import { Loader, CheckCircle2 } from 'lucide-react'
import Header from './components/Header'
import BrandLogo from './components/BrandLogo'
import UploadSection from './components/UploadSection'
import ResultsSection from './components/ResultsSection'
import Footer from './components/Footer'
import AuditHistoryList from './components/AuditHistoryList'
import AiChatWidget from './components/AiChatWidget'
import Decimal from 'decimal.js'
import { calculateAnalysis, smartMapHeaders, formatRupiah, dispatchParseReport, parseNumberUniversal, applyAutoMergeAndGrouping, buildOrderProductMap, normalizeOrderId } from './lib/analysis.cjs'
import {
  idbSave,
  idbLoad,
  idbRemove,
  idbClearAll,
  idbGetAll,
} from './lib/idb'
import './globals.css'

const HISTORY_KEY = 'audit_history_list'
const MAX_HISTORY = 10
const SESSION_PROGRESS_KEY = 'audit_session_progress'
const ACTIVE_ID_KEY = 'audittoko_active_id' // ID laporan aktif yang tahan refresh browser (F5)
const VIEW_KEY = 'audit_view'
const USED_VOUCHERS_KEY = 'audit_used_vouchers'
const SESSION_TTL_MS = 24 * 60 * 60 * 1000 // 24 jam penuh
const ENGINE_VERSION = 'v4.2-tiktok-balance-aktif' // Bump untuk invalidate cache riwayat lama (perbaikan perhitungan TikTok Shop balance)
const HISTORY_CACHE_TTL = 5000 // 5 detik cache untuk getValidHistory
const INPUT_STATE_KEY = (fileName) => `audit_input_state_${fileName || 'default'}`
const INPUT_STATE_LATEST_KEY = 'audit_input_state_latest'

const IS_CLIENT = typeof window !== 'undefined'

// Cache level-modul untuk getValidHistory (dapat diakses oleh fungsi di luar component)
const historyCacheRef = { data: null, timestamp: 0 }

/**
 * Bersihkan riwayat kedaluwarsa (>24 jam sejak createdAt) dari IndexedDB
 * dan kembalikan hanya item yang masih valid.
 */
async function getValidHistory() {
  if (!IS_CLIENT) return []
  try {
    // Gunakan cache untuk mencegah pemanggilan ganda dalam waktu singkat
    const now = Date.now()
    if (historyCacheRef.data && now - historyCacheRef.timestamp < HISTORY_CACHE_TTL) {
      return historyCacheRef.data
    }
    const saved = await idbLoad(HISTORY_KEY)
    if (!saved) {
      await idbRemove(ACTIVE_ID_KEY)
      return []
    }
    const parsed = Array.isArray(saved) ? saved : []
    const valid = parsed.filter((item) => {
      const createdAt = item.createdAt || (item.uploadedAt ? new Date(item.uploadedAt).getTime() : 0)
      return createdAt > 0 && now - createdAt < SESSION_TTL_MS
    })
    // Simpan kembali hanya yang valid (menghapus permanen yang expired)
    if (valid.length !== parsed.length) {
      await idbSave(HISTORY_KEY, valid)
    }
    // Bersihkan audittoko_active_id jika item aktif sudah dihapus atau kedaluwarsa
    const activeId = await idbLoad(ACTIVE_ID_KEY)
    if (activeId && !valid.some((h) => h.id === activeId)) {
      await idbRemove(ACTIVE_ID_KEY)
    }
    historyCacheRef.data = valid
    historyCacheRef.timestamp = now
    return valid
  } catch {
    return []
  }
}

export default function Home() {
  // View state: 'home' (Tampilan 1) | 'results' (Tampilan 2)
  // Di-persist ke IndexedDB agar tidak kembali ke beranda saat refresh
  // Diinisialisasi 'home' agar konsisten antara server dan client saat SSR/hydrasi.
  // Nilai dari IndexedDB di-sinkronkan setelah montase via useEffect di bawah.
  const [view, setView] = useState('home')
  // isHydrated digunakan agar selama hydrasi (pertama kali client render)
  // konten menampilkan skeleton yang sama antara server dan client,
  // menghindari flash halaman beranda sebelum pindah ke view yang benar.
  const [isHydrated, setIsHydrated] = useState(false)

  // Baca view yang disimpan dari IndexedDB setelah komponen montase (client only)
  // agar tidak terjadi hydration mismatch saat refresh halaman.
  // isHydrated hanya true setelah pemulihan view selesai, sehingga tidak ada
  // flash halaman home sebelum pindah ke mode audit saat refresh.
  useEffect(() => {
    let mounted = true
    ;(async () => {
      if (!IS_CLIENT || !mounted) return
      try {
        const saved = await idbLoad(VIEW_KEY)
        if (saved === 'results') setView('results')
      } catch {}
      if (mounted) setIsHydrated(true)
    })()
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (!IS_CLIENT) return
    ;(async () => {
      try {
        await idbSave(VIEW_KEY, view)
      } catch {}
    })()
  }, [view])

  // Analysis state
  /** @type {any} */
  const [analysisResult, setAnalysisResult] = useState(null)
  /** @type {any} */
  const [fileData, setFileData] = useState(null)
  /** @type {string | null} */
  const [detectedFormat, setDetectedFormat] = useState(null)

  // Config state
  const [marketplace, setMarketplace] = useState('auto')
  /** @type {Record<string, number>} */
  const [hppInputs, setHppInputs] = useState({})
  const [targetProfit, setTargetProfit] = useState(0.15)
  const [packingCost, setPackingCost] = useState(2000)
  /** @type {Record<string, number>} */
  const [packingCostPerProduct, setPackingCostPerProduct] = useState({})
  const [adCost, setAdCost] = useState(0)
  /** @type {Record<string, string>} */
  const [orderNameLookup, setOrderNameLookup] = useState({})
  const [unlocked, setUnlocked] = useState(false)
  const [paid, setPaid] = useState(false)

  // Admin config state
  const [adminConfig, setAdminConfig] = useState({
    brandName: 'AuditToko AI',
    brandLogoUrl: '',
    auditPrice: 15000,
    maintenanceMode: false,
    bannerEnabled: false,
    bannerType: 'text',
    bannerText: '',
    bannerColor: 'blue',
    bannerImageUrl: '',
    bannerLink: '',
    bannerTextMotion: 'marquee',
    bannerEffect: 'shimmer',
    aiChatEnabled: true,
    aiCustomKnowledge: '',
  })
  const [adminConfigLoaded, setAdminConfigLoaded] = useState(false)

  /**
   * Normalisasi objek hasil calculateAnalysis agar struktur properti 100% sama
   * persis dengan objek yang dimuat dari Riwayat Audit (handleLoadHistory).
   * Dipakai di semua tempat yang memanggil setAnalysisResult agar upload langsung
   * tidak menampilkan Rp 0 detik pertama.
   */
  const normalizeAnalysisResult = (result) => ({
    summary: result.summary,
    products: result.products,
    lossProducts: result.lossProducts || [],
    fakeStarProducts: result.fakeStarProducts || [],
    claims: result.claims || [],
    returnedOrders: result.returnedOrders || [],
    detectedColumns: result.detectedColumns || [],
    hasOrderIdColumn: result.hasOrderIdColumn ?? true,
  })

  // Upload loading state (dikelola di page.js agar popup tahan selama transisi view)
  const [showUploadLoading, setShowUploadLoading] = useState(false)
  /** @type {number | null} */
  const [uploadStartTime, setUploadStartTime] = useState(null)
  const MIN_UPLOAD_DISPLAY_MS = 2500
  /** @type {any} */
  const [uploadProgress, setUploadProgress] = useState(null)
  const progressTimerRef = useRef(null)
  // Flag untuk mencegah useEffect re-run analysis menimpa hasil auto-merge
  // setelah handleFileProcessed selesai memproses upload baru
  const justProcessedRef = useRef(false)

  // History state
  /** @type {any[]} */
  const [auditHistory, setAuditHistory] = useState([])
  const [isHistoryLoaded, setIsHistoryLoaded] = useState(false)
  /** @type {string | null} */
  const [activeHistoryId, setActiveHistoryId] = useState(null)
  const [isAlreadyPaid, setIsAlreadyPaid] = useState(false)
  /** @type {number | null} */
  const [expiresAt, setExpiresAt] = useState(null)
  const isRestoringRef = useRef(false)
  const auditHistoryRef = useRef(auditHistory)
  auditHistoryRef.current = auditHistory
  const analysisResultRef = useRef(null)
  // Simpan analysisResult terbaru ke ref hanya saat berubah (bukan setiap render)
  useEffect(() => {
    analysisResultRef.current = analysisResult
  }, [analysisResult])

  // Toast notifikasi (mis. anti-duplikat riwayat 24 Jam)
  /** @type {string | null} */
  const [toastMessage, setToastMessage] = useState(null)
  const showToast = useCallback((msg) => {
    setToastMessage(msg)
    setTimeout(() => setToastMessage(null), 4000)
  }, [])

  // Tandai agar useEffect restore aktif hanya berjalan sekali per muatan halaman
  const restoredActiveIdRef = useRef(null)

  // Bersihkan timer progres saat komponen unmount untuk mencegah memory leak
  useEffect(() => {
    return () => {
      if (progressTimerRef.current) {
        clearInterval(progressTimerRef.current)
        progressTimerRef.current = null
      }
    }
  }, [])

  // Modal states
  const [caraKerjaOpen, setCaraKerjaOpen] = useState(false)
  const [hargaOpen, setHargaOpen] = useState(false)
  const [privacyModalOpen, setPrivacyModalOpen] = useState(false)
  const [downloadGuideModalOpen, setDownloadGuideModalOpen] = useState(false)
  const [showHistoryModal, setShowHistoryModal] = useState(false)

  // Selalu scroll ke paling atas saat halaman di-refresh atau dimuat ulang
  // Menggunakan requestAnimationFrame untuk menghindari layout thrashing
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: 'auto' })
    })
    return () => cancelAnimationFrame(raf)
  }, [])

  // Saat berpindah antar view (beranda <-> hasil analisis), selalu kembali ke paling atas
  // agar tampilan awal konsisten setelah upload berhasil atau kembali ke beranda
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: 'auto' })
    })
    return () => cancelAnimationFrame(raf)
  }, [view])

  // Load history dari IndexedDB saat mount (hanya item valid & belum kedaluwarsa 24 jam)
  useEffect(() => {
    let mounted = true
    ;(async () => {
      if (!IS_CLIENT || !mounted) return
      try {
        const valid = await getValidHistory()
        if (mounted) setAuditHistory(valid)
      } catch {}
      if (mounted) setIsHistoryLoaded(true)
    })()
    return () => { mounted = false }
  }, [])

  // Load admin config dari /api/admin (brandName, logo, auditPrice, maintenanceMode, dll.)
  // Gunakan cache browser (tanpa timestamp) untuk menghindari request jaringan berulang
  // saat halaman di-refresh. Request hanya dilakukan jika cache kosong atau expired.
  useEffect(() => {
    let mounted = true
    const loadAdminConfig = async () => {
      try {
        const res = await fetch('/api/admin?action=config&public=1')
        if (res.ok) {
          const data = await res.json()
          if (mounted) {
            setAdminConfig({
              brandName: data.brandName || 'AuditToko AI',
              brandLogoUrl: data.brandLogoUrl || '',
              auditPrice: data.auditPrice ?? 15000,
              maintenanceMode: data.maintenanceMode === true,
              bannerEnabled: data.bannerEnabled === true,
              bannerType: data.bannerType || 'text',
              bannerText: data.bannerText || '',
              bannerColor: data.bannerColor || 'blue',
              bannerImageUrl: data.bannerImageUrl || '',
              bannerLink: data.bannerLink || '',
              bannerEffect: data.bannerEffect || 'shimmer',
              bannerTextMotion: data.bannerTextMotion || 'marquee',
              aiChatEnabled: data.aiChatEnabled !== false,
              aiCustomKnowledge: data.aiCustomKnowledge || '',
            })
            setAdminConfigLoaded(true)

            // Catat kunjungan halaman ke admin analytics (senyap di latar belakang)
            await fetch('/api/admin', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'recordEvent',
                type: 'visits',
                payload: { page: '/', source: 'direct' },
              }),
            }).catch(() => {})
          }
        }
      } catch {
        if (mounted) setAdminConfigLoaded(true)
      }
    }
    loadAdminConfig()
    return () => { mounted = false }
  }, [])

  // Load progres sesi (HPP, Packing, Iklan, Status Lunas) dari IndexedDB saat mount
  // Hanya di-restor jika belum melewati expiresAt (24 jam sejak upload pertama)
  useEffect(() => {
    let mounted = true
    const now = Date.now()
    ;(async () => {
      if (!IS_CLIENT || !mounted) return
      try {
        const saved = await idbLoad(SESSION_PROGRESS_KEY)
        if (saved) {
          const parsed = saved
          if (parsed.expiresAt && now < parsed.expiresAt && !isRestoringRef.current) {
            isRestoringRef.current = true
            setExpiresAt(parsed.expiresAt)
            setHppInputs(parsed.hppInputs || {})
            setPackingCost(parsed.packingCost || 2000)
            setPackingCostPerProduct(parsed.packingCostPerProduct || {})
            setAdCost(parsed.adCost || 0)
            setTargetProfit(parsed.targetProfit || 0.15)
            setUnlocked(parsed.unlocked || false)
            setPaid(parsed.paid || false)
            setIsAlreadyPaid(parsed.isAlreadyPaid || false)
          } else if (parsed.expiresAt && now >= parsed.expiresAt) {
            await idbRemove(SESSION_PROGRESS_KEY)
          }
        } else {
          // Fallback: coba restore dari localStorage jika IndexedDB kosong.
          // Coba kunci latest dulu, lalu scan semua kunci audit_input_state_* jika latest kosong.
          let restored = false
          try {
            const lsLatest = localStorage.getItem(INPUT_STATE_LATEST_KEY)
            if (lsLatest) {
              const parsed = JSON.parse(lsLatest)
              setHppInputs(parsed.hppInputs || {})
              setPackingCost(parsed.packingCost || 2000)
              setPackingCostPerProduct(parsed.packingCostPerProduct || {})
              setAdCost(parsed.adCost || 0)
              setTargetProfit(parsed.targetProfit || 0.15)
              restored = true
            }
          } catch {}
          if (!restored) {
            try {
              for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i)
                if (k && k.startsWith('audit_input_state_')) {
                  const ls = localStorage.getItem(k)
                  if (ls) {
                    const parsed = JSON.parse(ls)
                    setHppInputs(parsed.hppInputs || {})
                    setPackingCost(parsed.packingCost || 2000)
                    setPackingCostPerProduct(parsed.packingCostPerProduct || {})
                    setAdCost(parsed.adCost || 0)
                    setTargetProfit(parsed.targetProfit || 0.15)
                    restored = true
                    break
                  }
                }
              }
            } catch {}
          }
        }
      } catch {}
    })()
    return () => { mounted = false }
  }, [])

  // Simpan history ke IndexedDB setiap kali berubah
  useEffect(() => {
    if (!isHistoryLoaded) return
    if (!IS_CLIENT) return
    ;(async () => {
      try {
        await idbSave(HISTORY_KEY, auditHistory)
      } catch {}
    })()
  }, [auditHistory, isHistoryLoaded])

  // Simpan progres sesi (HPP, Packing, Iklan, Status Lunas, Target Profit) ke IndexedDB
  // dengan debounce 500ms untuk menghindari write berulang saat pengguna mengetik
  // input HPP / Packing / Iklan. createdAt & expiresAt di-set hanya sekali di handleFileProcessed.
  const saveProgressRef = useRef(null)
  useEffect(() => {
    if (!IS_CLIENT) return
    if (isRestoringRef.current) {
      isRestoringRef.current = false
      return
    }
    if (saveProgressRef.current) clearTimeout(saveProgressRef.current)
    saveProgressRef.current = setTimeout(async () => {
      try {
        const saved = await idbLoad(SESSION_PROGRESS_KEY)
        let existing = { createdAt: null, expiresAt: null }
        if (saved) {
          existing = saved
        }
        const progress = {
          createdAt: existing.createdAt || Date.now(),
          expiresAt: existing.expiresAt || Date.now() + SESSION_TTL_MS,
          hppInputs,
          packingCost,
          packingCostPerProduct,
          adCost,
          targetProfit,
          unlocked,
          paid,
          isAlreadyPaid,
          updatedAt: new Date().toISOString(),
        }
        await idbSave(SESSION_PROGRESS_KEY, progress)
      } catch {}
    }, 500)
    return () => {
      if (saveProgressRef.current) clearTimeout(saveProgressRef.current)
    }
  }, [hppInputs, packingCost, packingCostPerProduct, adCost, targetProfit, unlocked, paid, isAlreadyPaid])

  // Simpan progres sesi ke localStorage sebagai anti-reset saat refresh (F5)
  useEffect(() => {
    if (!IS_CLIENT) return
    const state = {
      hppInputs,
      packingCost,
      packingCostPerProduct,
      adCost,
      targetProfit,
    }
    const key = INPUT_STATE_KEY(fileData?.fileName)
    try {
      localStorage.setItem(key, JSON.stringify(state))
      // Simpan juga ke kunci latest agar dapat dipulihkan meski fileName belum diketahui pada mount
      localStorage.setItem(INPUT_STATE_LATEST_KEY, JSON.stringify(state))
    } catch {}
  }, [hppInputs, packingCost, packingCostPerProduct, adCost, targetProfit, fileData?.fileName])

  // Restore input state dari localStorage saat fileName laporan aktif tersedia
  useEffect(() => {
    if (!IS_CLIENT || !fileData?.fileName) return
    const key = INPUT_STATE_KEY(fileData.fileName)
    try {
      const ls = localStorage.getItem(key)
      if (ls) {
        const parsed = JSON.parse(ls)
        setHppInputs(parsed.hppInputs || {})
        setPackingCost(parsed.packingCost || 2000)
        setPackingCostPerProduct(parsed.packingCostPerProduct || {})
        setAdCost(parsed.adCost || 0)
        setTargetProfit(parsed.targetProfit || 0.15)
      }
    } catch {}
  }, [fileData?.fileName])

  // Simpan packingCost ke history aktif saat berubah (dengan preservasi createdAt/expiresAt)
  useEffect(() => {
    if (!isHistoryLoaded || !activeHistoryId) return
    try {
      setAuditHistory((prev) =>
        prev.map((h) =>
          h.id === activeHistoryId
            ? { ...h, packingCost, createdAt: h.createdAt, expiresAt: h.expiresAt }
            : h
        )
      )
    } catch {}
  }, [packingCost, activeHistoryId, isHistoryLoaded])

  // Simpan adCost ke history aktif saat berubah (dengan preservasi createdAt/expiresAt)
  useEffect(() => {
    if (!isHistoryLoaded || !activeHistoryId) return
    try {
      setAuditHistory((prev) =>
        prev.map((h) =>
          h.id === activeHistoryId
            ? { ...h, adCost, createdAt: h.createdAt, expiresAt: h.expiresAt }
            : h
        )
      )
    } catch {}
  }, [adCost, activeHistoryId, isHistoryLoaded])

  // Deteksi lewat 24 jam sejak upload pertama (expiresAt) setiap 60 detik,
  // hanya saat tab terlihat (tidak di-minimalkan / tidak di-switchover tab lain)
  // agar tidak membebani main thread saat halaman di-refresh atau di-background.
  useEffect(() => {
    let mounted = true
    const interval = setInterval(async () => {
      if (!mounted) return
      // Hanya jalankan jika tab masih terlihat oleh user
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      try {
        // 1. PAPATI riwayat kedaluwarsa (>24 jam) dari IndexedDB dan bersihkan
        //    audittoko_active_id yang merujuk ke item yang sudah tidak valid.
        const valid = await getValidHistory()
        const currentIds = auditHistoryRef.current.map((h) => h.id).sort()
        const validIds = valid.map((h) => h.id).sort()
        if (JSON.stringify(currentIds) !== JSON.stringify(validIds) && mounted) {
          setAuditHistory(valid)
        }

        // 2. Deteksi lewat 24 jam sejak upload pertama (expiresAt session progress)
        const saved = await idbLoad(SESSION_PROGRESS_KEY)
        if (saved) {
          const parsed = saved
          if (parsed.expiresAt && now >= parsed.expiresAt && mounted) {
            await idbRemove(SESSION_PROGRESS_KEY)
            // Riwayat sesi sudah kedaluwarsa: hapus juga audittoko_active_id
            await idbRemove(ACTIVE_ID_KEY)
            setExpiresAt(null)
            setHppInputs({})
            setPackingCost(2000)
            setAdCost(0)
            setTargetProfit(0.15)
            setUnlocked(false)
            setPaid(false)
            setIsAlreadyPaid(false)
            setAnalysisResult(null)
            setFileData(null)
            setAuditHistory([])
            setActiveHistoryId(null)
            setView('home')
          }
        }
      } catch {}
    }, 60000)
    return () => {
      mounted = false
      clearInterval(interval)
    }
  }, [])

  const handleFileProcessed = useCallback(
    async (
      records,
      mapping,
      headers,
      fileName,
      requiredColumnConfidence = {},
      effectiveMarketplace = 'auto',
      allUploadedFiles = [],
      adjustmentRows = []
    ) => {
      justProcessedRef.current = true
      // ============================================================================
      // RESET manual inputs saat file baru di-upload (agar nilai dari file lama
      // tidak menempel dan ikut tersimpan di IndexedDB)
      // Menggunakan variabel lokal karena React state update bersifat async:
      // variabel state (adCost, hppInputs, dll.) masih bernilai lama saat
      // calculateAnalysis dipanggil di baris berikutnya.
      // ============================================================================
      const nextHpp = {}
      const nextPackingCost = 2000
      const nextPackingCostPerProduct = {}
      const nextAdCost = 0

      setHppInputs(nextHpp)
      setPackingCost(nextPackingCost)
      setPackingCostPerProduct(nextPackingCostPerProduct)
      setAdCost(nextAdCost)
      setMarketplace(effectiveMarketplace)

      // Bersihkan progres sesi di IndexedDB dengan data kosong/baru
      const now = Date.now()
      if (IS_CLIENT) {
        ;(async () => {
          try {
            await idbSave(SESSION_PROGRESS_KEY, {
              createdAt: now,
              expiresAt: now + SESSION_TTL_MS,
              hppInputs: nextHpp,
              packingCost: nextPackingCost,
              packingCostPerProduct: nextPackingCostPerProduct,
              adCost: nextAdCost,
              targetProfit,
              unlocked,
              paid,
              isAlreadyPaid,
              updatedAt: new Date().toISOString(),
            })
          } catch {}
        })()
      }

      setShowUploadLoading(true)
      setUploadStartTime(Date.now())
      setUploadProgress({ step: 1, status: 'Membaca struktur kolom laporan...', progress: 10 })

      // Animasi progres tahap audit secara bertahap (total ~2.2–2.8 detik)
      progressTimerRef.current = setInterval(() => {
        setUploadProgress((prev) => {
          if (!prev || prev.progress >= 100) return prev
          const nextProgress = Math.min(100, prev.progress + 14)
          let step = prev.step
          let status = prev.status
          if (nextProgress >= 35 && prev.step < 2) {
            step = 2
            status = 'Menghitung potongan & laba bersih...'
          }
          if (nextProgress >= 70 && prev.step < 3) {
            step = 3
            status = 'Menyiapkan rekomendasi harga...'
          }
          return { step, status, progress: nextProgress }
        })
      }, 280)

      try {
        setFileData({ fileName, headers, records, mapping, adjustmentRows: adjustmentRows || [] })
        setDetectedFormat(marketplace === 'auto' ? 'Terdeteksi Otomatis' : marketplace)
        console.log(`[TIKTOK DEBUG] page.js handleFileProcessed: marketplace=${marketplace}, records=${records?.length || 0}, headers=${headers?.length || 0}, adjustmentRows=${adjustmentRows?.length || 0}, mapping.orderId=${mapping?.orderId}, mapping.productName=${mapping?.productName}, mapping.settlementAmount=${mapping?.settlementAmount}`)
        // === Bangun orderProductMap SEBELUM dispatchParseReport agar parser
        //   nativeParseShopee dapat mencari harga produk dari file Order
        //   untuk baris retur/batal dan membagi pesanan multi-SKU ===
        const orderMapBuilt = buildOrderProductMap(allUploadedFiles || [], effectiveMarketplace || 'shopee')
        const orderProductMap = {}
        if (orderMapBuilt && orderMapBuilt.size > 0) {
          for (const [key, val] of orderMapBuilt) {
            orderProductMap[key] = val
          }
        }

        const result = dispatchParseReport(records, mapping, headers, nextHpp, targetProfit, nextPackingCost, nextPackingCostPerProduct, nextAdCost, adjustmentRows, orderProductMap)
        console.log(`[TIKTOK DEBUG] page.js dispatchParseReport result: products=${result.products?.length || 0}, totalGross=${result.summary?.totalGross || 0}, totalSettlement=${result.summary?.settlementAmount || 0}, deductionBreakdown=${JSON.stringify(result.summary?.deductionBreakdown || [])}`)

        // === Auto-Merge: SETTLEMENT + ORDER (multi-file) ===
        // Jika ada file ORDER di alongside SETTLEMENT, ambil data produk (Nama Produk, SKU, Qty)
        // dari file ORDER dan gabungkan ke hasil SETTLEMENT berdasarkan Order ID.
        // Produk dengan SKU yang sama digabungkan per SKU (bukan per nomor pesanan).
        if (allUploadedFiles && allUploadedFiles.length > 1) {
          const orderFiles = allUploadedFiles.filter((f) => {
            // Klasifikasi role sudah dilakukan oleh classifyFileRole di
            // UploadSection.js (dengan deteksi Tokopedia Settlement terlebih
            // dahulu sebelum deteksi ORDER), jadi percayai properti role.
            // Jangan tambahkan pemeriksaan isSettlementLike di sini karena
            // bisa salah memfilter file Order Tokopedia yang memiliki header
            // yang terlihatan seperti settlement (misal 'Total Penjualan').
            if (f.role !== 'ORDER') return false
            return true
          })
          const settlementFiles = allUploadedFiles.filter((f) => f.role === 'SETTLEMENT')

          console.log('[DEBUG MERGE] allUploadedFiles:', allUploadedFiles.length, '| Settlement files:', settlementFiles.length, '| Order files:', orderFiles.length)
          console.log('[DEBUG MERGE] Order file names:', orderFiles.map(f => f.name))

          // Deklarasi orderProductMap di scope luar agar accessible oleh findOrderItemsFuzzy
          let orderProductMap = {}

          // Ekstrak suffix Order ID (10 digit terakhir) untuk matching lintas marketplace
          const extractOrderIdSuffix = (id) => {
            const n = normalizeOrderId(id)
            return n.length >= 10 ? n.slice(-10) : n
          }

          // Parse tanggal dari berbagai format (DD/MM/YYYY HH:mm:ss atau YYYY-MM-DD HH:mm:ss)
          const parseOrderDate = (dateStr) => {
            if (!dateStr) return null
            // Handle Date objects dari Excel
            if (dateStr instanceof Date) {
              return dateStr
            }
            const s = String(dateStr).trim()
            // Format DD/MM/YYYY HH:mm:ss
            const m1 = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})$/)
            if (m1) return new Date(`${m1[3]}-${m1[2]}-${m1[1]}T${m1[4]}:${m1[5]}:${m1[6]}`)
            // Format YYYY-MM-DD HH:mm:ss
            const m2 = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})$/)
            if (m2) return new Date(`${m2[1]}-${m2[2]}-${m2[3]}T${m2[4]}:${m2[5]}:${m2[6]}`)
            return null
          }

          // Fuzzy match: coba cocokkan berdasarkan Order ID, tanggal, jumlah, SKU + Nama Produk
          const findOrderItemsFuzzy = (normOrderId, sku, productName, orderCreatedTime, settlementAmount) => {
            // 1. Coba exact match Order ID
            if (orderProductMap[normOrderId]) return { items: orderProductMap[normOrderId], key: normOrderId, score: 100 }

            // 2. Coba suffix match Order ID (10 digit terakhir)
            const suffix = extractOrderIdSuffix(normOrderId)
            for (const [key, items] of Object.entries(orderProductMap)) {
              if (extractOrderIdSuffix(key) === suffix) return { items, key, score: 90 }
            }

            // 3. Coba substring match Order ID
            if (normOrderId) {
              for (const [key, items] of Object.entries(orderProductMap)) {
                if (key && (key.includes(normOrderId) || normOrderId.includes(key))) return { items, key, score: 80 }
              }
            }

            // 4. Coba match berdasarkan tanggal sama hari + jumlah (pendekatan Shopee)
            //    Order ID di Settlement dan All Orders TikTok Shop adalah sistem yang berbeda,
            //    jadi pencocokan utama berdasarkan tanggal pembuatan + jumlah.
            if (orderCreatedTime && settlementAmount) {
              const orderDate = parseOrderDate(orderCreatedTime)
              if (orderDate) {
                const orderDateStr = orderDate.toISOString().split('T')[0] // YYYY-MM-DD
                const amountNum = parseNumberUniversal(settlementAmount)
                if (amountNum > 0) {
                  let bestMatch = null
                  let bestScore = 0
                  for (const [key, items] of Object.entries(orderProductMap)) {
                    for (const item of items) {
                      let score = 0
                      const itemDate = parseOrderDate(item.createdTime || item.orderCreatedTime || '')
                      const itemAmount = parseNumberUniversal(item.orderAmount || item.settlementAmount || item.totalAmount || 0)

                      // Tanggal cocok (hari yang sama)
                      if (itemDate) {
                        const itemDateStr = itemDate.toISOString().split('T')[0]
                        if (itemDateStr === orderDateStr) score += 50 // Bonus besar untuk tanggal sama
                      }

                      // Jumlah cocok (selisih < 50%, karena Settlement Amount berbeda dari Order Amount)
                      if (itemAmount > 0 && amountNum > 0) {
                        const diff = Math.abs(amountNum - itemAmount) / Math.max(amountNum, itemAmount)
                        if (diff < 0.50) score += 30
                      }

                      if (score > bestScore && score >= 50) {
                        bestScore = score
                        bestMatch = { items, key, score }
                      }
                    }
                  }
                  if (bestMatch) return bestMatch
                }
              }
            }

            // 5. Coba match berdasarkan tanggal saja (hari yang sama), tanpa memeriksa jumlah
            if (orderCreatedTime) {
              const orderDate = parseOrderDate(orderCreatedTime)
              if (orderDate) {
                const orderDateStr = orderDate.toISOString().split('T')[0]
                for (const [key, items] of Object.entries(orderProductMap)) {
                  for (const item of items) {
                    const itemDate = parseOrderDate(item.createdTime || item.orderCreatedTime || '')
                    if (itemDate) {
                      const itemDateStr = itemDate.toISOString().split('T')[0]
                      if (itemDateStr === orderDateStr) {
                        return { items, key, score: 40 }
                      }
                    }
                  }
                }
              }
            }

            // 6. Coba match berdasarkan SKU + Nama Produk
            if (sku && sku !== '-' && productName) {
              const skuLower = sku.toLowerCase()
              const nameLower = productName.toLowerCase()
              for (const [key, items] of Object.entries(orderProductMap)) {
                for (const item of items) {
                  if (item.sku && item.sku !== '-' && item.sku.toLowerCase() === skuLower &&
                      item.name && item.name.toLowerCase() === nameLower) {
                    return { items, key, score: 70 }
                  }
                }
              }
            }

            // 7. Coba match berdasarkan SKU saja (untuk settlement tanpa orderId,
            //    tapi dengan SKU yang sama di file All Orders)
            if (sku && sku !== '-') {
              const skuLower = sku.toLowerCase()
              for (const [key, items] of Object.entries(orderProductMap)) {
                for (const item of items) {
                  if (item.sku && item.sku !== '-' && item.sku.toLowerCase() === skuLower) {
                    return { items, key, score: 60 }
                  }
                }
              }
            }

            // 8. Coba match berdasarkan tanggal + jumlah (untuk settlement tanpa
            //    orderId dan tanpa SKU, tapi memiliki waktu pembuatan & nominal)
            if (orderCreatedTime && settlementAmount > 0) {
              const orderDate = parseOrderDate(orderCreatedTime)
              if (orderDate) {
                const orderDateStr = orderDate.toISOString().split('T')[0]
                const amountNum = settlementAmount
                let bestMatch = null
                let bestScore = 0
                for (const [key, items] of Object.entries(orderProductMap)) {
                  for (const item of items) {
                    let score = 0
                    const itemDate = parseOrderDate(item.createdTime || item.orderCreatedTime || '')
                    const itemAmount = parseNumberUniversal(item.orderAmount || item.settlementAmount || item.totalAmount || 0)
                    if (itemDate) {
                      const itemDateStr = itemDate.toISOString().split('T')[0]
                      if (itemDateStr === orderDateStr) score += 50
                    }
                    if (itemAmount > 0 && amountNum > 0) {
                      const diff = Math.abs(amountNum - itemAmount) / Math.max(amountNum, itemAmount)
                      if (diff < 0.50) score += 30
                    }
                    if (score > bestScore && score >= 50) {
                      bestScore = score
                      bestMatch = { items, key, score }
                    }
                  }
                }
                if (bestMatch) return bestMatch
              }
            }

            // 9. Coba match berdasarkan tanggal saja (hari yang sama) sebagai
            //    pelindung terakhir untuk settlement tanpa ID, SKU, maupun jumlah
            if (orderCreatedTime) {
              const orderDate = parseOrderDate(orderCreatedTime)
              if (orderDate) {
                const orderDateStr = orderDate.toISOString().split('T')[0]
                for (const [key, items] of Object.entries(orderProductMap)) {
                  for (const item of items) {
                    const itemDate = parseOrderDate(item.createdTime || item.orderCreatedTime || '')
                    if (itemDate) {
                      const itemDateStr = itemDate.toISOString().split('T')[0]
                      if (itemDateStr === orderDateStr) {
                        return { items, key, score: 30 }
                      }
                    }
                  }
                }
              }
            }

            return { items: [], key: null, score: 0 }
          }

          const normalizeOrderId = (id) => {
            let s = String(id || '').trim()
            // Handle scientific notation from Excel (e.g., 5.7689E+17 -> 576890123456789001)
            const sciMatch = s.match(/^(\d+\.?\d*)E([+-]?\d+)$/i)
            if (sciMatch) {
              const [, mantissa, exp] = sciMatch
              const [intPart, fracPart = ''] = mantissa.split('.')
              let digits = intPart + fracPart
              const e = parseInt(exp)
              if (e >= 0) {
                const neededZeros = e - fracPart.length
                if (neededZeros > 0) digits += '0'.repeat(neededZeros)
                digits = digits.replace('.', '')
              } else {
                digits = '0.' + '0'.repeat(-e - 1) + digits
              }
              s = digits
            }
            return s.replace(/[#\s"'-]/g, '').toUpperCase()
          }
          const extractOrderIdFromName = (name) => {
            const m = String(name || '').match(/Pesanan\s*#?\s*([A-Za-z0-9]+)/i)
            return m ? m[1] : null
          }

          if (orderFiles.length > 0) {
            orderProductMap = {}
            let totalOrderRows = 0
            let totalUniqueOrderIds = 0

            // === Kamus alias kolom lintas marketplace untuk orderProductMap ===
            const ORDER_COLUMN_ALIASES = {
              orderId: ['order id', 'order number', 'order sn', 'no. pesanan', 'no pesanan', 'nomor pesanan', 'no order', 'nomor order', 'id pesanan', 'id order', 'transaction id', 'reference id', 'orderid', 'ordernumber', 'orderitemid', 'pesanan id', 'no pemesanan', 'order id shopee', 'order id tiktok', 'order id tokopedia', 'order id lazada', 'order id bukalapak'],
              productName: ['product name', 'item name', 'product title', 'item title', 'nama produk', 'nama barang', 'nama item', 'judul produk', 'judul barang', 'goods name', 'merchandise name', 'produk', 'item', 'barang', 'itemname', 'nama produk shopee', 'nama produk tiktok', 'nama produk tokopedia', 'nama produk lazada', 'sku name', 'sku penjual'],
              sku: ['seller sku', 'sku', 'merchant sku', 'product sku', 'item sku', 'sku variasi', 'variation sku', 'kode sku', 'kode barang', 'kode produk', 'kode item', 'item code', 'product code', 'barcode', 'ean', 'upc', 'sku id', 'nomor sku', 'sku toko', 'tiktok sku', 'shopee sku', 'lazada sku', 'blibli sku', 'merchant sku blibli', 'sellersku'],
              quantity: ['quantity', 'qty', 'item quantity', 'sku quantity', 'jumlah', 'qty terjual', 'jumlah terjual', 'terjual', 'sold qty', 'quantity sold', 'order qty', 'item qty', 'pcs', 'jumlah pcs', 'jumlah unit', 'jumlah produk dibeli'],
              variation: ['variation', 'varian', 'variant', 'sku variasi', 'variasi', 'option', 'opsi', 'varian produk'],
              orderDate: ['order created time', 'created time', 'order date', 'tanggal pesanan', 'waktu pesanan', 'tanggal', 'date', 'order settled time', 'order creation date'],
              orderAmount: ['order amount', 'total order amount', 'total settlement amount', 'gross product sales', 'total product sales', 'sku subtotal before discount', 'harga total', 'total harga', 'harga awal', 'harga awal (rp)', 'harga jual (rp)', 'harga awal produk (rp)', 'harga jual produk (rp)', 'harga awal produk'],
              skuUnitOriginalPrice: ['sku unit original price', 'harga asli satuan sku', 'original unit price', 'harga satuan asli', 'unit original price', 'unit price', 'harga satuan', 'paid price', 'paidprice', 'unitprice']
            }

            const resolveColumn = (row, mapping, key, aliasList) => {
              // Prioritaskan alias kolom (misal orderNumber) sebelum mapping (misal orderItemId)
              // agar kolom "orderNumber" selalu diutamakan atas "orderItemId" sebagai kunci nomor pesanan.
              const lcAliases = aliasList.map(a => String(a).toLowerCase().trim())
              // Generate candidate key variants dari setiap row key untuk menangani
              // normalisasi header oleh parseExcelFile (spasi <-> underscore <-> case)
              const normalizeKey = (k) => String(k || '').toLowerCase().trim()
              const keyVariants = (k) => {
                const low = normalizeKey(k)
                const variants = new Set([low])
                variants.add(low.replace(/_/g, ' '))   // order_id -> order id
                variants.add(low.replace(/\\s+/g, '_')) // order id -> order_id
                variants.add(low.replace(/[^a-z0-9]/g, '')) // orderid
                return variants
              }
              // Iterasi alias menurut urutan prioritas; alias yang cocok pertama kali akan menang
              for (const alias of lcAliases) {
                for (const [rk, rv] of Object.entries(row)) {
                  if (rv === undefined || rv === '') continue
                  const variants = keyVariants(rk)
                  // 1. exact match alias
                  if (variants.has(alias)) return rv
                  // 2. substring match alias
                  if ([...variants].some(v => v.includes(alias) || alias.includes(v))) return rv
                }
              }
              // Fallback: gunakan mapping dari smartMapHeaders jika alias tidak cocok
              const mapped = mapping && mapping[key]
              if (mapped && row[mapped] !== undefined && row[mapped] !== '') return row[mapped]
              return undefined
            }

            const returnOrderLookup = {}


            for (const ofile of orderFiles) {
              const { records: orecords, mapping: omapping } = ofile
              if (!orecords || !omapping) {
                console.log('[DEBUG MERGE] ORDER file skipped: no records or mapping', { name: ofile.name, hasRecords: !!orecords, hasMapping: !!omapping })
                continue
              }

              console.log('[DEBUG MERGE] ORDER file mapping:', { name: ofile.name, orderId: omapping.orderId, productName: omapping.productName, sku: omapping.sku, quantity: omapping.quantity, records: orecords?.length })

              // Debug: log 3 baris pertama untuk memverifikasi resolveColumn menemukan kolom TikTok
              orecords.slice(0, 3).forEach((row, ri) => {
                console.log(`[DEBUG MERGE] ORDER row[${ri}] ${ofile.name}:`, {
                  orderId: resolveColumn(row, omapping, 'orderId', ORDER_COLUMN_ALIASES.orderId),
                  productName: resolveColumn(row, omapping, 'productName', ORDER_COLUMN_ALIASES.productName),
                  sku: resolveColumn(row, omapping, 'sku', ORDER_COLUMN_ALIASES.sku),
                  rowKeys: Object.keys(row).slice(0, 8)
                })
              })

              // === Helper: pencarian nilai kolom secara case-insensitive ===
              // Digunakan sebagai fallback untuk header camelCase Lazada (orderNumber,
              // sellerSku, itemName, paidPrice, unitPrice) agar tidak sensitif huruf
              // besar/kecil atau spasi/underscore.
              const getRowValueCI = (row, aliasList) => {
                const lcAliases = aliasList.map(a => String(a).toLowerCase().trim())
                for (const [rk, rv] of Object.entries(row)) {
                  if (rv === undefined || rv === '') continue
                  const rkLow = String(rk || '').toLowerCase().trim()
                  if (lcAliases.includes(rkLow)) return rv
                  const rkClean = rkLow.replace(/[^a-z0-9]/g, '')
                  if (lcAliases.some(a => a.replace(/[^a-z0-9]/g, '') === rkClean)) return rv
                }
                return undefined
              }

              const rowKeysLower = Object.keys(orecords[0] || {}).map(k => String(k || '').toLowerCase().trim())
              const orderNumberCol = Object.keys(orecords[0] || {}).find(k => k.toLowerCase() === 'ordernumber')
              const itemNameCol = Object.keys(orecords[0] || {}).find(k => k.toLowerCase() === 'itemname')
              const sellerSkuCol = Object.keys(orecords[0] || {}).find(k => k.toLowerCase() === 'sellersku')
              const paidPriceCol = Object.keys(orecords[0] || {}).find(k => k.toLowerCase() === 'paidprice')
              const unitPriceCol = Object.keys(orecords[0] || {}).find(k => k.toLowerCase() === 'unitprice')

              for (const row of orecords) {
                const forcedOidRaw = orderNumberCol ? row[orderNumberCol] : undefined
                const forcedPnRaw = itemNameCol ? row[itemNameCol] : undefined
                const forcedSkuRaw = sellerSkuCol ? row[sellerSkuCol] : undefined
                const forcedSkuPriceRaw = paidPriceCol ? row[paidPriceCol] : (unitPriceCol ? row[unitPriceCol] : undefined)

                const oidRaw = forcedOidRaw ?? resolveColumn(row, omapping, 'orderId', ORDER_COLUMN_ALIASES.orderId) ?? getRowValueCI(row, ORDER_COLUMN_ALIASES.orderId)
                const oid = oidRaw !== undefined ? String(oidRaw).trim() : ''
                if (!oid) continue
                // Skip baris deskripsi kolom (TikTok All Orders baris ke-2):
                // orderId yang terlihat seperti teks deskripsi (bukan ID pesanan asli)
                const oidLower = oid.toLowerCase()
                const descColKeywords = [
                  'platform unique order id', 'unique order id', 'order id',
                  'product title', 'product name', 'item name', 'goods name',
                  'unique sku id', 'seller sku', 'sku id', 'sku',
                  'quantity', 'item quantity', 'variation', 'variant',
                  'order date', 'created time', 'order amount', 'total amount'
                ]
                const isDescCol = descColKeywords.some(kw => oidLower.includes(kw)) ||
                  (oidLower.endsWith('.') && oid.length < 100)
                if (isDescCol) {
                  console.log(`[DEBUG MERGE] Skip desc-col row in ${ofile.name}: orderId="${oid}"`)
                  continue
                }
                // === Semua status pesanan diizinkan (Delivered, Canceled, Cancelled, Failed Delivery, dll.)
                // Jangan difilter berdasarkan status agar orderProductMap mencakup
                // seluruh pesanan termasuk yang gagal kirim COD / retur.
                const normOid = normalizeOrderId(oid)

                const pnRaw = forcedPnRaw ?? resolveColumn(row, omapping, 'productName', ORDER_COLUMN_ALIASES.productName) ?? getRowValueCI(row, ORDER_COLUMN_ALIASES.productName)
                const pn = pnRaw !== undefined ? String(pnRaw).trim() : ''

                const skuRaw = forcedSkuRaw ?? resolveColumn(row, omapping, 'sku', ORDER_COLUMN_ALIASES.sku) ?? getRowValueCI(row, ORDER_COLUMN_ALIASES.sku)
                const sku = skuRaw !== undefined ? String(skuRaw).trim() : ''

                const variRaw = resolveColumn(row, omapping, 'variation', ORDER_COLUMN_ALIASES.variation) ?? getRowValueCI(row, ORDER_COLUMN_ALIASES.variation)
                const vari = variRaw !== undefined ? String(variRaw).trim() : ''

                const qtyRaw = resolveColumn(row, omapping, 'quantity', ORDER_COLUMN_ALIASES.quantity) ?? getRowValueCI(row, ORDER_COLUMN_ALIASES.quantity)
                const qty = qtyRaw !== undefined ? Math.max(1, parseInt(qtyRaw) || 1) : 1

                const createdTimeRaw = resolveColumn(row, omapping, 'orderDate', ORDER_COLUMN_ALIASES.orderDate) ?? getRowValueCI(row, ORDER_COLUMN_ALIASES.orderDate)
                const createdTime = createdTimeRaw !== undefined ? String(createdTimeRaw) : ''

                const orderAmtRaw = resolveColumn(row, omapping, 'orderAmount', ORDER_COLUMN_ALIASES.orderAmount) ?? getRowValueCI(row, ORDER_COLUMN_ALIASES.orderAmount)
                const orderAmount = orderAmtRaw !== undefined ? parseNumberUniversal(orderAmtRaw) || 0 : 0

                const skuUnitPriceRaw = forcedSkuPriceRaw ?? resolveColumn(row, omapping, 'skuUnitOriginalPrice', ORDER_COLUMN_ALIASES.skuUnitOriginalPrice) ?? getRowValueCI(row, ORDER_COLUMN_ALIASES.skuUnitOriginalPrice)
                const skuUnitOriginalPrice = skuUnitPriceRaw !== undefined ? parseNumberUniversal(skuUnitPriceRaw) : 0

                totalOrderRows++
                if (!orderProductMap[normOid]) {
                  totalUniqueOrderIds++
                  orderProductMap[normOid] = []
                }
                orderProductMap[normOid].push({ name: pn || '', sku: sku || '-', qty, originalOrderId: oid, variation: vari || '', createdTime: createdTime || '', orderAmount: orderAmount, skuUnitOriginalPrice })
                // Isi returnOrderLookup untuk enrich tabel Rincian Barang Retur
                // (termasuk pesanan Canceled / Cancelled / Batal yang mungkin
                // tidak dihitung sebagai penjualan namun perlu nama/harga produk)
                if (!returnOrderLookup[normOid]) {
                  returnOrderLookup[normOid] = {
                    name: pn || '',
                    sku: sku || '-',
                    skuUnitOriginalPrice: skuUnitOriginalPrice
                  }
                }
              }
            }

            console.log('[DEBUG MERGE] orderData rows:', totalOrderRows, '| unique order IDs:', totalUniqueOrderIds)

            // Fallback: jika orderProductMap masih kosong (resolveColumn tidak ketemu kolom),
            // coba bangun ulang dengan deteksi posisi kolom (kolom pertama = Order ID, dst.)
            if (Object.keys(orderProductMap).length === 0) {
              console.warn('[DEBUG MERGE] orderProductMap kosong, mencoba fallback deteksi posisi kolom...')
              for (const ofile of orderFiles) {
                const { records: orecords } = ofile
                if (!orecords) continue
                for (const row of orecords) {
                  const keys = Object.keys(row)
                  if (keys.length >= 1) {
                    const oid = String(row[keys[0]] || '').trim()
                    const pn = keys.length >= 2 ? String(row[keys[1]] || '').trim() : ''
                    const sku = keys.length >= 3 ? String(row[keys[2]] || '').trim() : '-'
                    if (oid && oid.toLowerCase() !== 'order id' && oid.toLowerCase() !== 'no. pesanan') {
                      const normOid = normalizeOrderId(oid)
                      if (!orderProductMap[normOid]) orderProductMap[normOid] = []
                      const qtyFallback = keys.length >= 4 ? Math.max(1, parseInt(row[keys[3]]) || 1) : 1
                      orderProductMap[normOid].push({ name: pn || '', sku: sku || '-', qty: qtyFallback, originalOrderId: oid, variation: '', createdTime: '', orderAmount: 0 })
                    }
                  }
                }
              }
              console.log('[TIKTOK MERGE CHECK FALLBACK]', { orderMapKeys: Object.keys(orderProductMap), sampleItem: Object.values(orderProductMap)[0] || null })
            }

            // === VERIFIKASI TIKTOK MERGE (F12 Console) ===
            console.log('[TIKTOK MERGE CHECK]', {
              detectedFiles: orderFiles.map(f => ({ name: f.name, role: f.role, marketplace: f.marketplace, records: f.records?.length })),
              orderMapKeys: Object.keys(orderProductMap),
              sampleItem: Object.values(orderProductMap)[0] || null
            })

            const mergedProducts = []
            let matchedCount = 0
            let unmatchedCount = 0
            const consumedOrderItems = new Set()

            for (const p of result.products) {
              let orderId = p.orderId || (p.uniqueOrders && Array.from(p.uniqueOrders)[0]) || ''
              if (!orderId && p.name) {
                const extracted = extractOrderIdFromName(p.name)
                if (extracted) orderId = extracted
              }
              const normOrderId = normalizeOrderId(orderId)
              // Debug: log properti produk settlement sebelum fuzzy matching
              if (matchedCount + unmatchedCount < 3) {
                console.log(`[DEBUG MERGE] Product props:`, {
                  orderId: p.orderId,
                  name: p.name,
                  sku: p.sku,
                  orderCreatedTime: p.orderCreatedTime,
                  settlementAmount: p.settlementAmount,
                  grossRevenue: p.grossRevenue,
                  uniqueOrders: p.uniqueOrders ? Array.from(p.uniqueOrders) : []
                })
              }
              // Gunakan fuzzy matching untuk mencari order item dari file All Orders
              const pName = p.name || ''
              const fuzzyResult = findOrderItemsFuzzy(normOrderId, p.sku || '', pName, p.orderCreatedTime, p.settlementAmount)
              let orderItems = fuzzyResult.items
              const matchedKey = fuzzyResult.key || normOrderId

              if (orderItems.length > 0) {
                matchedCount++
                // Cari item order yang belum dikonsumsi, prioritas cocok SKU
                let matchedIdx = -1
                if (p.sku && p.sku !== '-') {
                  matchedIdx = orderItems.findIndex(
                    (oi, idx) => oi.sku !== '-' && oi.sku === p.sku && !consumedOrderItems.has(`${normOrderId}_${idx}`)
                  )
                }
                if (matchedIdx === -1) {
                  matchedIdx = orderItems.findIndex(
                    (oi, idx) => !consumedOrderItems.has(`${normOrderId}_${idx}`)
                  )
                }
                if (matchedIdx !== -1) {
                  consumedOrderItems.add(`${matchedKey}_${matchedIdx}`)
                }
                const matched = matchedIdx !== -1 ? orderItems[matchedIdx] : null

                if (matched) {
                  // Prioritaskan Nama Produk dari file ORDER jika tersedia dan bukan kosong.
                  const orderName = matched.name && matched.name.trim() !== '' ? matched.name : ''
                  const settlementName = p.name && !p.name.startsWith('Pesanan #') ? p.name : ''
                  const finalName = orderName || settlementName || matched.name || p.name

                  console.log('[DEBUG MERGE] Product match:', { orderId: normOrderId, orderName, settlementName, finalName, matchedName: matched.name, settlementNameRaw: p.name })

                  mergedProducts.push({
                    ...p,
                    name: finalName,
                    sku: matched.sku !== '-' ? matched.sku : p.sku,
                    variation: matched.variation || p.variation || '',
                    // Lazada Settlement parser sudah mencakup qty yang akurat dari orderProductMap.
                    // Jangan timpa dengan matched.qty dari satu baris order saja.
                    unitsSold: effectiveMarketplace === 'lazada' ? (p.unitsSold || 0) : (matched ? (matched.qty || p.unitsSold || 0) : (p.unitsSold || 0)),
                  })
                } else {
                  unmatchedCount++
                  mergedProducts.push(p)
                }
              } else {
                unmatchedCount++
                mergedProducts.push(p)
              }
            }

            console.log('[DEBUG MERGE] settlement products:', result.products.length, '| matched with order data:', matchedCount, '| unmatched:', unmatchedCount)
            // Log sample order IDs for debugging
            const sampleSettlementIds = result.products.slice(0, 3).map(p => p.orderId).filter(Boolean)
            const sampleOrderIds = Object.keys(orderProductMap).slice(0, 3)
            console.log('[DEBUG MERGE] sample settlement orderIds:', sampleSettlementIds, '| sample ORDER keys:', sampleOrderIds)

            console.log('[AUDIT DEBUG]', { sampleRecord: records?.[0] || null, orderMapSize: Object.keys(orderProductMap || {}).length || 0, sampleOrderMapEntry: orderProductMap ? Object.entries(orderProductMap || {})[0] : null })
            const bySku = {}
            for (const p of mergedProducts) {
              // Kelompokkan per SKU unik (akumulasi qty dari beberapa pesanan) agar
              // setiap SKU hanya muncul SATU baris, bukan 1 baris per transaksi.
              // Jika SKU kosong/'-', gunakan nama produk sebagai kunci grup.
              const skuKey = p.sku && p.sku !== '-' ? p.sku : null
              const nameKey = p.name ? String(p.name).trim() : ''
              const key = skuKey
                ? `SKU::${skuKey}`
                : (nameKey && !/^(pesanan #|produk tanpa nama|dana penjualan)/i.test(nameKey)
                  ? `NAME::${nameKey}`
                  : `ROW::${p.id || nameKey || 'row'}`)
              if (!bySku[key]) {
                bySku[key] = {
                  ...p,
                  unitsSold: 0, grossRevenue: 0, settlementAmount: 0, marketplaceFees: 0, refunds: 0,
                  _bestName: p.name, _bestSku: p.sku
                }
              }
              const acc = bySku[key]
              acc.unitsSold += p.unitsSold || 0
              acc.grossRevenue += p.grossRevenue || 0
              acc.settlementAmount += p.settlementAmount || 0
              acc.marketplaceFees += p.marketplaceFees || 0
              acc.refunds += p.refunds || 0
              // Pilih nama produk terbaik (bukan fallback generik) dari semua produk dalam grup
              const pName = String(p.name || '').trim()
              const isGenericName = /^(pesanan #|produk tanpa nama|dana penjualan)/i.test(pName)
              const accBestName = String(acc._bestName || '').trim()
              const accIsGeneric = /^(pesanan #|produk tanpa nama|dana penjualan)/i.test(accBestName)
              if (!isGenericName && (accIsGeneric || !accBestName)) {
                acc._bestName = p.name
              }
              // Pilih SKU terbaik (valid, bukan '-') dari semua produk dalam grup
              if (p.sku && p.sku !== '-' && (!acc._bestSku || acc._bestSku === '-')) {
                acc._bestSku = p.sku
              }
              if (p.uniqueOrders && Array.from(p.uniqueOrders).length > 0) {
                if (!acc.uniqueOrders) acc.uniqueOrders = new Set()
                for (const oid of p.uniqueOrders) acc.uniqueOrders.add(oid)
              }
            }
            result.products = Object.values(bySku).map(p => {
              p.name = p._bestName || p.name
              p.sku = (p._bestSku && p._bestSku !== '-') ? p._bestSku : p.sku
              delete p._bestName
              delete p._bestSku
              if (p.uniqueOrders) p.uniqueOrders = Array.from(p.uniqueOrders)
              return p
            })

            // Bangun orderNameLookup dari orderProductMap untuk resolusi nama produk
            // di tabel HppInputTable & ProfitLeakTable saat nama masih fallback generik.
            const builtOrderNameLookup = {}
            for (const [oid, items] of Object.entries(orderProductMap || {})) {
              if (!Array.isArray(items)) continue
              const normOid = normalizeOrderId(oid)
              const namedItem = items.find(oi => oi.name && oi.name.trim() !== '')
              if (namedItem) {
                builtOrderNameLookup[`oid:${normOid}`] = namedItem.name
                builtOrderNameLookup[`oid:${oid}`] = namedItem.name
              }
              const skuItem = items.find(oi => oi.sku && oi.sku !== '-')
              if (skuItem && skuItem.name) {
                builtOrderNameLookup[`sku:${skuItem.sku}`] = skuItem.name
              }
            }
            setOrderNameLookup(builtOrderNameLookup)

            console.log('[DEBUG MERGE] final SKU count after group:', result.products.length)

            // === Simpan total asli dari parser Lazada (hindari penimpaan) ===
            if (effectiveMarketplace === 'lazada' && result.summary) {
              result._lazadaSummarySnapshot = {
                totalGross: result.summary.totalGross,
                totalPotongan: result.summary.totalGrossDeduction,
                totalSettlement: result.summary.settlementAmount,
                deductionBreakdown: JSON.parse(JSON.stringify(result.summary.deductionBreakdown || []))
              }
            }

            // === Gabungkan returnedOrders dari file ORDER ke result.returnedOrders ===
            // File Order Shopee biasanya memiliki data pengembalian dana (retur) yang
            // lebih lengkap daripada file Income.released. Pastikan returnedOrders
            // dari keduanya tercakup agar Tabel Barang Retur & Pecahan Potongan akurat.
            for (const ofile of orderFiles) {
              const { records: orecords, mapping: omapping } = ofile
              if (!orecords || !omapping) continue
              const oidCol = omapping.orderId
              const pnCol = omapping.productName
              const skuCol = omapping.sku
              const qtyCol = omapping.quantity
              const refundCol = omapping.refund
              const statusCol = omapping.status
              for (const row of orecords) {
                const oid = oidCol && row[oidCol] !== undefined ? String(row[oidCol]).trim() : ''
                if (!oid) continue
                const statusText = String(row[statusCol] || '').toLowerCase()
                const isReturn = /return|refund|retur|pengembalian/.test(statusText)
                const refundVal = refundCol && row[refundCol] !== undefined ? Math.abs(parseNumberUniversal(row[refundCol])) : 0
                if (!isReturn && refundVal <= 0) continue
                const pn = pnCol && row[pnCol] !== undefined ? String(row[pnCol]).trim() : ''
                const sku = skuCol && row[skuCol] !== undefined ? String(row[skuCol]).trim() : ''
                const qty = qtyCol && row[qtyCol] !== undefined ? parseNumberUniversal(row[qtyCol]) || 1 : 1
                const returnCost = (omapping.settlementAmount && row[omapping.settlementAmount] !== undefined ? Math.abs(parseNumberUniversal(row[omapping.settlementAmount])) : 0) || refundVal || 0
                const normOid = normalizeOrderId(oid)
                // Fallback 1: orderProductMap (dari parsing file Order)
                const orderProducts = orderProductMap[normOid] || []
                const matchedProductName = orderProducts.find((op) => op.name && op.name.trim() !== '')?.name || ''
                // Fallback 2: scan semua kolom HEADER (keys row) untuk cari kolom yang namanya cocok produk
                let headerBasedPn = ''
                if (!pn && !matchedProductName) {
                  const productHeaderPatterns = /produk|barang|item|nama(?! penerima)|jual|model|varian|type|merk|judul/
                  for (const colKey of Object.keys(row)) {
                    const colLower = String(colKey || '').toLowerCase()
                    // Skip kolom non-produk
                    if (/no\. pesanan|no pesanan|order id|sku|harga|jumlah|berat|waktu|tanggal|status|metode|resi|pembayaran|voucher|diskon|ongkir|referensi|username|nama penerima|telepon|alamat|kota|kabupaten|provinsi|opsi pengiriman|kurir|catatan|note|resi pengiriman|no resi/.test(colLower)) continue
                    if (productHeaderPatterns.test(colLower)) {
                      const val = String(row[colKey] || '').trim()
                      if (val && val.length > 1) {
                        headerBasedPn = val
                        break
                      }
                    }
                  }
                }
                const finalPn = pn || matchedProductName || headerBasedPn || ''
                const alreadyExists = result.returnedOrders.some((r) => normalizeOrderId(r.orderId || '') === normOid)
                if (!alreadyExists) {
                  result.returnedOrders.push({
                    orderId: oid,
                    productName: finalPn || `Pesanan #${oid}`,
                    sku: sku || '-',
                    quantity: qty,
                    refundAmount: refundVal,
                    returnCost: returnCost,
                    status: 'returned',
                    productPrice: 0,
                  })
                }
              }
            }

            // === Hubungkan orderProductMap ke returnedOrders, shippingDifferenceItems, dan claims ===
            // Isi productName dan sku dari file ORDER sehingga tidak menampilkan
            // fallback "Produk Tanpa Nama" dan SKU "-" pada tabel Barang Retur
            // maupun tabel Selisih Ongkir (Beban Penjual).
            const fillProductFromOrderMap = (items) => {
              for (const item of items) {
                const normOid = normalizeOrderId(item.orderId || '')
                // Selalu bersihkan nama produk dari teks keterangan biaya,
                // meskipun orderProductMap tidak punya entri untuk order ini.
                if (item.productName !== undefined) {
                  const isCostText = /ongkir gagal kirim|cod|return shipping fee|biaya hangus|selisih ongkir/i.test(String(item.productName))
                  if (isCostText) {
                    item.productName = item.productName.replace(/ongkir gagal kirim|cod|return shipping fee|biaya hangus|selisih ongkir/gi, '').trim() || '-'
                  }
                }
                const orderItems = orderProductMap[normOid]
                // Fallback ke returnOrderLookup jika orderProductMap tidak punya entri
                // (misal pesanan Canceled / Batal yang hanya ada di Account Statement)
                const lookupOrderItems = orderItems || (returnOrderLookup[normOid] ? [returnOrderLookup[normOid]] : [])
                if (!normOid || !lookupOrderItems || lookupOrderItems.length === 0) continue
                // Gabungkan semua nama produk dalam satu nomor pesanan dengan koma
                const joinedNames = lookupOrderItems
                  .map((oi) => oi.name && oi.name.trim() !== '' ? oi.name : '')
                  .filter(Boolean)
                const finalName = joinedNames.length > 0 ? joinedNames.join(', ') : ''
                // Ambil SKU: prioritas item yang memiliki SKU, kalau tidak ada ambil dari item pertama
                const matchedSku = lookupOrderItems.find((oi) => oi.sku && oi.sku !== '-') || lookupOrderItems[0]
                const finalSku = matchedSku.sku && matchedSku.sku !== '-' ? matchedSku.sku : (item.sku || '-')
                // Cari order item yang cocok dengan SKU atau nama produk item ini
                // (untuk mengisi quantity dan harga produk asli pada tabel retur)
                const matchedItem = lookupOrderItems.find(oi =>
                  (item.sku && item.sku !== '-' && oi.sku && oi.sku !== '-' && oi.sku === item.sku) ||
                  (item.productName && oi.name && String(oi.name).trim() === String(item.productName).trim())
                ) || lookupOrderItems[0]
                // Isi properti yang dibaca oleh tabel retur (HppInputTable): productName, sku
                // Prioritaskan Nama Produk asli dari file Order (itemName / productName)
                // jika nama saat ini kosong, "-", atau berisi teks keterangan biaya
                // (seperti "Ongkir gagal kirim COD" / "Return Shipping Fee").
                if (item.productName !== undefined) {
                  const isGenericOrCostText = !item.productName ||
                    item.productName === '-' ||
                    item.productName.startsWith('Pesanan #') ||
                    /ongkir gagal kirim|cod|return shipping fee|biaya hangus|selisih ongkir/i.test(String(item.productName))
                  // Gunakan nama dari matchedItem atau item lain dalam order jika finalName kosong
                  const anyNamedItem = lookupOrderItems.find(oi => oi.name && oi.name.trim() !== '' && !/ongkir gagal kirim|cod|return shipping fee|biaya hangus|selisih ongkir/i.test(oi.name))
                  const fallbackName = finalName || (anyNamedItem ? anyNamedItem.name : '') || (matchedItem && matchedItem.name && matchedItem.name.trim() !== '' ? matchedItem.name : '')
                  if ((isGenericOrCostText || !item.productName) && fallbackName) {
                    item.productName = fallbackName
                  }
                }
                // Timpa harga produk dengan Harga Produk asli dari file Order
                // (paidPrice / unitPrice) apabila harga produk saat ini bernilai 0.
                // Cari harga dari matchedItem atau item lain dalam order yang memiliki skuUnitOriginalPrice.
                if ((item.productPrice === undefined || item.productPrice === 0 || item.productPrice === null) && lookupOrderItems && lookupOrderItems.length > 0) {
                  const itemWithPrice = lookupOrderItems.find(oi => oi.skuUnitOriginalPrice && oi.skuUnitOriginalPrice > 0) || matchedItem
                  if (itemWithPrice && itemWithPrice.skuUnitOriginalPrice) {
                    item.productPrice = itemWithPrice.skuUnitOriginalPrice
                  }
                }
                if ((item.originalProductPrice === undefined || item.originalProductPrice === 0 || item.originalProductPrice === null) && lookupOrderItems && lookupOrderItems.length > 0) {
                  const itemWithPrice = lookupOrderItems.find(oi => oi.skuUnitOriginalPrice && oi.skuUnitOriginalPrice > 0) || matchedItem
                  if (itemWithPrice && itemWithPrice.skuUnitOriginalPrice) {
                    item.originalProductPrice = itemWithPrice.skuUnitOriginalPrice
                  }
                }
                if (item.sku === undefined || item.sku === '' || item.sku === '-') {
                  if (finalSku && finalSku !== '-') item.sku = finalSku
                } else if (item.sku !== undefined && finalSku && finalSku !== '-') {
                  item.sku = finalSku
                }
                // Isi quantity (Jumlah PCS) dan harga produk asli dari file Order
                if (item.quantity !== undefined && matchedItem && matchedItem.qty) {
                  item.quantity = matchedItem.qty
                }
                // Timpa harga produk dengan Harga Produk asli dari file Order
                // (paidPrice / unitPrice) apabila harga produk saat ini bernilai 0.
                if ((item.productPrice === undefined || item.productPrice === 0 || item.productPrice === null) && matchedItem && matchedItem.skuUnitOriginalPrice) {
                  item.productPrice = matchedItem.skuUnitOriginalPrice
                }
                if ((item.originalProductPrice === undefined || item.originalProductPrice === 0 || item.originalProductPrice === null) && matchedItem && matchedItem.skuUnitOriginalPrice) {
                  item.originalProductPrice = matchedItem.skuUnitOriginalPrice
                }
                // Isi properti yang dibaca oleh tabel selisih ongkir (ResultsSection): product, sku
                if (item.product !== undefined) {
                  if (finalName) item.product = finalName
                }
              }
            }

            fillProductFromOrderMap(result.returnedOrders || [])
            fillProductFromOrderMap(result.summary?.shippingDifferenceItems || [])
            fillProductFromOrderMap(result.claims || [])
          }
        }

        // === Zero-Safety Trigger di page.js (pelindung terakhir sebelum ResultsSection) ===
        // Jika ada baris data namun total omzet kotor atau total dana cair <= 0,
        // JANGAN lanjut ke halaman hasil Rp 0. Lempar sinyal agar UploadSection
        // menampilkan kotak kuning Fallback Manual Mapping.
        // Lewati pengecekan untuk marketplace yang dikenal (bukan auto/generic)
        // karena native parser masing-masing akan menangani analisis dengan benar.
        const isKnownMarketplace = effectiveMarketplace !== 'auto' && effectiveMarketplace !== 'generic'
        if (records.length > 0 && !isKnownMarketplace) {
          // Zero-safety: total omzet atau dana cair <= 0
          if (result.summary.totalGross <= 0 || result.summary.settlementAmount <= 0) {
            throw new Error('ZERO_SAFETY_TRIGGERED')
          }

          // Strict Confidence Check: kolom wajib confidence < 80
          const requiredConfidenceBelowThreshold =
            (requiredColumnConfidence.productPrice !== undefined && requiredColumnConfidence.productPrice < 80) ||
            (requiredColumnConfidence.settlementAmount !== undefined && requiredColumnConfidence.settlementAmount < 80)

          if (requiredConfidenceBelowThreshold) {
            throw new Error('ZERO_SAFETY_TRIGGERED')
          }
        }

        // === Apply Auto-Merge & Grouping (skip untuk Lazada) ===
        // Lazada parser sudah menghasilkan totalGross, totalSettlement,
        // dan deductionBreakdown yang 100% akurat — jangan timpa.
        if (effectiveMarketplace !== 'lazada' && !result._tokopediaHybrid) {
        try {
          const orderMap = buildOrderProductMap(allUploadedFiles || [], effectiveMarketplace || 'shopee');
          // Rekonstruksi deductionBreakdownMap dari summary agar dapat diperbarui
          // dengan kolom potongan dari baris order yang diekspansi melalui orderProductMap.
          const deductionBreakdownMap = {}
          for (const d of (result.summary.deductionBreakdown || [])) {
            deductionBreakdownMap[String(d.label).toLowerCase()] = { label: d.label, amount: d.amount || 0 }
          }
          applyAutoMergeAndGrouping(result, orderMap, !!orderMap && orderMap.size > 0, deductionBreakdownMap);
        } catch (e) {
          console.warn('[AUTO-MERGE] applyAutoMergeAndGrouping skipped:', e.message);
        }
        }
        // === Pastikan deductionBreakdown & shippingDifferenceItems dari hasil
        // parsing Settlement tetap utuh di result.summary setelah proses
        // penggabungan file (tidak dikosongkan atau tertimpa), sehingga
        // tabel "Pecahan Potongan per Kolom Asli Excel" dan
        // "Rincian Selisih Ongkir (Beban Penjual)" merender data aslinya. ===
        if (result.summary) {
          result.summary.deductionBreakdown = Array.isArray(result.summary.deductionBreakdown)
            ? result.summary.deductionBreakdown
            : []
          result.summary.shippingDifferenceItems = Array.isArray(result.summary.shippingDifferenceItems)
            ? result.summary.shippingDifferenceItems
            : []
        }


        // === Kembalikan total asli parser Lazada (hindari penimpaan hasil penggabungan) ===
        if (effectiveMarketplace === 'lazada' && result._lazadaSummarySnapshot && result.summary) {
          const s = result._lazadaSummarySnapshot
          result.summary.totalGross = s.totalGross
          result.summary.totalGrossDeduction = s.totalPotongan
          result.summary.settlementAmount = s.totalSettlement
          result.summary.deductionBreakdown = s.deductionBreakdown
          delete result._lazadaSummarySnapshot
        }

        // === Samakan totalDeductions & totalPotongan dengan (totalGross - totalSettlement) ===
        // untuk laporan mutasi vertikal Lazada (atau ketika deductionBreakdown sudah cocok 100%)
        // agar kartu Total Potongan Marketplace & Saldo Terverifikasi tidak menerima angka
        // membesar dari penjumlahan selisih produk dan tanpa "Lainnya / Tidak Teridentifikasi".
        if (result.summary && !result._tokopediaHybrid) {
          const totalGross = new Decimal(result.summary.totalGross || 0)
          const settlementAmount = new Decimal(result.summary.settlementAmount || 0)
          const totalDeductions = totalGross.minus(settlementAmount).toNumber()
          result.summary.totalDeductions = totalDeductions
          result.summary.totalPotongan = totalDeductions
          result.summary.totalGrossDeduction = totalDeductions
        }

        setAnalysisResult(normalizeAnalysisResult(result))

        // Set createdAt & expiresAt (24 jam sejak upload pertama) di IndexedDB
        // Tidak di-reset saat pengguna hanya mengedit input HPP/Packing/Iklan.
        const now = Date.now()
        setExpiresAt(now + SESSION_TTL_MS)
        if (IS_CLIENT) {
          ;(async () => {
            try {
              const existing = await idbLoad(SESSION_PROGRESS_KEY)
              let parsed = { createdAt: null, expiresAt: null }
              if (existing) {
                parsed = existing
              }
              await idbSave(SESSION_PROGRESS_KEY, {
                createdAt: parsed.createdAt || now,
                expiresAt: parsed.expiresAt || now + SESSION_TTL_MS,
                hppInputs,
                packingCost,
                adCost,
                targetProfit,
                unlocked,
                paid,
                isAlreadyPaid,
                updatedAt: new Date().toISOString(),
              })
            } catch {}
          })()
        }

        // === ANTI-DUPLIKAT RIWAYAT 24 JAM ===
        const totalSettlement = result.summary?.settlementAmount || 0
        const name = fileName || 'laporan-penjualan.xlsx'

        // Cek apakah file dengan nama yang sama masih aktif di riwayat valid
        // (belum dihapus dari popup & belum lewat 24 jam sejak createdAt)
        const validHistory = await getValidHistory()
        const existingHistoryItem = validHistory.find((h) => h.fileName === name)

        if (existingHistoryItem) {
          // File sudah ada di riwayat (belum dihapus): JANGAN tambahkan baris baru.
          // Langsung muat item riwayat yang sudah ada (pertahankan HPP yang diisi & status isUnlocked).
          const isPaid = existingHistoryItem.isPaid === true
          setAnalysisResult(
            existingHistoryItem.analysisResult || {
              summary: existingHistoryItem.summary,
              products: existingHistoryItem.products,
              lossProducts: existingHistoryItem.lossProducts || [],
              fakeStarProducts: existingHistoryItem.fakeStarProducts || [],
              claims: existingHistoryItem.claims || [],
              returnedOrders: existingHistoryItem.returnedOrders || [],
              detectedColumns: existingHistoryItem.detectedColumns || [],
              hasOrderIdColumn: existingHistoryItem.hasOrderIdColumn ?? true,
            }
          )
          setFileData({ fileName: existingHistoryItem.fileName })
          setHppInputs(existingHistoryItem.hppMap || {})
          setTargetProfit(existingHistoryItem.targetProfit || 0.15)
          setPackingCost(existingHistoryItem.packingCost || 2000)
          setUnlocked(isPaid)
          setPaid(isPaid)
          setIsAlreadyPaid(isPaid)

          // Perpanjang sesi 24 jam & simpan ID aktif agar tahan refresh (F5)
          if (IS_CLIENT) {
            ;(async () => {
              try {
                const saved = await idbLoad(SESSION_PROGRESS_KEY)
                if (saved) {
                  const parsed = saved
                  if (parsed.expiresAt && Date.now() < parsed.expiresAt) {
                    setExpiresAt(parsed.expiresAt)
                  } else {
                    setExpiresAt(Date.now() + SESSION_TTL_MS)
                  }
                } else {
                  setExpiresAt(Date.now() + SESSION_TTL_MS)
                }
                await idbSave(ACTIVE_ID_KEY, existingHistoryItem.id)
              } catch {
                setExpiresAt(Date.now() + SESSION_TTL_MS)
                await idbSave(ACTIVE_ID_KEY, existingHistoryItem.id)
              }
            })()
          }

          setActiveHistoryId(existingHistoryItem.id)
          showToast('File sudah ada di Riwayat 24 Jam — memuat data tersimpan.')

          const elapsed = Date.now() - uploadStartTime
          const remaining = Math.max(0, MIN_UPLOAD_DISPLAY_MS - elapsed)
          await new Promise((resolve) => setTimeout(resolve, remaining))
          if (progressTimerRef.current) {
            clearInterval(progressTimerRef.current)
            progressTimerRef.current = null
          }
          setUploadProgress({ step: 3, status: 'Selesai. Memuat hasil audit...', progress: 100 })
          await new Promise((resolve) => setTimeout(resolve, 250))
          setView('results')
          return
        }

        // Jika tidak ada di riwayat (atau sudah pernah dihapus): buat entri baru dengan
        // status awal TERKUNCI (isUnlocked: false / isPaid: false) agar pengguna
        // wajib membayar QRIS atau memasukkan voucher lagi untuk membuka fitur lengkap.
        setIsAlreadyPaid(false)
        setUnlocked(false)
        setPaid(false)

        const historyEntry = {
          id: now.toString(),
          fileName: name,
          marketplace,
          uploadedAt: new Date().toISOString(),
          createdAt: now,
          expiresAt: now + SESSION_TTL_MS,
          analysisResult: normalizeAnalysisResult(result),
          hppMap: nextHpp,
          packingMap: nextPackingCost,
          packingCost: nextPackingCost,
          adsCost: nextAdCost,
          adCost: nextAdCost,
          targetProfit,
          isUnlocked: unlocked,
          unlocked,
          isPaid: false,
          paid: false,
          summary: result.summary,
          products: result.products,
          lossProducts: result.lossProducts || [],
          fakeStarProducts: result.fakeStarProducts || [],
          claims: result.claims || [],
          returnedOrders: result.returnedOrders || [],
          detectedColumns: result.detectedColumns || [],
          hasOrderIdColumn: result.hasOrderIdColumn ?? true,
          headers: fileData?.headers || [],
          mapping: fileData?.mapping || {},
          updatedAt: new Date().toISOString(),
        }

        const newHistory = [historyEntry, ...auditHistory].slice(0, MAX_HISTORY)
        setAuditHistory(newHistory)
        setActiveHistoryId(historyEntry.id)

        // Tunggu minimal MIN_UPLOAD_DISPLAY_MS agar popup loading tidak terlalu cepat hilang
        const elapsed = Date.now() - uploadStartTime
        const remaining = Math.max(0, MIN_UPLOAD_DISPLAY_MS - elapsed)
        await new Promise((resolve) => setTimeout(resolve, remaining))

        if (progressTimerRef.current) {
          clearInterval(progressTimerRef.current)
          progressTimerRef.current = null
        }
        setUploadProgress({ step: 3, status: 'Selesai. Memuat hasil audit...', progress: 100 })
        await new Promise((resolve) => setTimeout(resolve, 250))

        setView('results')
        // setShowUploadLoading(false) dipindahkan ke useEffect di bawah agar
        // popup tidak hilang sebelum sempat terlihat saat transisi view
      } catch (err) {
        console.error('Gagal memproses file:', err)
        if (progressTimerRef.current) {
          clearInterval(progressTimerRef.current)
          progressTimerRef.current = null
        }
        setShowUploadLoading(false)
        setUploadProgress(null)
        throw err
      }
    },
    [marketplace, targetProfit, packingCost, hppInputs, unlocked, paid, auditHistory, fileData]
  )

  const handleLoadHistory = useCallback((id) => {
    const item = auditHistory.find((h) => h.id === id)
    if (!item) return

    const analysis = item.analysisResult || {
      summary: item.summary,
      products: item.products,
      lossProducts: item.lossProducts || [],
      fakeStarProducts: item.fakeStarProducts || [],
      claims: item.claims || [],
      returnedOrders: item.returnedOrders || [],
      detectedColumns: item.detectedColumns || [],
      hasOrderIdColumn: item.hasOrderIdColumn ?? true,
    }

    setAnalysisResult(analysis)
    setFileData({
      fileName: item.fileName || '',
      headers: item.headers || [],
      mapping: item.mapping || {},
      createdAt: item.createdAt || null,
    })
    setDetectedFormat(item.marketplace || 'auto')
    setMarketplace(item.marketplace || 'auto')
    setHppInputs(item.hppMap || {})
    setTargetProfit(item.targetProfit ?? 0.15)
    setPackingCost(item.packingCost != null ? item.packingCost : item.packingMap ?? 2000)
    setPackingCostPerProduct(item.packingCostPerProduct || {})
    setAdCost(item.adCost != null ? item.adCost : item.adsCost ?? 0)
    const isUnlocked = item.isUnlocked === true || item.isPaid === true || item.unlocked === true
    setUnlocked(isUnlocked)
    setPaid(isUnlocked)
    setIsAlreadyPaid(isUnlocked)

    // Perpanjang sesi 24 jam saat membuka riwayat lama
    if (IS_CLIENT) {
      ;(async () => {
        try {
          const saved = await idbLoad(SESSION_PROGRESS_KEY)
          if (saved) {
            const parsed = saved
            if (parsed.expiresAt && Date.now() < parsed.expiresAt) {
              setExpiresAt(parsed.expiresAt)
            } else {
              setExpiresAt(Date.now() + SESSION_TTL_MS)
            }
          } else {
            setExpiresAt(Date.now() + SESSION_TTL_MS)
          }
          await idbSave(ACTIVE_ID_KEY, id)
        } catch {
          setExpiresAt(Date.now() + SESSION_TTL_MS)
          await idbSave(ACTIVE_ID_KEY, id)
        }
      })()
    }
    setActiveHistoryId(id)
    setView('results')
  }, [auditHistory])

  // Restore analisis aktif saat halaman dimuat atau di-refresh (F5).
  // Jika ada audittoko_active_id yang masih valid (belum kedaluwarsa 24 jam) di dalam
  // daftar riwayat IndexedDB dan item tersebut memiliki analysisResult, pulihkan
  // seluruh state layar agar tampilan setelah refresh identik 100% dengan kondisi
  // sebelum di-refresh (tidak pernah mereset ke Rp 0).
  // (Ditempatkan di sini agar handleLoadHistory sudah terdefinisi saat dependency array dievaluasi.)
  useEffect(() => {
    let mounted = true
    if (!isHistoryLoaded || restoredActiveIdRef.current) return
    if (!IS_CLIENT) return
    ;(async () => {
      if (!mounted) return
      try {
        const activeId = await idbLoad(ACTIVE_ID_KEY)
        if (!activeId) return
        const validHistory = await getValidHistory()
        const item = validHistory.find((h) => h.id === activeId)
        // Wajib memiliki analysisResult yang valid agar tidak menampilkan Rp 0 setelah refresh
        if (item && item.analysisResult && mounted) {
          restoredActiveIdRef.current = activeId
          isRestoringRef.current = true
          setView('results')
          setFileData({
            fileName: item.fileName || '',
            headers: item.headers || [],
            mapping: item.mapping || {},
            createdAt: item.createdAt || null,
          })
          setDetectedFormat(item.marketplace || 'auto')
          setMarketplace(item.marketplace || 'auto')
          // Pulihkan seluruh hasil analisis dari IndexedDB (tidak pernah Rp 0)
          setAnalysisResult(item.analysisResult)
          setHppInputs(item.hppMap || {})
          setPackingCost(item.packingCost != null ? item.packingCost : item.packingMap ?? 2000)
          setPackingCostPerProduct(item.packingCostPerProduct || {})
          setAdCost(item.adCost != null ? item.adCost : item.adsCost ?? 0)
          setTargetProfit(item.targetProfit ?? 0.15)
          const isUnlocked = item.isUnlocked === true || item.isPaid === true || item.unlocked === true
          setUnlocked(isUnlocked)
          setPaid(isUnlocked)
          setIsAlreadyPaid(isUnlocked)
          setExpiresAt(item.expiresAt || Date.now() + SESSION_TTL_MS)
          setActiveHistoryId(activeId)
          // Simpan kembali ID aktif agar tahan refresh (F5)
          try { await idbSave(ACTIVE_ID_KEY, activeId) } catch {}
        } else if (mounted) {
          await idbRemove(ACTIVE_ID_KEY)
        }
      } catch {}
    })()
    return () => { mounted = false }
  }, [isHistoryLoaded, view])

  // Fallback: jika view='results' namun analysisResult masih null (mis. pemulihan
  // gagal), coba muat item riwayat terbaru yang memiliki analysisResult agar
  // halaman audit tidak menampilkan kosong setelah refresh.
  useEffect(() => {
    let mounted = true
    if (view !== 'results' || analysisResult !== null || !isHistoryLoaded || !IS_CLIENT) return
    ;(async () => {
      if (!mounted) return
      try {
        const validHistory = await getValidHistory()
        if (!mounted) return
        const itemWithResult = validHistory.find((h) => h.analysisResult)
        if (itemWithResult && mounted) {
          restoredActiveIdRef.current = itemWithResult.id
          isRestoringRef.current = true
          setView('results')
          setFileData({
            fileName: itemWithResult.fileName || '',
            headers: itemWithResult.headers || [],
            mapping: itemWithResult.mapping || {},
            createdAt: itemWithResult.createdAt || null,
          })
          setDetectedFormat(itemWithResult.marketplace || 'auto')
          setMarketplace(itemWithResult.marketplace || 'auto')
          setAnalysisResult(itemWithResult.analysisResult)
          setHppInputs(itemWithResult.hppMap || {})
          setPackingCost(itemWithResult.packingCost != null ? itemWithResult.packingCost : itemWithResult.packingMap ?? 2000)
          setAdCost(itemWithResult.adCost != null ? itemWithResult.adCost : itemWithResult.adsCost ?? 0)
          setTargetProfit(itemWithResult.targetProfit ?? 0.15)
          const isUnlocked = itemWithResult.isUnlocked === true || itemWithResult.isPaid === true || itemWithResult.unlocked === true
          setUnlocked(isUnlocked)
          setPaid(isUnlocked)
          setIsAlreadyPaid(isUnlocked)
          setExpiresAt(itemWithResult.expiresAt || Date.now() + SESSION_TTL_MS)
          setActiveHistoryId(itemWithResult.id)
          try { await idbSave(ACTIVE_ID_KEY, itemWithResult.id) } catch {}
        }
      } catch {}
    })()
    return () => { mounted = false }
  }, [view, analysisResult, isHistoryLoaded])

  // Simpan riwayat audit aktif (lengkap dengan analysisResult dan semua konfigurasi)
  // ke IndexedDB setiap kali konten berubah, agar refresh (F5) tidak menghilangkan data.
  // Terjadi saat analysisResult terbentuk/diperbarui (upload, mengetik HPP, biaya packing,
  // biaya iklan, target profit, maupun saat status isUnlocked berubah menjadi true).
  //
  // PENTING: Hanya memperbarui (update) item riwayat yang sudah ada berdasarkan
  // activeHistoryId. TIDAK PERNAH membuat item riwayat baru di sini. Item baru hanya
  // boleh dibuat 1 kali pada handleFileProcessed saat fileName belum ada di riwayat.
  useEffect(() => {
    if (!isHistoryLoaded || !analysisResult || !fileData || !activeHistoryId) return
    const existingItem = auditHistoryRef.current.find((h) => h.id === activeHistoryId)
    if (!existingItem) return

    const ar = analysisResult
    const item = {
      id: activeHistoryId,
      fileName: fileData.fileName || existingItem.fileName || '',
      headers: fileData.headers || [],
      mapping: fileData.mapping || {},
      marketplace,
      uploadedAt: existingItem.uploadedAt || new Date().toISOString(),
      createdAt: existingItem.createdAt || Date.now(),
      expiresAt: expiresAt || existingItem.expiresAt || Date.now() + SESSION_TTL_MS,
      analysisResult: ar,
      hppMap: hppInputs,
      packingMap: packingCost,
      packingCost,
      packingCostPerProduct,
      adsCost: adCost,
      adCost,
      targetProfit,
      isUnlocked: unlocked,
      unlocked,
      isPaid: unlocked === true,
      paid: unlocked === true,
      summary: ar.summary || {},
      products: ar.products || [],
      lossProducts: ar.lossProducts || [],
      fakeStarProducts: ar.fakeStarProducts || [],
      claims: ar.claims || [],
      returnedOrders: ar.returnedOrders || [],
      detectedColumns: ar.detectedColumns || [],
      hasOrderIdColumn: ar.hasOrderIdColumn ?? true,
      updatedAt: existingItem.updatedAt || new Date().toISOString(),
    }

    // Bandingkan ringkasan kunci untuk mencegah infinite loop (updatedAt diabaikan)
    const same =
      existingItem.hppMap === item.hppMap &&
      existingItem.packingCost === item.packingCost &&
      existingItem.adCost === item.adCost &&
      existingItem.targetProfit === item.targetProfit &&
      existingItem.isUnlocked === item.isUnlocked &&
      existingItem.marketplace === item.marketplace &&
      JSON.stringify(existingItem.analysisResult) === JSON.stringify(item.analysisResult)
    if (same) return

    setAuditHistory((prev) => prev.map((h) => (h.id === activeHistoryId ? item : h)))
    // Simpan ID aktif agar layar hasil analisis tahan refresh (F5)
    if (IS_CLIENT) {
      ;(async () => {
        try { await idbSave(ACTIVE_ID_KEY, activeHistoryId) } catch {}
      })()
    }
    // HISTORY_KEY ditulis oleh useEffect pendengaran auditHistory di bawah
  }, [
    analysisResult,
    hppInputs,
    packingCost,
    adCost,
    targetProfit,
    unlocked,
    marketplace,
    activeHistoryId,
    fileData,
    expiresAt,
    isHistoryLoaded,
  ])

  const handleDeleteHistory = useCallback(async (id) => {
    setAuditHistory((prev) => prev.filter((h) => h.id !== id))

    // Hapus item spesifik dari IndexedDB secara langsung
    if (IS_CLIENT) {
      try {
        await idbRemove(id)
        // Juga perbarui HISTORY_KEY agar getValidHistory tidak menemukan item yang sudah dihapus
        const saved = await idbLoad(HISTORY_KEY)
        if (Array.isArray(saved)) {
          const updated = saved.filter((h) => h.id !== id)
          await idbSave(HISTORY_KEY, updated)
        }
      } catch {}
    }

    if (activeHistoryId === id) {
      setActiveHistoryId(null)
      setView('home')
      // ID aktif tidak lagi valid karena riwayatnya dihapus
      if (IS_CLIENT) {
        ;(async () => {
          try { await idbRemove(ACTIVE_ID_KEY) } catch {}
        })()
      }
    }
  }, [activeHistoryId])

  const handleClearAllHistory = useCallback(async () => {
    if (!IS_CLIENT) return
    try {
      await idbClearAll()
    } catch {}
    setAuditHistory([])
    setActiveHistoryId(null)
    setView('home')
    setAnalysisResult(null)
    setFileData(null)
    setIsAlreadyPaid(false)
    setUnlocked(false)
    setPaid(false)
    setHppInputs({})
    setPackingCost(2000)
    setAdCost(0)
    setTargetProfit(0.15)
    setExpiresAt(null)
    setDetectedFormat(null)
    try { await idbRemove(ACTIVE_ID_KEY) } catch {}
    showToast('Semua data telah dihapus.')
  }, [showToast])

  const handleDeleteSelectedHistory = useCallback(async (ids) => {
    setAuditHistory((prev) => prev.filter((h) => !ids.includes(h.id)))

    // Hapus setiap item terpilih dari IndexedDB secara langsung
    if (IS_CLIENT) {
      try {
        for (const id of ids) {
          await idbRemove(id)
        }
        // Juga perbarui HISTORY_KEY agar getValidHistory tidak menemukan item yang sudah dihapus
        const saved = await idbLoad(HISTORY_KEY)
        if (Array.isArray(saved)) {
          const updated = saved.filter((h) => !ids.includes(h.id))
          await idbSave(HISTORY_KEY, updated)
        }
      } catch {}
    }

    if (activeHistoryId && ids.includes(activeHistoryId)) {
      setActiveHistoryId(null)
      setView('home')
      setAnalysisResult(null)
      setFileData(null)
      setIsAlreadyPaid(false)
      setUnlocked(false)
      setPaid(false)
      // ID aktif tidak lagi valid karena riwayatnya dihapus
      if (IS_CLIENT) {
        ;(async () => {
          try { await idbRemove(ACTIVE_ID_KEY) } catch {}
        })()
      }
    }
  }, [activeHistoryId])

  const handleUpdateHistory = useCallback((id, updates) => {
    setAuditHistory((prev) =>
      prev.map((h) => {
        if (h.id !== id) return h
        // Selalu preservasi createdAt dan expiresAt asli
        const { createdAt, expiresAt, ...restUpdates } = updates
        return { ...h, ...restUpdates, createdAt: h.createdAt, expiresAt: h.expiresAt }
      })
    )
  }, [])

  const handleBackToHome = useCallback(() => {
    setView('home')
    setActiveHistoryId(null)
    setIsAlreadyPaid(false)
    // Hapus ID aktif hanya saat pengguna secara eksplisit kembali ke beranda
    if (IS_CLIENT) {
      ;(async () => {
        try { await idbRemove(ACTIVE_ID_KEY) } catch {}
      })()
    }
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  const handleBerandaClick = useCallback(() => {
    setView('home')
    setActiveHistoryId(null)
    setAnalysisResult(null)
    setFileData(null)
    setIsAlreadyPaid(false)
    setUnlocked(false)
    setPaid(false)
    // Hapus ID aktif hanya saat pengguna secara eksplisit kembali ke beranda
    if (IS_CLIENT) {
      ;(async () => {
        try { await idbRemove(ACTIVE_ID_KEY) } catch {}
      })()
    }
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  const handleOpenHistoryModal = useCallback(() => {
    setShowHistoryModal(true)
  }, [])

  const handleMulaiAnalisisClick = useCallback(() => {
    setView('home')
    setActiveHistoryId(null)
    setIsAlreadyPaid(false)
    if (IS_CLIENT) {
      ;(async () => {
        try { await idbRemove(ACTIVE_ID_KEY) } catch {}
      })()
    }
    window.scrollTo({ top: 0, behavior: 'smooth' })
    setTimeout(() => {
      const el = document.getElementById('mulai-analisis')
      if (el) el.scrollIntoView({ behavior: 'smooth' })
    }, 100)
  }, [])

  const handleHppFileUpload = useCallback(
    async (hppMap) => {
      // hppMap dari parseHppFile berupa { namaProduk: harga }
      // Normalisasi kunci agar cocok dengan productKey di calculateAnalysis:
      // productKey = productName.toLowerCase().replace(/\s+/g, ' ')
      const normalized = {}
      for (const [name, price] of Object.entries(hppMap || {})) {
        const key = String(name).toLowerCase().replace(/\s+/g, ' ').trim()
        if (key) normalized[key] = Number(price) || 0
      }
      setHppInputs(normalized)
      setUnlocked(true)

      // Re-run analisis dengan HPP baru jika sudah ada data penjualan
      // Gunakan dispatchParseReport (bukan calculateAnalysis) agar parser
      // spesifik marketplace (termasuk nativeParseTikTok untuk logistik adjustment)
      // tetap digunakan saat perhitungan ulang.
      if (fileData?.records && fileData?.headers) {
        const mapping = fileData.mapping || smartMapHeaders(fileData.headers, marketplace)
        const result = dispatchParseReport(
          fileData.records,
          mapping,
          fileData.headers,
          normalized,
          targetProfit,
          packingCost,
          packingCostPerProduct,
          adCost,
          fileData.adjustmentRows || []
        )
        setAnalysisResult(normalizeAnalysisResult(result))
      }

      if (activeHistoryId) {
        handleUpdateHistory(activeHistoryId, {
          isPaid: true,
          paid: true,
          hppMap: normalized,
        })
      }
    },
    [activeHistoryId, handleUpdateHistory, fileData, marketplace, targetProfit, packingCost]
  )

  const handleHppChange = useCallback(
    (productKey, newHpp) => {
      // Jika productKey === 'RESET_ALL', kosongkan seluruh input HPP
      if (productKey === 'RESET_ALL') {
        const next = {}
        setHppInputs(next)
        if (activeHistoryId) {
          handleUpdateHistory(activeHistoryId, { hppMap: next, isPaid: true })
        }
        // Reset hpp pada semua produk TANPA me-parse ulang data mentah,
        // agar nama/SKU/variasi hasil Auto-Merge tetap utuh.
        if (analysisResult?.products) {
          setAnalysisResult((prev) => ({
            ...prev,
            products: prev.products.map((p) => ({ ...p, hpp: '' })),
          }))
        }
        return
      }

      const next = { ...hppInputs, [productKey]: newHpp }
      setHppInputs(next)
      if (activeHistoryId) {
        handleUpdateHistory(activeHistoryId, { hppMap: next, isPaid: true })
      }

      // Perbarui nilai HPP produk secara langsung TANPA me-parse ulang
      // data mentah SETTLEMENT, agar properti name/sku/variation qty
      // hasil Auto-Merge tidak tertimpa oleh fallback "Pesanan #...".
      // Juga perbarui summary.totalHpp agar kotak hijau "Ringkasan Laba Bersih"
      // menampilkan nilai HPP yang benar (bukan 0 dari parser lama).
      if (analysisResult?.products) {
        setAnalysisResult((prev) => {
          const updatedProducts = prev.products.map((p) =>
            p.id === productKey ? { ...p, hpp: newHpp } : p
          )
          const totalHpp = updatedProducts.reduce(
            (acc, p) => acc + Number(p.hpp || 0) * Math.max(Number(p.unitsSold || 0), 1),
            0
          )
          return {
            ...prev,
            products: updatedProducts,
            summary: {
              ...prev.summary,
              totalHpp,
            },
          }
        })
      }
    },
    [activeHistoryId, handleUpdateHistory, hppInputs, analysisResult]
  )

  // Reset semua input manual (HPP, Packing, Iklan) ke default dan simpan ke IndexedDB
  const handleResetAllInputs = useCallback(async () => {
    const nextHpp = {}
    const nextPackingCost = 0
    const nextPackingCostPerProduct = {}
    const nextAdCost = 0

    setHppInputs(nextHpp)
    setPackingCost(nextPackingCost)
    setPackingCostPerProduct(nextPackingCostPerProduct)
    setAdCost(nextAdCost)

    // Hapus localStorage anti-reset saat user menekan Reset Semua ke 0
    if (IS_CLIENT) {
      try {
        localStorage.removeItem(INPUT_STATE_KEY(fileData?.fileName))
        localStorage.removeItem(INPUT_STATE_LATEST_KEY)
      } catch {}
    }

    // Simpan ke IndexedDB
    const now = Date.now()
    if (IS_CLIENT) {
      ;(async () => {
        try {
          const existing = await idbLoad(SESSION_PROGRESS_KEY)
          let parsed = { createdAt: null, expiresAt: null }
          if (existing) parsed = existing
          await idbSave(SESSION_PROGRESS_KEY, {
            createdAt: parsed.createdAt || now,
            expiresAt: parsed.expiresAt || now + SESSION_TTL_MS,
            hppInputs: nextHpp,
            packingCost: nextPackingCost,
            packingCostPerProduct: nextPackingCostPerProduct,
            adCost: nextAdCost,
            targetProfit,
            unlocked,
            paid,
            isAlreadyPaid,
            updatedAt: new Date().toISOString(),
          })
        } catch {}
      })()
    }

    // Update history aktif jika ada
    if (activeHistoryId) {
      handleUpdateHistory(activeHistoryId, {
        hppMap: nextHpp,
        packingMap: nextPackingCost,
        packingCost: nextPackingCost,
        adsCost: nextAdCost,
        adCost: nextAdCost,
        packingCostPerProduct: nextPackingCostPerProduct,
      })
    }

    // Reset hpp pada semua produk TANPA me-parse ulang data mentah,
    // agar nama/SKU/variasi qty hasil Auto-Merge tetap utuh.
    // Juga reset summary.totalHpp dan totalPacking agar kotak hijau
    // "Ringkasan Laba Bersih" tidak menampilkan nilai lama.
    if (analysisResult?.products) {
      setAnalysisResult((prev) => ({
        ...prev,
        products: prev.products.map((p) => ({ ...p, hpp: '' })),
        summary: {
          ...prev.summary,
          totalHpp: 0,
          totalPacking: 0,
        },
      }))
    }
  }, [
    activeHistoryId, handleUpdateHistory, analysisResult,
    unlocked, paid, isAlreadyPaid, IS_CLIENT,
  ])

  // Re-run analisis saat HPP, target profit, atau packing cost berubah
  // Catatan: perubahan nilai HPP/Packing/Iklan ditangani langsung oleh
  // handleHppChange / handleResetAllInputs tanpa me-parse ulang data mentah,
  // sehingga properti name/sku/variation qty hasil Auto-Merge tidak pernah
  // tertimpa oleh fallback "Pesanan #...". useEffect ini hanya memastikan
  // analisis awal (setelah upload) tidak ditimpa oleh re-parsing tanpa ORDER.
  useEffect(() => {
    // Skip re-run jika baru saja selesai proses upload (handleFileProcessed
    // sudah menetapkan analysisResult dengan hasil auto-merge yang benar).
    // Jangan ditimpa oleh re-parsing tanpa data ORDER.
    if (justProcessedRef.current) {
      justProcessedRef.current = false
      return
    }
    // Tidak melakukan re-parsing dari data mentah saat input HPP/Packing/Iklan
    // berubah; nilai numerik diperbarui langsung oleh handleHppChange/
    // handleResetAllInputs tanpa mengubah properti produk hasil Auto-Merge.
  }, [hppInputs, targetProfit, packingCost, packingCostPerProduct, marketplace, fileData])

  // Sembunyikan popup loading setelah view berubah ke 'results'
  // Agar popup tetap terlihat minimal 2.5 detik selama transisi
  useEffect(() => {
    if (view === 'results' && showUploadLoading) {
      const timer = setTimeout(() => {
        setShowUploadLoading(false)
      }, 300)
      return () => clearTimeout(timer)
    }
  }, [view, showUploadLoading])

  // Ringkasan angka laporan aktif yang dikirim ke Asisten AI (hanya ketika view hasil audit aktif)
  const reportContext = useMemo(() => {
    if (!analysisResult?.summary || !fileData) return null
    const s = analysisResult.summary
    const rawBreakdown = Array.isArray(s.deductionBreakdown) ? s.deductionBreakdown : []
    const breakdown = rawBreakdown.map((d) => ({
      label: d.label || '-',
      amount: Math.round(Number(d.amount || 0)),
    }))

    const shippingDiffEntry = breakdown.find((d) =>
      /selisih ongkir|shipping difference|shipping diff/i.test(String(d.label || ''))
    )
    const totalShippingDiscrepancy = shippingDiffEntry ? shippingDiffEntry.amount : 0

    const totalSettlement = Number(s.settlementAmount || 0)
    // Hitung total HPP & Packing langsung dari array produk aktif (yang diedit user di HppInputTable),
    // bukan dari summary lama hasil parser, agar nilai 0 di kotak hijau dihindari.
    const totalHpp = (analysisResult?.products || []).reduce(
      (acc, p) => acc + Number(p.hpp || 0) * Math.max(Number(p.unitsSold || 0), 1),
      0
    )
    const totalPacking = (analysisResult?.products || []).reduce(
      (acc, p) => acc + Number(packingCostPerProduct[p.id] || 0) * Math.max(Number(p.unitsSold || 0), 1),
      0
    )
    const adsCost = Number(s.totalAdCost || 0)
    const totalReturnLoss = Number(s.totalRefundCosts || s.biayaHangusRetur || 0)
    // Laba bersih konsisten dengan tampilan layar: Dana Cair − HPP − Packing − Iklan
    // (Retur sudah otomatis terpotong di dalam Total Dana Bersih Cair, jangan kurangi lagi)
    const netProfit = totalSettlement - totalHpp - totalPacking - adsCost
    const netMarginPercent = totalSettlement > 0 ? (netProfit / totalSettlement) * 100 : 0

    const topProducts = (analysisResult.products || [])
      .slice(0, 10)
      .map((p) => ({
        name: p.name || '-',
        qty: Math.max(Number(p.unitsSold || 0), 0),
        oldPrice: Math.round(Number(p.oldPrice || 0)),
        deductionPerUnit: Math.round(Number(p.marketplaceDeduction || 0)),
        hpp: Math.round(Number(p.hpp || 0)),
        packing: Math.round(Number(p.packingPerUnit || 0)),
        newPrice: Math.round(Number(p.newPrice || 0)),
        newProfitPerUnit: Math.round(Number(p.estProfit || 0)),
      }))

    return {
      fileName: fileData.fileName || '-',
      marketplace: marketplace || 'auto',
      totalOrders: Math.max(Number(s.totalOrders || 0), 0),
      totalUnitsSold: Math.max(Number(s.totalUnits || 0), 0),
      totalGrossSales: Math.round(Number(s.totalGross || 0)),
      totalDeductions: Math.round(Number(s.totalGrossDeduction || 0)),
      totalSettlement: Math.round(totalSettlement),
      deductionBreakdown: breakdown,
      totalShippingDiscrepancy,
      totalReturnLoss: Math.round(totalReturnLoss),
      returnedOrdersCount: Array.isArray(s.returnedOrders) ? s.returnedOrders.length : 0,
      totalHpp: Math.round(totalHpp),
      totalPacking: Math.round(totalPacking),
      adsCost: Math.round(adsCost),
      netProfit: Math.round(netProfit),
      netMarginPercent: Math.round(netMarginPercent * 10) / 10,
      targetProfit: Math.round((Number(targetProfit || 0.15) || 0.15) * 100),
      topProducts,
    }
  }, [analysisResult, fileData, marketplace, targetProfit, packingCostPerProduct])

  return (
    <>
      {/* Mode Maintenance — kunci area upload jika aktif */}
      {adminConfig.maintenanceMode && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-slate-900 text-white">
          <div className="text-center">
            <div className="w-16 h-16 bg-slate-800 rounded-full flex items-center justify-center mx-auto mb-6">
              <svg className="w-8 h-8 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.739-3.018l-.408-1.017c-.465-1.17-1.584-1.794-2.597-1.425l-1.145.416a3.13 3.13 0 01-3.424-.237l-.745-1.195a.75.75 0 01.282-1.002l.745-.745c.121-.121.182-.291.218-.477l.004-.225c.002-.095.015-.19.015-.288V10.5c0-1.121-.897-2.018-2-2.182a2 2 0 00-.281-.058c-.21-.04-.432-.065-.65-.065L6.05 4.75c-.218 0-.44.025-.65.065a2 2 0 00-.281.058c-1.103.164-1.997 1.062-1.997 2.182v7.35c0 .098.013.193.015.288l.004.225c.036.186.097.356.218.477l.745.745c.097.097.146.266.282.347l.745 1.195c.227.364.487.722.795 1.042l1.145-.416c1.013-.369 2.132-.255 2.597 1.425l.408 1.017c-.763 1.351-.198 3.018 1.739 3.018z" /></svg>
            </div>
            <h2 className="text-2xl font-bold mb-2">Situs Dalam Pemeliharaan</h2>
            <p className="text-slate-300 mb-6">
              Website AuditToko AI sedang dalam mode pemeliharaan. Silakan coba lagi nanti.
            </p>
            <p className="text-sm text-slate-400">
              Admin: {adminConfig.brandName || 'AuditToko AI'}
            </p>
          </div>
        </div>
      )}

      {/* Toast notifikasi (anti-duplikat riwayat 24 Jam) */}
      {toastMessage && (
        <div className="fixed top-4 right-4 z-[10000] px-4 py-3 rounded-xl border bg-emerald-50 text-emerald-700 text-sm font-medium shadow-lg border-emerald-100">
          {toastMessage}
        </div>
      )}

      <Header
        view={view}
        historyCount={auditHistory.length}
        onOpenHistoryModal={handleOpenHistoryModal}
        onCaraKerjaClick={() => setCaraKerjaOpen(true)}
        onHargaClick={() => setHargaOpen(true)}
        onBackToHome={handleBackToHome}
        onLogoClick={handleBerandaClick}
        adminConfig={adminConfig}
        marketplace={marketplace}
      />

      {/* Popup Loading Upload (dikelola di page.js agar tahan selama transisi view) */}
      {showUploadLoading && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" />
          <div className="bg-white rounded-2xl p-8 md:p-12 shadow-2xl border border-emerald-100 w-full max-w-md mx-4 transform transition-all duration-300 scale-100">
            <div className="flex flex-col items-center justify-center text-center space-y-5">
              <div className="w-14 h-14 bg-emerald-50 rounded-full flex items-center justify-center mx-auto shadow-sm shadow-emerald-200/50">
                <Loader className="w-8 h-8 text-emerald-600 animate-spin" />
              </div>
              <div className="space-y-2">
                <p className="text-lg font-semibold text-slate-900">
                  {uploadProgress?.status || 'Sedang Memproses File Excel…'}
                </p>
                <p className="text-sm text-slate-500">
                  AuditToko AI sedang memindai dan menganalisis data Anda
                </p>
              </div>
              <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden border border-slate-200/50">
                <div
                  className="bg-emerald-600 h-full rounded-full transition-all duration-500 ease-out"
                  style={{ width: `${uploadProgress?.progress || 0}%` }}
                />
              </div>
              <div className="flex items-center justify-between w-full px-2">
                <span className="text-xs text-slate-400 font-mono">
                  Tahap {uploadProgress?.step || 1} / 3
                </span>
                <span className="text-xs text-slate-400 font-mono">
                  {uploadProgress?.progress || 0}%
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {!isHydrated ? (
        <div className="min-h-screen flex items-center justify-center py-20">
          <div className="text-center">
            <Loader className="w-8 h-8 text-emerald-600 animate-spin mb-2" />
            <p className="text-slate-600">Memuat halaman…</p>
          </div>
        </div>
      ) : view === 'home' ? (
        <>
          <main className="pt-8 pb-12">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
              <div className="text-center mb-10">
                <div className="flex justify-center mb-4">
                  <BrandLogo className="" height={40} width={40} />
                </div>
                <p className="text-lg text-slate-600 max-w-2xl mx-auto leading-relaxed text-shine">
                  Audit profit, deteksi produk rugi, dan rekomendasi harga jual baru otomatis
                  dari laporan penjualan Shopee, TikTok Shop,
                  Tokopedia, Lazada, &amp; Bukalapak.
                </p>
              </div>

              <UploadSection
                marketplace={marketplace}
                onFileProcessed={handleFileProcessed}
                onHppFileUpload={handleHppFileUpload}
                detectedFormat={detectedFormat}
              />
            </div>
          </main>

          <Footer
            brandName={adminConfig?.brandName || 'AuditToko AI'}
            onPrivacyClick={() => setPrivacyModalOpen(true)}
            onDownloadGuideClick={() => setDownloadGuideModalOpen(true)}
            onBerandaClick={handleBerandaClick}
            onLogoClick={handleBerandaClick}
            onCaraKerjaClick={() => setCaraKerjaOpen(true)}
            onHargaClick={() => setHargaOpen(true)}
            onMulaiAnalisisClick={handleMulaiAnalisisClick}
          />
          <AiChatWidget />
        </>
      ) : (
        <>
          <main className={`${adminConfig?.bannerEnabled === true ? 'pt-1' : 'pt-2'} pb-12`}>
            <ResultsSection
              summary={analysisResult?.summary}
              products={analysisResult?.products || []}
              lossProducts={analysisResult?.lossProducts || []}
              fakeStarProducts={analysisResult?.fakeStarProducts || []}
              claims={analysisResult?.claims || []}
              returnedOrders={analysisResult?.returnedOrders || []}
              detectedColumns={analysisResult?.detectedColumns || []}
              hasOrderIdColumn={analysisResult?.hasOrderIdColumn ?? true}
              unlocked={unlocked}
              setUnlocked={setUnlocked}
              setPaid={setPaid}
              hppInputs={hppInputs}
              setHppInputs={setHppInputs}
              onHppChange={handleHppChange}
              onHppFileUpload={handleHppFileUpload}
              targetProfit={targetProfit}
              setTargetProfit={setTargetProfit}
              packingCost={packingCost}
              setPackingCost={setPackingCost}
              packingCostPerProduct={packingCostPerProduct}
              setPackingCostPerProduct={setPackingCostPerProduct}
              onBackToHome={handleBackToHome}
              isAlreadyPaid={isAlreadyPaid}
              isPaid={paid}
              onUpdateHistory={handleUpdateHistory}
              historyId={activeHistoryId}
              adCost={adCost}
              onAdCostChange={setAdCost}
              onResetAll={handleResetAllInputs}
              adminConfig={adminConfig}
              fileName={fileData?.fileName || ''}
              marketplace={marketplace || 'auto'}
              orderNameLookupProp={orderNameLookup}
              onRecordEvent={async (type, payload) => {
                try {
                  await fetch('/api/admin', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'recordEvent', type, payload }),
                  })
                } catch {}
              }}
            />
          </main>
          <AiChatWidget reportContext={reportContext} />
        </>)
      }

      {/* Modal: Cara Kerja */}
      {caraKerjaOpen && (
        <div className="modal-overlay" onClick={() => setCaraKerjaOpen(false)}>
          <div
            className="modal-content glass-card rounded-3xl p-8 max-w-lg mx-auto mt-20 shadow-2xl border border-slate-200/50"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setCaraKerjaOpen(false)}
              className="absolute top-6 right-6 text-slate-400 hover:text-slate-900 transition-colors"
            >
              <svg className="w-6 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
            <h3 className="text-xl font-bold text-slate-900 mb-4">Cara Kerja AuditToko AI</h3>
            <p className="text-slate-600 text-sm leading-relaxed mb-6">
              Ikuti 3 langkah mudah untuk menganalisis profit toko marketplace Anda.
            </p>
            <ol className="space-y-4 text-sm text-slate-600 mb-6">
              <li className="flex gap-3">
                <span className="text-slate-400 font-bold">1.</span>
                <span>Unggah laporan penjualan (.xlsx/.csv) dari Seller Center marketplace Anda.</span>
              </li>
              <li className="flex gap-3">
                <span className="text-slate-400 font-bold">2.</span>
                <span>Kami analisis otomatis: deteksi produk rugi, hitung kebocoran profit, dan sediakan rekomendasi harga jual baru yang optimal.</span>
              </li>
              <li className="flex gap-3">
                <span className="text-slate-400 font-bold">3.</span>
                <span>Buka laporan lengkap, unduh file Mass Update Harga, dan terapkan rekomendasi harga jual baru.</span>
              </li>
            </ol>
            <div className="bg-slate-50 border border-slate-100 rounded-xl p-4 text-sm text-slate-700">
              <p className="font-medium mb-2 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                Semua pemrosesan data dilakukan secara lokal di browser Anda
              </p>
              <p className="font-medium flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                File laporan tidak diupload ke server kami
              </p>
            </div>
            <button onClick={() => setCaraKerjaOpen(false)} className="mt-4 btn-outline w-full py-3 rounded-xl font-semibold text-slate-700">
              Saya Mengerti
            </button>
          </div>
        </div>
      )}

      {/* Modal: Harga */}
      {hargaOpen && (
        <div className="modal-overlay" onClick={() => setHargaOpen(false)}>
          <div
            className="modal-content glass-card rounded-3xl p-8 max-w-lg mx-auto mt-20 shadow-2xl border border-slate-200/50"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setHargaOpen(false)}
              className="absolute top-6 right-6 text-slate-400 hover:text-slate-900 transition-colors"
            >
              <svg className="w-6 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
            <h3 className="text-xl font-bold text-slate-900 mb-4">Transparansi Harga</h3>
            <ul className="space-y-2 text-sm text-slate-600 mb-6">
              <li className="flex items-start gap-2">
                <span className="text-emerald-500 flex-shrink-0">✓</span>
                Cek Ringkasan Analisis = Gratis.
              </li>
              <li className="flex items-start gap-2">
                <span className="text-emerald-500 flex-shrink-0">✓</span>
                Buka kunci file perbaikan &amp; rekomendasi harga yang optimal.
              </li>
              <li className="flex items-start gap-2">
                <span className="text-emerald-500 flex-shrink-0">✓</span>
                Cukup 1x bayar, Tanpa Biaya Langganan Bulanan
              </li>
            </ul>
            <div className="space-y-3 mb-6">
              <div className="flex items-center justify-between p-4 bg-slate-50 rounded-xl border border-slate-100">
                <span className="text-slate-600 text-sm">Cek Ringkasan Profit</span>
                <span className="text-emerald-600 font-semibold text-sm">Gratis</span>
              </div>
              <div className="flex items-center justify-between p-4 bg-amber-50 rounded-xl border border-amber-100">
                <span className="text-amber-700 text-sm">Buka Laporan Lengkap + Recomendasi Harga</span>
                <span className="text-amber-700 font-semibold text-sm">Rp 15.000</span>
              </div>
            </div>
            <p className="text-xs text-slate-500">
              
            </p>
            <button onClick={() => setHargaOpen(false)} className="mt-4 btn-outline w-full py-3 rounded-xl font-semibold text-slate-700">
              Tutup
            </button>
          </div>
        </div>
      )}


      {/* Modal: Privasi */}
      {privacyModalOpen && (
        <div className="modal-overlay" onClick={() => setPrivacyModalOpen(false)}>
          <div className="modal-content glass-card rounded-3xl p-8 max-w-lg mx-auto mt-20 shadow-2xl border border-slate-200/50" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => setPrivacyModalOpen(false)} className="absolute top-6 right-6 text-slate-400 hover:text-slate-900 transition-colors">
              <svg className="w-6 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
            <h3 className="text-xl font-bold text-slate-900 mb-4">Kebijakan Privasi &amp; Keamanan Data</h3>
            <p className="text-slate-600 text-sm leading-relaxed mb-6">
              Data Anda aman dengan kami. Berikut ini komitmen privasi kami:
            </p>
            <ul className="space-y-3 text-sm text-slate-600 mb-6">
              <li className="flex items-start gap-3">
                <span className="text-emerald-500">?</span>
                Pemrosesan data dilakukan secara lokal di browser Anda
              </li>
              <li className="flex items-start gap-3">
                <span className="text-emerald-500">?</span>
                File laporan tidak diupload ke server kami
              </li>
              <li className="flex items-start gap-3">
                <span className="text-emerald-500">?</span>
                Tidak ada data pribadi yang disimpan atau dibagikan
              </li>
              <li className="flex items-start gap-3">
                <span className="text-emerald-500">?</span>
                Riwayat audit hanya disimpan di IndexedDB perangkat Anda, dapat dihapus kapan saja
              </li>
            </ul>
            <button onClick={() => setPrivacyModalOpen(false)} className="btn-outline w-full py-3 rounded-xl font-semibold text-slate-700">
              Saya Mengerti
            </button>
          </div>
        </div>
      )}


      {/* Modal: Panduan Download */}
      {downloadGuideModalOpen && (
        <div className="modal-overlay" onClick={() => setDownloadGuideModalOpen(false)}>
          <div className="modal-content glass-card rounded-3xl p-8 max-w-lg mx-auto mt-20 shadow-2xl border border-slate-200/50" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => setDownloadGuideModalOpen(false)} className="absolute top-6 right-6 text-slate-400 hover:text-slate-900 transition-colors">
              <svg className="w-6 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
            <h3 className="text-xl font-bold text-slate-900 mb-4">Cara Download Laporan Marketplace</h3>
            <p className="text-slate-600 text-sm leading-relaxed mb-6">
              Ikuti langkah berikut untuk mendapatkan file laporan yang bisa dianalisis oleh AuditToko AI:
            </p>
            <ol className="space-y-4 text-sm text-slate-600 mb-6">
              <li className="flex gap-3">
                <span className="text-slate-400 font-bold">1.</span>
                Masuk ke Seller Center Shopee / TikTok Shop / Tokopedia / Lazada / Bukalapak
              </li>
              <li className="flex gap-3">
                <span className="text-slate-400 font-bold">2.</span>
                Buka menu Laporan � Penjualan � Detail Transaksi
              </li>
              <li className="flex gap-3">
                <span className="text-slate-400 font-bold">3.</span>
                Pilih rentang waktu dan format file .xlsx atau .csv
              </li>
              <li className="flex gap-3">
                <span className="text-slate-400 font-bold">4.</span>
                Klik Unduh dan unggah file tersebut ke AuditToko AI
              </li>
            </ol>
            <div className="bg-amber-50 border border-amber-100 rounded-xl p-4 text-sm text-amber-800">
              ?? Pastikan file berisi kolom: nomor pesanan, nama produk, jumlah terjual,
              harga jual, HPP (jika tersedia), dan total penghasilan/settlement.
            </div>
            <button onClick={() => setDownloadGuideModalOpen(false)} className="mt-4 btn-outline w-full py-3 rounded-xl font-semibold text-slate-700">
              Saya Mengerti
            </button>
          </div>
        </div>
      )}

      {/* Modal: Riwayat Audit 24 Jam */}
      {showHistoryModal && (
        <div className="modal-overlay" onClick={() => setShowHistoryModal(false)}>
          <div className="modal-content glass-card rounded-3xl p-8 max-w-2xl mx-auto mt-20 shadow-2xl border border-slate-200/50" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => setShowHistoryModal(false)} className="absolute top-6 right-6 text-slate-400 hover:text-slate-900 transition-colors">
              <svg className="w-6 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
            <h3 className="text-xl font-bold text-slate-900 mb-4">Riwayat Audit 24 Jam</h3>
            <p className="text-amber-800 text-sm font-medium mb-6">
              ⏰ Progres input HPP & status laporan tersimpan otomatis selama 24 jam sejak mulai audit. Riwayat akan terhapus otomatis setelah 24 jam.
            </p>
            <div className="max-h-[340px] overflow-y-auto pr-1 space-y-2.5 border border-slate-200 rounded-xl p-3 bg-slate-50/50">
              <AuditHistoryList
                history={auditHistory}
                onLoadHistory={(id) => {
                  setShowHistoryModal(false)
                  handleLoadHistory(id)
                }}
                onDeleteHistory={handleDeleteHistory}
                onDeleteSelectedHistory={handleDeleteSelectedHistory}
                onClearAllHistory={handleClearAllHistory}
                onDeleteComplete={() => showToast('Riwayat berhasil dihapus.')}
              />
            </div>
            {auditHistory.length === 0 && (
              <p className="text-sm text-slate-500 text-center mt-8">Belum ada riwayat audit di perangkat ini.</p>
            )}
          </div>
        </div>
      )}

    </>
  )
}
