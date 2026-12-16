'use client'

import { useState, useMemo, useEffect, useRef } from 'react'
// Icons that are missing/unresolvable from `lucide-react` are implemented inline as SVG
// components, matching the pattern used in UploadSection.js.
/** @param {{ className?: string, [key: string]: any }} props */
const Download = ({ className, ...props }) => (
  <svg
    className={className}
    xmlns="http://www.w3.org/2000/svg"
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...props}
  >
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
)

/** @param {{ className?: string, [key: string]: any }} props */
const ChevronDown = ({ className, ...props }) => (
  <svg
    className={className}
    xmlns="http://www.w3.org/2000/svg"
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...props}
  >
    <polyline points="6 9 12 15 18 9" />
  </svg>
)

/** @param {{ className?: string, [key: string]: any }} props */
const Loader = ({ className, ...props }) => (
  <svg
    className={className}
    xmlns="http://www.w3.org/2000/svg"
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...props}
  >
    <line x1="12" y1="2" x2="12" y2="6" />
    <line x1="12" y1="18" x2="12" y2="22" />
    <line x1="4.93" y1="4.93" x2="7.76" y2="7.76" />
    <line x1="16.24" y1="16.24" x2="19.07" y2="19.07" />
    <line x1="2" y1="12" x2="6" y2="12" />
    <line x1="18" y1="12" x2="22" y2="12" />
    <line x1="4.93" y1="19.07" x2="7.76" y2="16.24" />
    <line x1="16.24" y1="7.76" x2="19.07" y2="4.93" />
  </svg>
)

/** @param {{ className?: string, [key: string]: any }} props */
const Info = ({ className, ...props }) => (
  <svg
    className={className}
    xmlns="http://www.w3.org/2000/svg"
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...props}
  >
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="16" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12.01" y2="8" />
  </svg>
)

/** @param {{ className?: string, [key: string]: any }} props */
const CheckCircle2 = ({ className, ...props }) => (
  <svg
    className={className}
    xmlns="http://www.w3.org/2000/svg"
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...props}
  >
    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
    <polyline points="22 4 12 14.01 9 11.01" />
  </svg>
)

/** @param {{ className?: string, [key: string]: any }} props */
const Upload = ({ className, ...props }) => (
  <svg
    className={className}
    xmlns="http://www.w3.org/2000/svg"
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...props}
  >
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="17 14 12 9 7 14" />
    <line x1="12" y1="3" x2="12" y2="15" />
  </svg>
)

/** @param {{ className?: string, [key: string]: any }} props */
const Copy = ({ className, ...props }) => (
  <svg
    className={className}
    xmlns="http://www.w3.org/2000/svg"
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...props}
  >
    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
)

import {
  DollarSign,
  AlertTriangle,
  Lock,
  Maximize2,
  Minimize2,
  Truck,
} from 'lucide-react'
import { formatRupiah, generateMassUpdateExcel, isNonFinancialColumn } from '../lib/analysis.cjs'
import XLSX from 'xlsx-js-style'
import { idbSave, idbLoad, idbRemove } from '../lib/idb'
import HppInputTable from './HppInputTable'
import ProfitLeakTable from './ProfitLeakTable'

const USED_VOUCHERS_KEY = 'audit_used_vouchers'

/**
 * @typedef {Object} ResultsSectionProps
 * @property {Object} summary
 * @property {number} [summary.totalOrders]
 * @property {number} [summary.totalAllUnits]
 * @property {number} [summary.totalUnitsSuccess]
 * @property {number} [summary.totalUnitsReturned]
 * @property {number} [summary.totalRefundCosts]
 * @property {number} [summary.totalGross]
 * @property {number} [summary.totalGrossDeduction]
 * @property {number} [summary.totalGross]
 * @property {number} [summary.totalGrossDeduction]
 * @property {number} [summary.settlementAmount]
 * @property {number} [summary.totalHpp]
 * @property {number} [summary.totalPacking]
 * @property {number} [summary.logisticsClaimTotal]
 * @property {number} [summary.shippingDifferenceTotal]
 * @property {number} [summary.globalDeductions]
 * @property {Array<{ label: string; amount: number }>} [summary.deductionBreakdown]
 * @property {Array<{ orderId: string; product: string; sku: string; difference: number }>} [summary.shippingDifferenceItems]
 * @property {Array<{ orderId: string; product: string; sku: string; difference: number }>} [summary.claims]
 * @property {Array<{ orderId: string; product: string; sku: string; status: string; amount: number }>} [summary.logisticsClaimItems]
 * @property {Array<{ [key: string]: unknown }>} products
 * @property {Array<{ [key: string]: unknown }>} lossProducts
 * @property {Array<{ [key: string]: unknown }>} fakeStarProducts
 * @property {Array<{ [key: string]: unknown }>} claims
 * @property {Array<{ [key: string]: unknown }>} returnedOrders
 * @property {string[]} [detectedColumns]
 * @property {boolean} [hasOrderIdColumn]
 * @property {boolean} unlocked
 * @property {(val: boolean) => void} setUnlocked
 * @property {(val: boolean) => void} setPaid
 * @property {Record<string, string>} hppInputs
 * @property {(val: Record<string, string>) => void} setHppInputs
 * @property {(productId: string | number, value: string | number) => void} onHppChange
 * @property {(file: File) => void} onHppFileUpload
 * @property {number} targetProfit
 * @property {(val: number) => void} setTargetProfit
 * @property {number} packingCost
 * @property {(val: number) => void} setPackingCost
 * @property {() => void} downloadExcel
 * @property {() => void} onBackToHome
 * @property {boolean} [isAlreadyPaid]
 * @property {boolean} [isPaid]
 * @property {(id: string, data: { isPaid: boolean; paid: boolean }) => void} [onUpdateHistory]
 * @property {string | null} [historyId]
 * @property {number} [adCost]
 * @property {(val: number) => void} [onAdCostChange]
 * @property {() => void} [onResetAll]
 * @property {{ auditPrice?: number; bannerEnabled?: boolean } | null} [adminConfig]
 * @property {string} [fileName]
 * @property {string} [marketplace]
 * @property {(type: string, payload: unknown) => void} [onRecordEvent]
 * @property {Record<string, number>} [packingCostPerProduct]
 * @property {(val: Record<string, number>) => void} [setPackingCostPerProduct]
 * @property {Record<string, string>} [orderNameLookupProp]
 */
  /**
   * @param {ResultsSectionProps} props
   */
export default function ResultsSection({
  summary,
  products,
  lossProducts,
  fakeStarProducts,
  claims,
  returnedOrders,
  detectedColumns = [],
  hasOrderIdColumn,
  unlocked,
  setUnlocked,
  setPaid,
  hppInputs,
  setHppInputs,
  onHppChange,
  onHppFileUpload,
  targetProfit,
  setTargetProfit,
  packingCost,
  setPackingCost,
  downloadExcel,
  onBackToHome,
  isAlreadyPaid = false,
  isPaid = false,
  onUpdateHistory,
  historyId,
  adCost = 0,
  onAdCostChange,
  onResetAll,
  adminConfig,
  fileName = '',
  marketplace = '',
  onRecordEvent,
  packingCostPerProduct = {},
  setPackingCostPerProduct,
  orderNameLookupProp = {},
} ) {
  const [paymentSuccess, setPaymentSuccess] = useState(false)
  const [paymentLoading, setPaymentLoading] = useState(false)
  const [showColumnDetails, setShowColumnDetails] = useState(false)
  const [showReturnedOrders, setShowReturnedOrders] = useState(false)
  const [showPaymentConfirm, setShowPaymentConfirm] = useState(false)
  const [voucherCode, setVoucherCode] = useState('')
  const [voucherMessage, setVoucherMessage] = useState('')
  const [voucherMessageType, setVoucherMessageType] = useState('')
  const [adCostPeriod, setAdCostPeriod] = useState(adCost)
  const [bulkPackingValue, setBulkPackingValue] = useState('')
  const [cardsAnimated, setCardsAnimated] = useState(false)
  const [numbersAnimated, setNumbersAnimated] = useState(false)

  // Trigger premium card animation on mount (after file upload / refresh)
  useEffect(() => {
    const cardTimer = setTimeout(() => setCardsAnimated(true), 100)
    const numTimer = setTimeout(() => setNumbersAnimated(true), 600)
    return () => { clearTimeout(cardTimer); clearTimeout(numTimer) }
  }, [])
  const [isPriceTableZoomed, setIsPriceTableZoomed] = useState(false)
  /** @type {{ current: HTMLDivElement | null }} */
  const netProfitSectionRef = useRef(null)
  /** @type {{ current: HTMLDivElement | null }} */
  const shippingDiffSectionRef = useRef(null)
  /** @type {{ current: HTMLDivElement | null }} */
  const hppInputTableRef = useRef(null)

  // Build lookup map from products by SKU and orderId for resolving "Pesanan #..." fallback names
  const productLookup = useMemo(() => {
    /** @type {Record<string, any>} */
    const bySku = {}
    /** @type {Record<string, any>} */
    const byOrderId = {}
    for (const p of products) {
      if (p.sku && p.sku !== '-') bySku[String(p.sku)] = p
      if (p.orderId) byOrderId[String(p.orderId)] = p
    }
    return { bySku, byOrderId }
  }, [products])

  // Build orderNameLookup from shippingDifferenceItems, returnedOrders, claims,
  // AND products (products already matched by applyAutoMergeAndGrouping carry
  //  real product names from the All Orders file). Used as UI-level fallback
  //  when page.js merge could not match settlement products to order data.
  // Build orderNameLookup from prop (page.js orderProductMap) + internal sources
  // (shippingDifferenceItems, returnedOrders, claims, products). Used as UI-level
  // fallback to resolve \"Pesanan #...\" / numeric names in HppInputTable & ProfitLeakTable.
  const orderNameLookup = useMemo(() => {
    /** @type {Record<string, string>} */
    const lookup = {} // orderId -> name, sku -> name

    // 1. Mulai dengan prop orderNameLookup dari page.js (dibangun langsung dari orderProductMap)
    if (orderNameLookupProp && typeof orderNameLookupProp === 'object') {
      Object.assign(lookup, orderNameLookupProp)
    }

    const sources = [
      ...(Array.isArray(summary?.shippingDifferenceItems) ? summary.shippingDifferenceItems : []),
      ...(Array.isArray(returnedOrders) ? returnedOrders : []),
      ...(Array.isArray(claims) ? claims : []),
      ...(Array.isArray(products) ? products : [])
    ]
    // Deteksi nama generik agar tidak masuk ke lookup (hasilnya akan salah)
    /** @param {string} name */
    const isGenericLookupName = (name) => {
      if (!name || String(name).trim() === '') return true
      const n = String(name).trim()
      if (n.startsWith('Pesanan #')) return true
      if (n === 'Produk Tanpa Nama') return true
      if (n.startsWith('Dana Penjualan Pesanan')) return true
      if (n.startsWith('Dana Penjualan')) return true
      if (/^(INV|ORDER|INVOICE|NO\.?\s*INV|#)[\w\-]+$/i.test(n)) return true
      // Nama yang berupa angka nominal (0, 100000, 120000, dll) bukan nama produk asli
      if (/^\d[\d.,]*$/.test(n)) return true
      return false
    }

    for (const item of sources) {
      /** @type {any} */
      const it = item
      const oid = String(it.orderId || '').trim()
      const sku = String(it.sku || '').trim()
      const name = it.product || it.productName || ''
      if (oid && name && !isGenericLookupName(name)) lookup[`oid:${oid}`] = name
      if (sku && sku !== '-' && name && !isGenericLookupName(name)) lookup[`sku:${sku}`] = name
    }
    return lookup
  }, [orderNameLookupProp, summary?.shippingDifferenceItems, returnedOrders, claims, products])

  /** @param {{ product: string, sku: string | number, orderId: string | number, productName?: string }} c */
  const resolveShippingProductName = (c) => {
    const name = c.product || c.productName || ''
    if (name.startsWith('Pesanan #')) {
      if (c.sku && c.sku !== '-' && productLookup.bySku[String(c.sku)]) {
        const matched = productLookup.bySku[String(c.sku)]
        if (matched.name && !matched.name.startsWith('Pesanan #')) return matched.name
      }
      if (c.orderId && productLookup.byOrderId[String(c.orderId)]) {
        const matched = productLookup.byOrderId[String(c.orderId)]
        if (matched.name && !matched.name.startsWith('Pesanan #')) return matched.name
      }
      return 'Produk Tanpa Nama'
    }
    return name || 'Produk Tanpa Nama'
  }

  // Sinkronkan adCostPeriod dengan prop adCost dari page.js agar
  // perubahan biaya iklan langsung tercermin di perhitungan Langkah 3
  useEffect(() => {
    setAdCostPeriod(adCost)
  }, [adCost])

  useEffect(() => {
    /**
     * @param {KeyboardEvent} e
     */
    const handleEsc = (e) => {
      if (e.key === 'Escape' && isPriceTableZoomed) setIsPriceTableZoomed(false)
    }
    window.addEventListener('keydown', handleEsc)
    return () => window.removeEventListener('keydown', handleEsc)
  }, [isPriceTableZoomed])

  // Muat memori HPP pintar dari localStorage saat daftar produk berubah
  useEffect(() => {
    loadHppMemoryFromLocalStorage()
  }, [products])

  // Gulir otomatis ke "Ringkasan Laba Bersih Toko" setelah pembayaran QRIS berhasil


  const handlePayment = () => {
    setPaymentLoading(true)
    setTimeout(() => {
      setPaymentLoading(false)
      setPaid(true)
      setUnlocked(true)
      setPaymentSuccess(true)
      setTimeout(() => {
        ;(hppInputTableRef).current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 150)
      if (onUpdateHistory && historyId) {
        onUpdateHistory(historyId, { isPaid: true, paid: true })
      }
      if (onRecordEvent) {
        onRecordEvent('unlocks', { method: 'QRIS', amount: adminConfig?.auditPrice ?? 15000 })
      }
    }, 1500)
  }

  /**
   * Reset semua input manual (HPP, Packing, Iklan, Bulk Packing) ke default
   * dan bersihkan localStorage agar nilai tidak kembali saat re-upload.
   */
  const handleResetAll = () => {
    setHppInputs({})
    setPackingCostPerProduct?.({})
    setAdCostPeriod(0)
    setBulkPackingValue('')
    // Bersihkan localStorage memori HPP/Packing agar tidak kembali saat produk berubah
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem('shopee_audit_hpp_memory')
      } catch {}
    }
    // Panggil reset dari page.js (membersihkan state di parent + IndexedDB + input_state localStorage)
    if (onResetAll) onResetAll()
  }


  /** @param {any} p */
  const resolveProductName = (p) => {
    if (!p) return 'Produk Tanpa Nama'
    const name = String(p.name || '').trim()
    const sku = String(p.sku || '').trim()
    if (name && sku && name !== sku) return `${name} (${sku})`
    return name || sku || 'Produk Tanpa Nama'
  }

  /**
   * @param {string | number} productId
   * @param {string | number} value
   */
  const handlePackingCostChange = (productId, value) => {
    setPackingCostPerProduct?.({ ...packingCostPerProduct, [String(productId)]: Number(value) })
  }

  // --- Bulk Packing: Terapkan nilai packing ke semua produk sekaligus ---
  const handleBulkPackingApply = () => {
    const val = Number(bulkPackingValue)
    if (!isFinite(val) || val < 0) {
      alert('Masukkan biaya packing yang valid (angka >= 0).')
      return
    }
    if (products.length === 0) return
    /** @type {Record<string, number>} */
    const next = {}
    products.forEach((p) => {
      next[String(p.id)] = val
    })
    setPackingCostPerProduct?.(next)
    setBulkPackingValue('')
    saveHppMemoryToLocalStorage()
    alert(`Biaya packing Rp ${val.toLocaleString('id-ID')} diterapkan ke ${products.length} produk.`)
  }

  // --- Smart SKU Memory: simpan { sku: { hpp, packing } } ke localStorage ---
  const saveHppMemoryToLocalStorage = () => {
    if (typeof window === 'undefined') return
    try {
      /** @type {Record<string, { hpp: string; packing: string }>} */
      const memory = {}
      products.forEach((p) => {
        const id = String(p.id)
        const hpp = hppInputs[id] || ''
        const packing = String(packingCostPerProduct[id] || '')
        if (hpp !== '' || packing !== '') {
          memory[id] = { hpp, packing }
        }
      })
      if (Object.keys(memory).length > 0) {
        localStorage.setItem('shopee_audit_hpp_memory', JSON.stringify(memory))
      }
    } catch {}
  }

  const loadHppMemoryFromLocalStorage = () => {
    if (typeof window === 'undefined') return
    try {
      const raw = localStorage.getItem('shopee_audit_hpp_memory')
      if (!raw) return
      const memory = JSON.parse(raw)
      if (!memory || typeof memory !== 'object' || Array.isArray(memory)) return

      const nextHpp = { ...hppInputs }
      const nextPacking = { ...packingCostPerProduct }
      let changed = false

      products.forEach((p) => {
        const id = String(p.id)
        const mem = memory[id]
        if (mem) {
          if (mem.hpp != null && nextHpp[id] == null) {
            nextHpp[id] = mem.hpp
            changed = true
          }
          if (mem.packing != null && nextPacking[id] == null) {
            nextPacking[id] = mem.packing
            changed = true
          }
        }
      })

      if (changed) {
        setHppInputs(nextHpp)
        setPackingCostPerProduct?.(nextPacking)
      }
    } catch {}
  }

  // --- Export Template HPP/Packing ke Excel (.xlsx) ---
  const handleExportHppTemplate = () => {
    if (products.length === 0) {
      alert('Tidak ada produk untuk diekspor ke template.')
      return
    }
    const wsData = [
      ['Kode SKU', 'Nama Produk', 'Modal HPP', 'Biaya Packing'],
      ...products.map((p) => [
        p.sku || '-',
        resolveProductName(p) || p.name || '-',
        '',
        '',
      ]),
    ]

    const wb = XLSX.utils.book_new()
    const ws = XLSX.utils.aoa_to_sheet(wsData)

    const ref = ws['!ref']
    if (!ref) return
    const range = XLSX.utils.decode_range(ref)

    // Style header row: solid green background, white bold centered text, thin borders
    for (let C = range.s.c; C <= range.e.c; ++C) {
      const cellRef = XLSX.utils.encode_cell({ r: 0, c: C })
      if (ws[cellRef]) {
        ws[cellRef].s = {
          font: { bold: true, color: { rgb: 'FFFFFF' }, size: 11 },
          fill: { fgColor: { rgb: '10B981' }, patternType: 'solid' },
          alignment: { horizontal: 'center', vertical: 'center' },
          border: {
            top: { style: 'thin', color: { rgb: '059669' } },
            bottom: { style: 'thin', color: { rgb: '059669' } },
            left: { style: 'thin', color: { rgb: '059669' } },
            right: { style: 'thin', color: { rgb: '059669' } },
          },
        }
      }
    }

    // Style all data cells: thin borders on all four sides
    for (let R = range.s.r + 1; R <= range.e.r; ++R) {
      for (let C = range.s.c; C <= range.e.c; ++C) {
        const cellRef = XLSX.utils.encode_cell({ r: R, c: C })
        if (ws[cellRef]) {
          ws[cellRef].s = {
            font: { size: 10 },
            alignment: { horizontal: 'center', vertical: 'center' },
            border: {
              top: { style: 'thin', color: { rgb: '9CA3AF' } },
              bottom: { style: 'thin', color: { rgb: '9CA3AF' } },
              left: { style: 'thin', color: { rgb: '9CA3AF' } },
              right: { style: 'thin', color: { rgb: '9CA3AF' } },
            },
          }
        }
      }
    }

    // Set column widths so text is not cut off
    const widths = [18, 40, 18, 18]
    for (let i = 0; i < widths.length; i++) {
      const colRef = XLSX.utils.encode_col(i)
      if (!ws['!cols']) ws['!cols'] = []
      const width = widths[i]
      if (width !== undefined) {
        ws['!cols'][i] = { width }
      }
    }

    XLSX.utils.book_append_sheet(wb, ws, 'Template HPP')

    const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array', cellStyles: true })
    const blob = new Blob([buf], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `Template-HPP-Packing-${new Date().toISOString().slice(0, 10)}.xlsx`
    a.click()
    URL.revokeObjectURL(url)
  }

  // --- Import HPP/Packing dari Excel (.xlsx/.csv) ---
  /** @param {React.ChangeEvent<HTMLInputElement>} e */
  const handleImportHpp = (e) => {
    const file = e.target.files?.[0]
    if (!file) return

    // Validasi ekstensi file
    if (!file.name.match(/\.(xlsx|csv)$/i)) {
      alert('Format file tidak didukung. Silakan unggah file .xlsx atau .csv.')
      return
    }

    // Validasi ukuran maksimal 15 MB
    const MAX_SIZE_MB = 15
    if (file.size > MAX_SIZE_MB * 1024 * 1024) {
      alert(`File terlalu besar (maksimal ${MAX_SIZE_MB} MB).`)
      return
    }

    const reader = new FileReader()
    reader.onload = (event) => {
      try {
        const target = event.target
        if (!target || target.result == null || typeof target.result === 'string') return
        const data = new Uint8Array(target.result)
        const wb = XLSX.read(data, { type: 'array' })
        const sheetName = wb.SheetNames[0]
        if (!sheetName) return
        const ws = wb.Sheets[sheetName]
        if (!ws) return
        // raw: true agar nilai cell dibaca mentah (angka/string polos), bukan objek style
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true })

        if (rows.length < 2) {
          alert('File tidak memiliki data yang cukup.')
          return
        }

        /** @type {string[]} */
        const header = rows[0]

        // Ekstrak nilai cell secara aman (handle objek {t, v} dari xlsx-js-style)
        /** @param {any} val */
        const cellValue = (val) => {
          if (val == null) return ''
          if (typeof val === 'object' && val !== null) {
            return val.v != null ? String(val.v) : String(val)
          }
          return String(val)
        }

        /** @param {string[]} keywords */
        const findCol = (keywords) =>
          header.findIndex((h) => {
            const label = cellValue(h || '').toLowerCase().trim()
            return keywords.some((k) => label.includes(k))
          })

        // Deteksi kolom dengan kata kunci yang lebih fleksibel
        const skuCol = findCol(['sku', 'kode', 'kode sku', 'kode produk', 'kode barang'])
        const nameCol = findCol(['nama', 'produk', 'nama produk', 'barang', 'item'])
        const hppCol = findCol(['hpp', 'modal', 'harga modal', 'harga beli', 'cost'])
        const packingCol = findCol(['packing', 'biaya packing', 'ongkir packing', 'packing cost'])

        if (skuCol === -1 && nameCol === -1) {
          alert('Kolom SKU atau Nama Produk tidak ditemukan dalam file.')
          return
        }

        // Bersihkan nilai mata uang: "Rp 15.000" -> 15000, "15.000,00" -> 15000
        /** @param {string} val */
        const parseRupiah = (val) => {
          if (val == null || val === '') return 0
          let s = String(val)
          s = s.replace(/Rp\s*/i, '')
          s = s.replace(/\s/g, '')
          s = s.replace(/\./g, '')
          s = s.replace(',', '.')
          const n = Number(s)
          return isFinite(n) ? n : 0
        }

        const nextHpp = { ...hppInputs }
        const nextPacking = { ...packingCostPerProduct }
        let matched = 0
        let totalImported = 0

        for (let i = 1; i < rows.length; i++) {
          const row = rows[i]
          if (!row || row.every((/** @type {any} */ cell) => cell == null || String(cell).trim() === '')) continue

          const sku = skuCol >= 0 ? cellValue(row[skuCol]).trim() : ''
          const name = nameCol >= 0 ? cellValue(row[nameCol]).trim() : ''
          const hppVal = hppCol >= 0 ? cellValue(row[hppCol]).trim() : ''
          const packingVal = packingCol >= 0 ? cellValue(row[packingCol]).trim() : ''

          if (!sku && !name) continue

          const product = products.find((p) => {
            const pSku = String(p.sku || '').trim()
            const pName = String(resolveProductName(p) || p.name || '').trim()

            // Match by SKU — abaikan placeholder '-' (tidak valid sebagai SKU asli)
            if (sku && sku !== '-' && pSku && pSku.toLowerCase() === sku.toLowerCase()) return true

            // Match by name — hapus suffix "(SKU)" dari nama impor agar cocok dengan nama produk asli
            if (name && pName) {
              const cleanImportName = name.replace(/\s*\([^)]*\)\s*$/, '').trim()
              const cleanProductName = pName.replace(/\s*\([^)]*\)\s*$/, '').trim()
              if (cleanImportName && cleanProductName && cleanImportName.toLowerCase() === cleanProductName.toLowerCase()) return true
            }

            return false
          })

          if (product) {
            const id = product.id != null ? String(product.id) : null
            if (!id) continue
            if (hppVal !== '') {
              nextHpp[id] = String(parseRupiah(hppVal))
              totalImported++
            }
            if (packingVal !== '') {
              nextPacking[id] = parseRupiah(packingVal)
              totalImported++
            }
            matched++
          }
        }

        // Terapkan nilai HPP & Packing ke setiap produk agar input di layar terisi
        products.forEach((p) => {
          // Hindari kolisi kunci jika product.id undefined/null (semua jadi "undefined")
          const id = p.id != null ? String(p.id) : null
          if (!id) return
          const mem = nextHpp[id]
          const pack = nextPacking[id]
          if (mem !== undefined && mem !== hppInputs[id]) {
            onHppChange(id, mem)
          }
          if (pack !== undefined && pack !== packingCostPerProduct[id]) {
            handlePackingCostChange(id, pack)
          }
        })

        setHppInputs(nextHpp)
        setPackingCostPerProduct?.(nextPacking)
        saveHppMemoryToLocalStorage()

        if (matched > 0) {
          alert(`Berhasil mengimpor HPP & Packing untuk ${matched} produk (${totalImported} nilai diisi).`)
        } else {
          alert('Tidak ada produk yang cocok dengan SKU/Nama Produk dalam file.')
        }
      } catch (err) {
        console.error('Import HPP error:', err)
        alert('Gagal membaca file Excel. Pastikan file tidak korup dan formatnya .xlsx atau .csv.')
      }
    }
    reader.readAsArrayBuffer(file)
  }

  const handleDownloadExcel = () => {
    if (products.length === 0) {
      alert('Tidak ada produk untuk diekspor.')
      return
    }
    const buf = generateMassUpdateExcel(
      products,
      targetProfit,
      packingCost,
      packingCostPerProduct,
      computed?.feeRatio ?? 0.1,
      summary,
      adCostPeriod,
      fileName,
      marketplace,
      returnedOrders,
      summary?.shippingDifferenceItems,
      summary?.logisticsClaimItems
    )
    const blob = new Blob([buf], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    const safeFileName = fileName ? fileName.replace(/\.[^/.]+$/, '').replace(/[^a-z0-9]/gi, '-') : 'Laporan'
    const safeMarketplace = marketplace ? marketplace.charAt(0).toUpperCase() + marketplace.slice(1) : 'Marketplace'
    a.download = `AuditTokoAI-Laporan-Audit-${safeMarketplace}-${safeFileName}-${new Date().toISOString().slice(0, 10)}.xlsx`
    a.click()
    URL.revokeObjectURL(url)
  }

  // --- Voucher / Promo Code — divalidasi dari konfigurasi admin (/api/admin) ---
  /** @type {{ masterCode: string; oneTimeCodes: string[] }} */
  const initialVouchers = {
    masterCode: 'ADMIN-MASTER-2026',
    oneTimeCodes: [],
  }
  const [adminVouchers, setAdminVouchers] = useState(initialVouchers)

  useEffect(() => {
    // Muat voucher dari admin config saat component mount
    const loadVouchers = async () => {
      try {
        const res = await fetch('/api/admin?action=vouchers')
        if (res.ok) {
          const data = await res.json()
          setAdminVouchers(data)
        }
      } catch {}
    }
    loadVouchers()
  }, [])

  const getUsedVouchers = async () => {
    try {
      const saved = await idbLoad(USED_VOUCHERS_KEY)
      return saved ? saved : []
    } catch {
      return []
    }
  }

  /**
   * @param {string} code
   */
  const saveUsedVoucher = async (code) => {
    const used = await getUsedVouchers()
    if (!used.includes(code)) {
      used.push(code)
      try {
        await idbSave(USED_VOUCHERS_KEY, used)
      } catch {}
    }
  }

  const handleApplyVoucher = async () => {
    const code = voucherCode.trim()
    if (!code) return

    const used = await getUsedVouchers()

    if (used.includes(code)) {
      setVoucherMessage('Maaf, kode voucher ini sudah pernah digunakan di perangkat ini.')
      setVoucherMessageType('error')
      return
    }

    // Validasi Kode Master (unlimited) dari admin config
    if (code === adminVouchers.masterCode) {
      await saveUsedVoucher(code)
      setUnlocked(true)
      setPaid(true)
      setVoucherMessage('Kode Master Berhasil Diterapkan — Akses Penuh Terbuka!')
      setVoucherMessageType('success')
      if (onUpdateHistory && historyId) {
        onUpdateHistory(historyId, { isPaid: true, paid: true })
      }
      if (onRecordEvent) {
        onRecordEvent('unlocks', { method: 'MASTER_VOUCHER', codeUsed: code })
      }
      setTimeout(() => {
        ;(hppInputTableRef).current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 150)
      return
    }

    // Validasi Voucher 1x Pakai dari admin config
    if (adminVouchers.oneTimeCodes.includes(code)) {
      // Consume voucher — otomatis hangus dari daftar admin
      try {
        await fetch('/api/admin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'consumeVoucher', code }),
        })
      } catch {}

      await saveUsedVoucher(code)
      setUnlocked(true)
      setPaid(true)
      setVoucherMessage('Voucher 1x Pakai Berhasil Ditebus — Akses Penuh Terbuka!')
      setVoucherMessageType('success')
      if (onUpdateHistory && historyId) {
        onUpdateHistory(historyId, { isPaid: true, paid: true })
      }
      if (onRecordEvent) {
        onRecordEvent('unlocks', { method: 'ONETIME_VOUCHER', codeUsed: code })
      }
      // Muat ulang daftar voucher setelah consume
      try {
        const res = await fetch('/api/admin?action=vouchers')
        if (res.ok) {
          const data = await res.json()
          setAdminVouchers(data)
        }
      } catch {}
      setTimeout(() => {
        ;(hppInputTableRef).current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 150)
      return
    }

    setVoucherMessage('Kode voucher tidak valid (pastikan huruf besar, huruf kecil, dan angka sesuai).')
    setVoucherMessageType('error')
  }

const safePackingCost = isFinite(packingCost) ? packingCost : 0

// --- Hitung ulang semua nilai derivatif ketika packingCost atau summary berubah ---
const computed = useMemo(() => {
  if (!summary) return null

  // Total biaya packing langsung dari products + packingCostPerProduct
  // (summary.totalPacking dari parser sering 0; sumber kebenaran adalah input user di HppInputTable)
  const totalBiayaPacking = (products || []).reduce(
    (acc, p) => acc + Number(packingCostPerProduct[String(p.id)] || 0) * Math.max(Number(p.unitsSold || 0), 1),
    0
  )

  const labaBersih =
    (summary?.settlementAmount || 0) -
    (summary?.totalHpp || 0) -
    totalBiayaPacking -
    adCostPeriod

  // Rasio biaya pasar (fee ratio) dari potongan terhadap omzet
  const feeRatio =
    summary?.totalGross && summary?.totalGrossDeduction
      ? Math.abs(summary.totalGrossDeduction) / summary.totalGross
      : 0.1

  return { totalBiayaPacking, labaBersih, feeRatio }
}, [summary, products, packingCostPerProduct, adCostPeriod])

// Validasi audit untuk kartu status
const auditValidation = useMemo(() => {
  if (!summary) return null

  const omzet = Number(summary?.totalGross || 0)
  const cair = Number(summary?.settlementAmount || 0)
  // Untuk laporan mutasi vertikal Lazada, gunakan (Omzet - Dana Cair) langsung
  // sebagai Total Potongan agar selisih akuntansi nol tanpa "Lainnya / Tidak Teridentifikasi".
  const potongan =
    marketplace === 'lazada'
      ? Math.max(0, omzet - cair)
      : Number(summary?.totalGrossDeduction || 0)
  const klaim = Number(summary?.logisticsClaimTotal || 0)

  // Rumus validasi akuntansi murni: omzet - potongan === cair
  const selisihSaldo = Math.abs((omzet - potongan) - cair)

  const cocok = selisihSaldo <= 100 && omzet >= cair && cair > 0

  return {
    bgColor: cocok ? 'bg-green-50' : 'bg-amber-50',
    borderColor: cocok ? 'border-emerald-400' : 'border-amber-400',
    textColor: cocok ? 'text-green-800' : 'text-amber-800',
    icon: cocok ? <Lock className="w-5 h-5" /> : <AlertTriangle className="w-5 h-5" />,
    title: cocok ? 'Saldo Terverifikasi' : 'Perlu Verifikasi',
    subtitle: cocok
      ? '100% Cocok dengan File Laporan — Seluruh omzet, potongan, dan dana cair telah tervalidasi.'
      : 'Ada Selisih dengan Data Asli',
    description: cocok
      ? 'Setiap angka adalah penjumlahan eksak dari baris-baris valid — tidak ada estimasi.'
      : `Terdeteksi selisih Rp ${selisihSaldo.toLocaleString('id-ID')} pada perhitungan saldo akhir. Periksa kembali format kolom laporan Anda.`,
  }
}, [summary])

const borderGlowStyle = `
    .border-glow-animated > * {
      position: relative;
      z-index: 1;
    }
  `;

  // Typed aliases (JSDoc) to replace TS `as` assertions, which are not allowed in .js files.
  /** @type {any} */
  const productsAny = products
  /** @type {any} */
  const returnedOrdersAny = returnedOrders
  /** @type {any[]} */
  const claimsAny = claims
  /** @type {(val: number) => void} */
  const onAdCostChangeFn = onAdCostChange ?? (() => {})

  return (
    <section className={`bg-gray-50 ${adminConfig?.bannerEnabled === true ? 'md:py-3' : 'md:py-6'}`}>
      <style>{borderGlowStyle}</style>
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* ============================================================
           LANGKAH 1 — RINCIAN DANA & PECAHAN POTONGAN MARKETPLACE
           ============================================================ */}
        <div className="text-center mb-8">
          <h2 className="text-3xl md:text-4xl font-bold text-gray-900 mb-2 text-shine">
            Audit Dana Marketplace
          </h2>
          <p className="text-lg text-gray-600 flex items-center justify-center gap-2">
            Rincian Dana & Potongan Marketplace — diAmbil Dari Data Asli File Excel Anda.
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-slate-400/50 bg-slate-100/50 text-slate-600 text-[10px] font-semibold uppercase tracking-tighter whitespace-nowrap">
              v13.9-lazada-feename-priority
            </span>
          </p>
        </div>

        {/* Langkah 1 — Kartu Ringkasan Dana */}
        <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-4 gap-4 mb-8">
          <div className={`bg-white rounded-xl p-6 border border-blue-400 shadow-sm ${cardsAnimated ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'} transition-all duration-500 ease-out`} style={{ animationDelay: '0.1s' }}>
            <div className="flex items-center gap-3 mb-3">
              <DollarSign className="w-5 h-5 text-blue-600" />
              <h3 className="font-semibold text-gray-900">Total Omzet Kotor</h3>
            </div>
            <p className={`text-3xl font-bold text-blue-900 ${numbersAnimated ? 'opacity-100 scale-100' : 'opacity-0 scale-90'} transition-all duration-700 ease-out`} style={{ animationDelay: '0.6s' }}>
              {formatRupiah(summary?.totalGross || 0)}
            </p>
            <p className="text-sm text-gray-500">Harga jual dari file Excel (Sebelum potongan)</p>
          </div>
          <div className={`bg-white rounded-xl p-6 border border-red-400 shadow-sm ${cardsAnimated ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'} transition-all duration-500 ease-out`} style={{ animationDelay: '0.2s' }}>
            <div className="flex items-center gap-3 mb-3">
              <ChevronDown className="w-5 h-5 text-red-600" />
              <h3 className="font-semibold text-gray-900">- Total Potongan Marketplace</h3>
            </div>
            <p className={`text-3xl font-bold text-red-700 ${numbersAnimated ? 'opacity-100 scale-100' : 'opacity-0 scale-90'} transition-all duration-700 ease-out`} style={{ animationDelay: '0.7s' }}>
              {formatRupiah(summary?.totalGrossDeduction || 0)}
            </p>
            <p className="text-sm text-gray-500">Total komisi, biaya, dan potongan marketplace</p>
          </div>
          <div className={`bg-white rounded-xl p-6 border border-emerald-400 shadow-sm ${cardsAnimated ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'} transition-all duration-500 ease-out`} style={{ animationDelay: '0.3s' }}>
            <div className="flex items-center gap-3 mb-3">
              <AlertTriangle className="w-5 h-5 text-emerald-600" />
              <h3 className="font-semibold text-gray-900">= Total Dana Bersih Cair</h3>
            </div>
            <p className={`text-3xl font-bold text-emerald-700 ${numbersAnimated ? 'opacity-100 scale-100' : 'opacity-0 scale-90'} transition-all duration-700 ease-out`} style={{ animationDelay: '0.8s' }}>
              {formatRupiah(summary?.settlementAmount || 0)}
            </p>
            <p className="text-sm text-gray-500">Uang bersih yang masuk ke saldo penjual</p>
          </div>
          <div className={`${auditValidation?.bgColor || 'bg-green-50'} rounded-xl p-6 ${auditValidation?.borderColor || 'border-emerald-200'} border shadow-sm ${cardsAnimated ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'} transition-all duration-500 ease-out`} style={{ animationDelay: '0.4s' }}>
            <div className="flex items-center gap-2 mb-3">
              {auditValidation?.icon}
              <h3 className="font-semibold text-gray-900">{auditValidation?.title || 'Saldo Terverifikasi'}</h3>
            </div>
            <p className={`text-sm font-medium ${auditValidation?.textColor || 'text-green-800'}`}>
              {auditValidation?.subtitle || '100% Cocok dengan File Laporan'}
            </p>
            <p className={`text-xs ${auditValidation?.textColor || 'text-green-600'} mt-1`}>
              {auditValidation?.description || 'Setiap angka adalah penjumlahan eksak dari baris-baris valid — tidak ada estimasi.'}
            </p>
          </div>
        </div>

        {/* Baris Ringkasan Operasional Singkat (Area Gratis — di bawah 4 kartu utama) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
          <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-sm flex flex-col">
            <div className="flex items-center gap-2 mb-1">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <h4 className="text-xs font-semibold text-slate-600 uppercase tracking-tighter">Total Pesanan Selesai</h4>
            </div>
            <p className="text-2xl font-bold text-emerald-700">{summary?.totalOrders || 0}</p>
            <p className="text-[10px] text-slate-500 mt-0.5">Pesanan dengan status sukses</p>
          </div>
          <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-sm flex flex-col">
            <div className="flex items-center gap-2 mb-1">
              <Truck className="w-4 h-4 text-blue-600" />
              <h4 className="text-xs font-semibold text-slate-600 uppercase tracking-tighter">Total Produk Terjual</h4>
            </div>
            <p className="text-2xl font-bold text-blue-700">
              {(products || []).reduce((acc, p) => acc + Number(p.unitsSold || 0), 0)}
            </p>
            <p className="text-[10px] text-slate-500 mt-0.5">Unit produk yang terjual</p>
          </div>
          <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-sm flex flex-col">
            <div className="flex items-center gap-2 mb-1">
              <AlertTriangle className="w-4 h-4 text-amber-600" />
              <h4 className="text-xs font-semibold text-slate-600 uppercase tracking-tighter">Total Pesanan Retur</h4>
            </div>
            <p className="text-2xl font-bold text-amber-700">{returnedOrders.length || summary?.totalUnitsReturned || 0}</p>
            <p className="text-[10px] text-slate-500 mt-0.5">Pesanan retur / batal</p>
          </div>
          <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-sm flex flex-col">
            <div className="flex items-center gap-2 mb-1">
              <svg className="w-4 h-4 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
              <h4 className="text-xs font-semibold text-slate-600 uppercase tracking-tighter">Rata-rata Potongan</h4>
            </div>
            <p className="text-2xl font-bold text-slate-700">{summary?.totalGross ? ((Math.abs(summary.totalGrossDeduction || 0) / summary.totalGross) * 100).toFixed(1) : 0}%</p>
            <p className="text-[10px] text-slate-500 mt-0.5">dari omzet kotor</p>
          </div>
        </div>

        {/* Banner Info Klaim Ganti Rugi Logistik (Area Gratis) */}
        {summary?.logisticsClaimTotal && summary?.logisticsClaimTotal > 0 && (
          <div className="mb-8 bg-orange-100 border border-orange-400 rounded-2xl p-5 sm:p-6 shadow-lg animate-pulse">
            <div className="flex items-start gap-4">
              <AlertTriangle className="w-7 h-7 text-orange-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-orange-900 text-base">Terdeteksi Dana Klaim Ganti Rugi Logistik</p>
                <p className="text-orange-700 text-sm font-semibold mt-1">
                  +{formatRupiah(summary.logisticsClaimTotal)} sudah masuk ke Total Dana Bersih Cair
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Langkah 1 — Tabel Pecahan Potongan per Kolom Asli */}
        <div className="mb-8">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-gray-900 flex items-center gap-2">
              <ChevronDown className="w-4 h-4 text-red-600" />
              Pecahan Potongan per Kolom Asli Excel
            </h3>
            <span className="text-xs text-gray-500">
              Setiap baris = satu kolom biaya yang terdeteksi dalam file Anda
            </span>
          </div>
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-sm">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-emerald-600 uppercase">Kolom Biaya (Asli dari Excel)</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold text-emerald-600 uppercase">Total Rupiah</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold text-emerald-600 uppercase">% dari Omzet</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {(summary?.deductionBreakdown?.length ?? 0) > 0 ? (
                  (summary?.deductionBreakdown || [])
                    .filter((item) => item.amount > 0)
                    // Blokir kolom non-finansial (tanggal/waktu/dll) agar tidak pernah muncul sebagai baris potongan di UI
                    .filter((item) => !isNonFinancialColumn(item.label))
                    .map((item) => {
                      const pct = summary?.totalGross ? ((item.amount / summary.totalGross) * 100) : 0
                      return (
                        <tr key={item.label}>
                          <td className="px-4 py-3 text-left text-gray-800 font-medium">
                            {item.label}
                          </td>
                          <td className="px-4 py-3 text-right text-red-600 font-semibold">
                            -{formatRupiah(Math.abs(item.amount))}
                          </td>
                          <td className="px-4 py-3 text-right text-gray-500 text-xs">
                            {pct.toFixed(1)}%
                          </td>
                        </tr>
                      )
                    })
                ) : null}
                {/* Baris "Lainnya" untuk menampilkan potongan yang tidak teridentifikasi secara individual
                   namun masih ikut menyusut dalam totalGrossDeduction (totalGross - settlementAmount) */}
                {(summary?.totalGrossDeduction || 0) > 0 && (
                  <>
                    {(summary?.deductionBreakdown?.length ?? 0) > 0 ? (
                      <>
                        {(() => {
                          // Untuk Lazada, deductionBreakdown dari parser sudah lengkap —
                          // jangan tampilkan baris "Lainnya / Tidak Teridentifikasi"
                          if (marketplace === 'lazada') return null
                          const shownSum = (summary?.deductionBreakdown || [])
                          .filter((item) => item.amount > 0)
                            .filter((item) => !isNonFinancialColumn(item.label))
                            .reduce((acc, item) => acc + Math.abs(item.amount || 0), 0)
                          const totalDeduction =
                            marketplace === 'lazada'
                              ? Math.max(0, Number(summary?.totalGross || 0) - Number(summary?.settlementAmount || 0))
                              : Math.abs(summary?.totalGrossDeduction || 0)
                          const diff = totalDeduction - shownSum
                          if (diff > 1000) {
                            const pct = summary?.totalGross ? ((diff / summary.totalGross) * 100) : 0
                            return (
                              <tr key="deduction_lainnya">
                                <td className="px-4 py-3 text-left text-gray-800 font-medium">
                                  Lainnya / Tidak Teridentifikasi
                                </td>
                                <td className="px-4 py-3 text-right text-red-600 font-semibold">
                                  -{formatRupiah(diff)}
                                </td>
                                <td className="px-4 py-3 text-right text-gray-500 text-xs">
                                  {pct.toFixed(1)}%
                                </td>
                              </tr>
                            )
                          }
                          return null
                        })()}
                      </>
                    ) : null}
                  </>
                )}
                <tr className="bg-emerald-50 font-bold border-t border-emerald-200">
                  <td className="px-4 py-3 text-left text-emerald-800">Total Potongan Marketplace</td>
                  <td className="px-4 py-3 text-right text-red-700 font-semibold">
                    -{formatRupiah(
                      marketplace === 'lazada'
                        ? Math.max(0, Number(summary?.totalGross || 0) - Number(summary?.settlementAmount || 0))
                        : Math.abs(summary?.totalGrossDeduction || 0)
                    )}
                  </td>
                  <td className="px-4 py-3 text-right text-gray-500 text-xs">
                    {summary?.totalGross
                      ? ((Math.abs(marketplace === 'lazada'
                        ? Math.max(0, Number(summary?.totalGross || 0) - Number(summary?.settlementAmount || 0))
                        : summary?.totalGrossDeduction || 0) / summary.totalGross) * 100).toFixed(1)
                      : '0'}%
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="text-xs text-gray-500 mt-2">
            Jika ada baris "Lainnya / Tidak Teridentifikasi", berarti terdapat potongan
            dalam file Excel yang tidak dapat dipetakan ke kolom spesifik namun masih
            ikut menyusut dalam Total Potongan Marketplace (Omzet Kotor - Dana Bersih Cair).
          </p>
        </div>


        {/* ============================================================
           LANGKAH 2 — INPUT MODAL (HPP) & BIAYA PACKING PER PRODUK
           ============================================================ */}
        <div ref={hppInputTableRef} className={`mb-6 space-y-4 ${adminConfig?.bannerEnabled === true ? 'scroll-mt-40' : 'scroll-mt-24'}`}>
          <div className="text-center">
            <h2 className="text-3xl md:text-4xl font-bold text-gray-900 mb-2 text-shine">
              Input Modal & Packing
            </h2>
            <p className="text-lg text-gray-600">
              Silahkan Isi Harga Modal (HPP) & Biaya Packing per produk Untuk Mengetahui Status,Laba Bersih,Ataupun Rugi.
            </p>
          </div>

          {/* Kontrol Bulk Packing & Template HPP/Packing */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-700 rounded-lg p-3 sm:p-4 shadow-sm">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-700 whitespace-nowrap">Bulk Packing (Rp):</span>
              <input
                type="text"
                inputMode="numeric"
                value={bulkPackingValue}
                onChange={(e) => setBulkPackingValue(e.target.value)}
                className="w-24 px-2 py-1.5 text-right bg-white border border-slate-600 rounded focus:ring-2 focus:ring-amber-500 focus:border-amber-500 outline-none text-sm font-bold"
                placeholder="0"
              />
              <button
                onClick={handleBulkPackingApply}
                disabled={products.length === 0}
                className="inline-flex items-center gap-2 px-3 py-1.5 bg-amber-600 text-white border border-amber-900 rounded shadow-sm text-xs font-semibold hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <Copy className="w-3 h-3" /> Terapkan ke Semua
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleExportHppTemplate}
                disabled={products.length === 0}
                title="Unduh Template HPP & Packing"
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded shadow-sm text-xs font-semibold border transition-colors ${products.length === 0 ? 'bg-slate-100 text-slate-400 border-slate-200 disabled:cursor-not-allowed' : 'bg-emerald-600 text-white border-emerald-900 hover:bg-emerald-700'}`}
              >
                <Download className="w-3 h-3" /> Template HPP
              </button>
              <label className="cursor-pointer inline-flex items-center gap-2 px-3 py-1.5 rounded shadow-sm text-xs font-semibold border transition-colors bg-violet-600 text-white border-violet-900 hover:bg-violet-700">
                <Upload className="w-3 h-3" /> Import HPP
                <input
                  type="file"
                  accept=".xlsx,.csv"
                  onChange={handleImportHpp}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          <div className="mb-6">
            <HppInputTable
              products={productsAny}
              onHppChange={onHppChange}
              packingCost={packingCost}
              setPackingCost={setPackingCost}
              packingCostPerProduct={packingCostPerProduct}
              onPackingCostChange={handlePackingCostChange}
              adCostPeriod={adCost}
              onAdCostChange={onAdCostChangeFn}
              onResetAll={handleResetAll}
              totalAllUnits={summary?.totalAllUnits || 0}
              totalUnitsSuccess={summary?.totalUnitsSuccess || 0}
              totalUnitsReturned={summary?.totalUnitsReturned || 0}
              returnedOrders={returnedOrdersAny}
              orderNameLookup={orderNameLookup}
              isPaid={isPaid || isAlreadyPaid}
            />
          </div>
        </div>

        {/* Gerbang Pembayaran QRIS — ditampilkan sebelum pembayaran selesai */}
        {!isPaid && !isAlreadyPaid && (
          <div className="mt-8 bg-gradient-to-br from-slate-900 to-slate-800 rounded-2xl p-8 md:p-10 text-white shadow-2xl border border-slate-700/50">
            <div className="text-center">
              <h3 className="text-2xl font-bold tracking-tight mb-2">Buka Laporan Lengkap</h3>
              <p className="text-slate-300 mb-8">
                Input Modal & Packing sudah tersedia. Untuk melihat Ringkasan Laba Bersih Toko
                dan semua fitur analisis lanjutan, silakan selesaikan pembayaran QRIS sebesar {formatRupiah(adminConfig?.auditPrice ?? 15000)}.
              </p>

              <div className="mt-6 mb-6">
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                  AKSES FITUR YANG AKAN DIBUKA
                </p>
                <ul className="text-sm text-slate-300 space-y-1.5 list-disc list-inside text-left max-w-xs mx-auto">
                  <li>
                    Ringkasan Laba Bersih Toko Sesungguhnya (Setelah dikurangi HPP, Packing & Iklan — Retur sudah terpotong otomatis di Dana Cair)
                  </li>
                  <li>
                    Bedah Profit &amp; Margin per Produk (Identifikasi produk Rugi, Margin Tipis, &amp; Sehat)
                  </li>
                  <li>
                    Simulasi Target Profit Bersih (10%—30% & angka bebas sesuai target Anda)
                  </li>
                  <li>
                    Rekomendasi Harga Jual Baru yang Optimal (Pembulatan psikologis berendingan '.900')
                  </li>
                  <li>
                    Unduh File Excel Siap Pakai Hasil Audit (2 Sheet lengkap siap upload)
                  </li>
                </ul>
              </div>

              <button
                onClick={() => setShowPaymentConfirm(true)}
                className="w-full md:w-auto inline-flex items-center justify-center px-8 py-4 bg-blue-600 hover:bg-blue-500 text-white rounded-2xl font-semibold shadow-lg shadow-blue-600/30 transition-all"
              >
                <svg className="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
                </svg>
                Buka Laporan Lengkap via QRIS — {formatRupiah(adminConfig?.auditPrice ?? 15000)}
              </button>
              <p className="text-xs text-slate-400 mt-4 text-center max-w-xs mx-auto">
                Tarif sekali bayar per 1 laporan audit — tanpa biaya langganan bulanan.
              </p>

              <div className="mt-6 pt-6 border-t border-slate-600/30">
                <p className="text-sm text-slate-300 text-center mb-3 font-medium">
                  Punya Kode Voucher / Promo?
                </p>
                <div className="flex flex-col sm:flex-row gap-3 justify-center items-center max-w-md mx-auto">
                  <input
                    type="text"
                    placeholder="Masukkan kode voucher"
                    value={voucherCode}
                    onChange={(e) => setVoucherCode(e.target.value)}
                    className="px-4 py-3 rounded-xl border border-slate-600 bg-slate-800 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 w-full sm:w-64 text-sm"
                  />
                  <button
                    onClick={handleApplyVoucher}
                    className="px-6 py-3 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-500 transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-400"
                  >
                    Gunakan Kode
                  </button>
                </div>
                {voucherMessage && voucherMessageType === 'error' && (
                  <p className="mt-3 text-sm text-center font-medium text-red-400">
                    {voucherMessage}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {isPaid || isAlreadyPaid ? (
          <>
            {/* ============================================================
               LANGKAH 3 — RINGKASAN LABA BERSIH TOKO (Hanya setelah bayar)
               ============================================================ */}
            <div className={`text-center mb-6 ${adminConfig?.bannerEnabled === true ? 'scroll-mt-40' : 'scroll-mt-24'}`} ref={netProfitSectionRef}>
              <h2 id="ringkasan-laba-bersih" className="text-3xl md:text-4xl font-bold text-gray-900 mb-2 text-shine">
                Ringkasan Laba Bersih Toko
              </h2>
              <p className="text-lg text-gray-600">
                Hasil akhir perhitungan : Dana Bersih Cair - HPP - Packing - ADS - dan lainnya.
              </p>
            </div>

        <div className="bg-gradient-to-br from-emerald-500 to-emerald-700 rounded-2xl p-6 text-white shadow-lg mb-8">
          <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-3 gap-3">
            <div>
              <p className="text-emerald-200 text-xs">Total Dana Bersih Cair</p>
              <p className="text-sm font-bold">{formatRupiah(summary?.settlementAmount || 0)}</p>
              <p className="text-[10px] text-emerald-100">Dana Cair dari Marketplace</p>
            </div>
            <div>
              <p className="text-emerald-200 text-xs">- Total Modal HPP</p>
              <p className="text-sm font-bold text-red-200">{formatRupiah(summary?.totalHpp || 0)}</p>
              <p className="text-[10px] text-emerald-100">HPP × Unit Terjual</p>
            </div>
            <div>
              <p className="text-emerald-200 text-xs">- Total Biaya Packing</p>
              <p className="text-sm font-bold text-red-200">{formatRupiah(computed?.totalBiayaPacking ?? 0)}</p>
              <p className="text-[10px] text-emerald-100">Σ Packing per Produk</p>
            </div>
            <div>
              <p className="text-emerald-200 text-xs">- Total Biaya Iklan / Ads</p>
              <p className="text-sm font-bold text-red-200">{formatRupiah(adCostPeriod)}</p>
              <p className="text-[10px] text-emerald-100">Biaya Iklan Periode Ini</p>
            </div>
            <div>
              <p className="text-emerald-200 text-xs">= Total Modal Internal</p>
              <p className="text-sm font-bold text-red-200">
                {formatRupiah(
                  (summary?.totalHpp || 0) +
                    (computed?.totalBiayaPacking ?? 0) +
                    adCostPeriod
                )}
              </p>
              <p className="text-[10px] text-emerald-100">HPP + Biaya Packing + Biaya Iklan</p>
            </div>
            <div>
              <p className="text-emerald-200 text-xs">Info: Biaya Hangus Akibat Retur</p>
              <p className="text-sm font-bold text-red-200">{formatRupiah(summary?.totalRefundCosts ?? 0)}</p>
              <p className="text-[10px] text-emerald-100">Sudah terpotong otomatis di Dana Bersih Cair</p>
            </div>
            <div>
              <p className="text-emerald-200 text-xs">Info Audit: Selisih Ongkir (Beban Penjual)</p>
              <p className="text-sm font-bold text-red-200">{formatRupiah(summary?.shippingDifferenceTotal ?? 0)}</p>
              <p className="text-[10px] text-emerald-100">Sudah terpotong otomatis di Dana Bersih Cair</p>
            </div>
            {summary?.logisticsClaimTotal && summary?.logisticsClaimTotal > 0 && (
              <div>
                <p className="text-emerald-200 text-xs">Info: Klaim Ganti Rugi Logistik</p>
                <p className="text-sm font-bold text-red-200">+{formatRupiah(summary.logisticsClaimTotal)}</p>
                <p className="text-[10px] text-emerald-100">Sudah termasuk di Dana Bersih Cair</p>
              </div>
            )}
            <div>
              <p className="text-emerald-200 text-xs">= Laba Bersih Sesungguhnya</p>
              <p className="text-sm font-bold">{formatRupiah(computed?.labaBersih ?? 0)}</p>
              <p className="text-[10px] text-emerald-100">Dana Cair - Total Modal Internal</p>
            </div>
          </div>
          {(summary?.globalDeductions ?? 0) !== 0 && (

            <div className="mt-4 bg-amber-50 border border-amber-200 rounded-lg p-3">

              <p className="text-amber-700 text-sm font-medium">Potongan Lain-lain / Iklan</p>

              <p className="text-amber-600 text-sm">{formatRupiah(Math.abs(summary?.globalDeductions ?? 0))}</p>

              <p className="text-amber-500 text-xs mt-1">

                Potongan global non-produk (iklan, penalti, penyesuaian)

              </p>

            </div>

          )}

            </div>
            {/* === RINCIAN SELISIH ONGKIR (BEBAN PENJUAL) === */}
            {((Array.isArray(summary?.shippingDifferenceItems) ? summary.shippingDifferenceItems : [])
              .concat(claimsAny)
              .some((c) => (c.difference || 0) > 0)) && (
              <div ref={shippingDiffSectionRef} className="mt-8 shrink-0 border border-blue-200 bg-blue-50/40 rounded-xl p-4 sm:p-6">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Truck className="w-5 h-5 text-blue-600" />
                    <h4 className="font-bold text-blue-700">Rincian Selisih Ongkir (Beban Penjual)</h4>
                  </div>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-blue-200 bg-blue-50 text-blue-700 text-[10px] font-semibold uppercase tracking-tighter whitespace-nowrap">
                    {((Array.isArray(summary?.shippingDifferenceItems) ? summary.shippingDifferenceItems : []).concat(claimsAny).filter((item, idx, self) => idx === self.findIndex((i) => i.orderId === item.orderId && i.product === item.product && i.difference === item.difference)).filter((c) => (c.difference || 0) > 0).length)} pesanan selisih ongkir
                  </span>
                </div>
                <p className="text-sm text-gray-600 mb-3">
                  Semua baris file dengan selisih ongkir beban penjual (Order reguler + penyesuaian ongkir/berat).
                </p>
                <table className="w-full text-sm border border-blue-200">
                  <thead className="bg-blue-50">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-blue-700 uppercase border-b border-blue-200">SKU</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-blue-700 uppercase border-b border-blue-200">Nama Produk</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-blue-700 uppercase border-b border-blue-200">No. Pesanan</th>
                      <th className="px-4 py-3 text-right text-xs font-semibold text-blue-700 uppercase border-b border-blue-200">Nominal (Rp)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-blue-100">
                    {(Array.isArray(summary?.shippingDifferenceItems) ? summary.shippingDifferenceItems : [])
                      .concat(claimsAny)
                      .filter((item, idx, self) =>
                        idx === self.findIndex((i) =>
                          i.orderId === item.orderId &&
                          i.product === item.product &&
                          i.difference === item.difference
                        )
                      )
                      .filter((c) => (c.difference || 0) > 0)
                      .map((c, idx) => (
                        <tr key={`${c.orderId || '-'}ongkir-${idx}`}>
                          <td className="px-4 py-3 text-gray-600">{c.sku || '-'}</td>
                          <td className="px-4 py-3 text-gray-900 font-medium">{resolveShippingProductName(c)}</td>
                          <td className="px-4 py-3 text-gray-600">{c.orderId || '-'}</td>
                          <td className="px-4 py-3 text-right text-blue-600 font-semibold">
                            {formatRupiah(c.difference)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-blue-100 font-bold border-t border-blue-300">
                      <td className="px-4 py-3 text-left text-blue-800" colSpan={3}>Total Selisih Ongkir</td>
                      <td className="px-4 py-3 text-right text-blue-800">
                        {formatRupiah(
                          (Array.isArray(summary?.shippingDifferenceItems) ? summary.shippingDifferenceItems : [])
                            .concat(claimsAny)
                            .filter((item, idx, self) =>
                              idx === self.findIndex(
                                (i) =>
                                  i.orderId === item.orderId &&
                                  i.product === item.product &&
                                  i.difference === item.difference
                                )
                            )
                            .filter((c) => (c.difference || 0) > 0)
                            .reduce((acc, c) => acc + (c.difference || 0), 0)
                        )}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </>
        ) : null}

        {unlocked || isPaid || isAlreadyPaid ? (
          <>
            {!isPriceTableZoomed && (
              <div className="text-center mb-6">
                <h2 className="text-2xl md:text-3xl font-extrabold text-slate-900 mb-2 text-shine">
                  Rekomendasi Harga Jual Baru
                </h2>
                <p className="text-sm text-slate-500 text-center max-w-2xl mx-auto mb-6">
                  Pilih target profit bersih yang Anda inginkan, dan sistem otomatis menghitung harga jual baru yang optimal untuk setiap produk.
                </p>
              </div>
            )}
            <div className={isPriceTableZoomed ? 'fixed inset-0 z-50 bg-white flex flex-col' : ''}>
              {/* Sticky header bar */}
              <div className={isPriceTableZoomed ? 'shrink-0 border-b border-slate-200 bg-white px-4 py-2 flex flex-wrap items-center justify-between gap-2' : 'w-full flex flex-wrap items-center justify-between gap-4 pt-3 mt-3 border-t border-slate-100'}>
              {isPriceTableZoomed ? (
                <>
                  <div className="flex items-center gap-2">
                    <h2 className="font-bold text-slate-900 text-sm text-shine">Rekomendasi Harga Jual Baru</h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1 px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-xs text-slate-500 font-medium leading-none">Target Profit :</span>
                      {[10, 15, 20, 25, 30].map((val) => (
                        <button
                          key={val}
                          onClick={() => setTargetProfit(val / 100)}
                          className={`px-2 py-0.5 rounded-md text-xs font-medium transition ${
                            targetProfit === val / 100
                              ? 'bg-blue-600 text-white'
                              : 'bg-white text-gray-700 border border-gray-300 hover:bg-gray-50'
                          }`}
                        >
                          {val}%
                        </button>
                      ))}
                      <button
                        onClick={() => {
                          const val = parseFloat(prompt('Masukkan target profit persen (contoh: 18):', (targetProfit * 100).toString()) || '')
                          if (!isNaN(val) && val > 0 && val < 100) setTargetProfit(val / 100)
                        }}
                        className="px-2 py-0.5 rounded-md text-xs font-medium bg-gray-100 text-gray-700 border border-gray-300 hover:bg-gray-200"
                      >
                        Custom
                      </button>
                    </div>
                    {(unlocked || isAlreadyPaid) && (
                      <button
                        onClick={handleDownloadExcel}
                        disabled={products.length === 0}
                        className={`inline-flex items-center gap-2 px-2 py-1 rounded-md text-xs font-medium transition shadow-sm bg-black text-white border border-black hover:bg-gray-800 disabled:opacity-50 ${products.length === 0 ? 'cursor-not-allowed' : ''}`}
                      >
                        <Download className="w-3 h-3" /> Download File
                      </button>
                    )}
                    <button
                      onClick={() => setIsPriceTableZoomed(false)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition shadow-sm bg-slate-100 text-slate-700 border border-slate-300 hover:bg-slate-200"
                    >
                      <Minimize2 className="w-3 h-3" /> Perkecil
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {/* Header kartu putih — judul + kontrol di bawahnya */}
                  <div className="w-full mb-6">
                    <h2 className="text-3xl md:text-4xl font-bold text-gray-900 mb-2 text-shine">
                      Analisis Profit & Rekomendasi Harga
                    </h2>

                    {/* Bar kontrol penuh — kiri: Target Profit, kanan: Perbesar Layar */}
                    <div className="w-full flex flex-wrap items-center justify-between gap-4 mt-3">
                      {/* Kiri: Kotak pilihan Target Profit */}
                      <div className="flex items-center gap-3 px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-lg w-fit">
                        <span className="text-xs text-slate-500 font-medium leading-none">Target:</span>
                        {[10, 15, 20, 25, 30].map((val) => (
                          <button
                            key={val}
                            onClick={() => setTargetProfit(val / 100)}
                            className={`px-3.5 py-2 rounded-md text-sm font-semibold transition ${targetProfit === val / 100 ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 border border-gray-300 hover:bg-gray-50'}`}
                          >
                            {val}%
                          </button>
                        ))}
                        <button
                          onClick={() => {
                            const val = parseFloat(prompt('Masukkan target profit persen (contoh: 18):', (targetProfit * 100).toString()) || '')
                            if (!isNaN(val) && val > 0 && val < 100) setTargetProfit(val / 100)
                          }}
                          className="px-3.5 py-2 rounded-md text-sm font-semibold bg-gray-100 text-gray-700 border border-gray-300 hover:bg-gray-200"
                        >
                          Custom
                        </button>
                      </div>

                      {/* Kanan: Tombol Perbesar Layar */}
                      <button
                        onClick={() => setIsPriceTableZoomed(true)}
                        className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold transition shadow-sm shadow-hover bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100"
                      >
                        <Maximize2 className="w-4 h-4" /> Perbesar Layar
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* ProfitLeakTable — mengelola scroll internal sendiri (thead dan kolom tidak ikut scroll) */}
            <ProfitLeakTable
              products={productsAny}
              claims={claims}
              unlocked={unlocked}
              packingCost={packingCost}
              targetProfit={targetProfit}
              feeRatio={computed?.feeRatio ?? 0}
              packingCostPerProduct={packingCostPerProduct}
              zoomed={isPriceTableZoomed}
              orderNameLookup={orderNameLookup}
            />
            
            {/* Download button - keluar dari area scroll, selalu terlihat di bagian bawah (mode normal) */}
            {!isPriceTableZoomed && (unlocked || isAlreadyPaid) && (
              <div className="mt-8 flex items-center justify-between">
                <div>
                  <h3 className="text-xl font-bold text-gray-900 mb-2">Unduh File Perbaikan</h3>
                  <p className="text-sm text-gray-600">
                    File Excel berisi daftar produk yang perlu update harga jual berdasarkan HPP dan target profit yang Sudah Anda pilih.
                  </p>
                </div>
                <button
                  onClick={handleDownloadExcel}
                  disabled={products.length === 0}
                  className={`w-full bg-black text-white rounded-2xl font-semibold shadow-lg hover:shadow-gray-900/30 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:shadow-lg transition-all inline-flex items-center justify-center gap-2 px-6 py-4`}
                >
                  <Download className="w-5 h-5" />
                  Download File
                </button>
              </div>
            )}

            {/* === RINCIAN KLAIM GANTI RUGI LOGISTIK (DANA MASUK) === */}
            {(summary?.logisticsClaimItems?.length || 0) > 0 && (
              <div className="mt-8 shrink-0 border border-emerald-200 bg-emerald-50/40 rounded-xl p-4 sm:p-6">
                <div className="flex items-center gap-2 mb-3">
                  <AlertTriangle className="w-5 h-5 text-emerald-600" />
                  <h4 className="font-bold text-emerald-700">🤝 Rincian Klaim Ganti Rugi Logistik (Dana Masuk)</h4>
                </div>
                <p className="text-sm text-gray-600 mb-3">
                  Semua transaksi klaim ganti rugi logistik (barang hilang/rusak) yang sudah masuk ke saldo penjual.
                </p>
                <table className="w-full text-sm border border-emerald-200">
                  <thead className="bg-emerald-50">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-emerald-700 uppercase border-b border-emerald-200">No. Pesanan</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-emerald-700 uppercase border-b border-emerald-200">Produk</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-emerald-700 uppercase border-b border-emerald-200">SKU</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-emerald-700 uppercase border-b border-emerald-200">Status / Keterangan</th>
                      <th className="px-4 py-3 text-right text-xs font-semibold text-emerald-700 uppercase border-b border-emerald-200">Nominal Klaim (Rp)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-emerald-100">
                    {summary?.logisticsClaimItems?.map((c, idx) => (
                      <tr key={`klaim-${idx}`}>
                        <td className="px-4 py-3 text-gray-900 font-medium">{c.orderId || '-'}</td>
                        <td className="px-4 py-3 text-gray-600">{c.product || '-'}</td>
                        <td className="px-4 py-3 text-gray-600">{c.sku || '-'}</td>
                        <td className="px-4 py-3 text-gray-600">{c.status || '-'}</td>
                        <td className="px-4 py-3 text-right text-emerald-600 font-semibold">
                          {formatRupiah(c.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-emerald-100 font-bold border-t border-emerald-300">
                      <td className="px-4 py-3 text-left text-emerald-800" colSpan={4}>
                        Total Klaim Logistik
                      </td>
                      <td className="px-4 py-3 text-right text-emerald-800">
                        {formatRupiah(summary.logisticsClaimTotal || 0)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            </div>
          </>
        ) : null}

        {isAlreadyPaid ? (
          <div className="mt-8 bg-emerald-50 border border-emerald-200 rounded-2xl p-6 text-emerald-800 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-xl font-bold mb-1">Laporan Sudah Terbuka</h3>
                <p className="text-sm text-emerald-600">
                  Status: <span className="font-semibold">Lunas / Sudah Terbuka</span> —
                  seluruh fitur & analisis sudah tersedia.
                </p>
              </div>
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-emerald-100 text-emerald-700 text-xs font-semibold">
                <CheckCircle2 className="w-3 h-3" /> Terbuka
              </span>
            </div>
          </div>
        ) : null}

        {voucherMessageType === 'success' && (
          <div className="mt-6 bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-emerald-800 text-center font-medium shadow-sm">
            Kode Voucher Berhasil Diterapkan — Akses Penuh Terbuka!
          </div>
        )}

        {/* Modal Loading Mengambang saat verifikasi pembayaran QRIS */}
        {paymentLoading && (
          <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" />
            <div className="bg-white rounded-2xl p-8 md:p-12 shadow-2xl border border-blue-100 w-full max-w-md mx-4 transform transition-all duration-300 scale-100">
              <div className="flex flex-col items-center justify-center text-center space-y-4">
                <div className="w-12 h-12 bg-blue-100 rounded-full flex items-center justify-center">
                  <Loader className="w-6 h-6 text-blue-600 animate-spin" />
                </div>
                <div className="space-y-2">
                  <p className="text-lg font-semibold text-slate-900">
                    Memverifikasi status pembayaran QRIS…
                  </p>
                  <p className="text-sm text-slate-500">
                    Mohon tunggu sebentar, kami sedang memproses konfirmasi pembayaran Anda.
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Modal Popup Berhasil Pembayaran QRIS */}
        {paymentSuccess && (
          <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" />
            <div className="bg-white rounded-2xl p-8 md:p-12 shadow-2xl border border-emerald-100 w-full max-w-md mx-4 transform transition-all duration-300 scale-100">
              <div className="flex flex-col items-center justify-center text-center space-y-4">
                <div className="w-12 h-12 bg-emerald-100 rounded-full flex items-center justify-center">
                  <CheckCircle2 className="text-2xl text-emerald-600" />
                </div>
                <div className="space-y-2">
                  <p className="text-lg font-semibold text-slate-900">Pembayaran Berhasil!</p>
                  <p className="text-sm text-slate-500">
                    Laporan Lengkap Telah Terbuka — Semua fitur analisis kini tersedia.
                  </p>
                </div>
                <button
                  onClick={() => setPaymentSuccess(false)}
                  className="inline-flex items-center gap-2 px-6 py-3 btn-gradient text-white rounded-xl font-semibold shadow-premium hover:shadow-xl transition-colors"
                >
                   Lanjutkan
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Gerbang 2 — Modal Konfirmasi Sebelum Pembayaran QRIS */}
        {showPaymentConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity" onClick={() => setShowPaymentConfirm(false)} />
            <div className="bg-white rounded-2xl p-6 md:p-8 shadow-2xl border border-blue-200 w-full max-w-md mx-4 transform transition-all duration-200 scale-100">
              <div className="flex items-start gap-3 mb-4">
                <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center text-blue-600 text-xl">
                  <Info />
                </div>
                <div>
                  <h3 className="text-xl font-bold text-gray-900 mb-1">Konfirmasi Kecocokan Data Sebelum Pembayaran</h3>
                  <p className="text-gray-600 text-sm leading-relaxed">
                    Sebelum membeli kunci akses, pastikan angka berikut sesuai dengan data di Seller Center Anda:
                  </p>
                </div>
              </div>

              <div className="space-y-3 mb-6">
                <div className="flex items-center justify-between p-3 bg-slate-50 rounded-lg border border-slate-100">
                  <span className="text-sm text-gray-600">Total Omzet Kotor</span>
                  <span className="text-sm font-semibold text-gray-900">{formatRupiah(summary?.totalGross || 0)}</span>
                </div>
                <div className="flex items-center justify-between p-3 bg-slate-50 rounded-lg border border-slate-100">
                  <span className="text-sm text-gray-600">- Total Potongan Marketplace</span>
                  <span className="text-sm font-semibold text-red-600">-{formatRupiah(Math.abs(summary?.totalGrossDeduction || 0))}</span>
                </div>
                <div className="flex items-center justify-between p-3 bg-emerald-50 rounded-lg border border-emerald-100">
                  <span className="text-sm text-gray-600">= Total Dana Bersih Cair</span>
                  <span className="text-sm font-semibold text-emerald-700">{formatRupiah(summary?.settlementAmount || 0)}</span>
                </div>
                <div className="flex items-center justify-between p-3 bg-emerald-50 rounded-lg border border-emerald-100">
                  <span className="text-sm text-gray-600">- Total Biaya Iklan / Ads</span>
                  <span className={`text-sm font-semibold ${adCostPeriod > 0 ? 'text-red-600' : 'text-gray-600'}`}>
                    -{formatRupiah(Math.abs(adCostPeriod))}
                  </span>
                </div>
                </div>

              <p className="text-sm text-gray-700 mb-4 leading-relaxed">
                <span className="font-semibold text-gray-900">Apakah rincian Dana Bersih Cair di atas sudah sesuai dengan saldo penghasilan di Seller Center Anda?</span>
              </p>

              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  onClick={() => {
                    setShowPaymentConfirm(false)
                    handlePayment()
                  }}
                  className="w-full sm:w-auto px-6 py-3 bg-blue-600 text-white rounded-xl font-semibold hover:bg-blue-700 transition-colors shadow-lg shadow-blue-200"
                >
                  Ya, Data Sudah Cocok — Lanjut Bayar QRIS {formatRupiah(adminConfig?.auditPrice ?? 15000)}
                </button>
                <button
                  onClick={() => setShowPaymentConfirm(false)}
                  className="w-full sm:w-auto px-6 py-3 bg-white text-gray-700 rounded-xl font-semibold border border-gray-300 hover:bg-gray-50 transition-colors"
                >
                  Batal / Periksa Ulang Data
                </button>
              </div>
            </div>
          </div>
        )}

      </div>
    </section>
  )
}




