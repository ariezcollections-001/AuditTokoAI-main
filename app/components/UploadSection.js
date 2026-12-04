// @ts-nocheck
'use client'

import { useState, useRef, useEffect } from 'react'
// Icons used by this component are implemented inline as SVG components so the
// file does not depend on the (unresolvable) `lucide-react` package. They accept
// `className`/`size`/`color` props like lucide icons and honor Tailwind
// `text-*` color utilities via stroke="currentColor".
/**
 * @param {{ className?: string, [key: string]: any }} props
 */
const FileSpreadsheet = ({ className, ...props }) => (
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
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <path d="M8 10h8M8 14h8M8 18h8M12 10v10M16 10v10" />
  </svg>
)

/**
 * @param {{ className?: string, [key: string]: any }} props
 */
const AlertCircle = ({ className, ...props }) => (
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
    <path d="M12 8v4M12 16h.01" />
  </svg>
)

/**
 * @param {{ className?: string, [key: string]: any }} props
 */
const RefreshCw = ({ className, ...props }) => (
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
    <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
    <path d="M21 12a9 9 0 0 1 9 9 9.75 9.75 0 0 1 6.74-2.74L21 16" />
    <path d="M16 21h-5v-5" />
  </svg>
)
import {
  parseExcelFile,
  smartMapHeaders,
  normalizeHeader,
  calculateAnalysis,
  detectMarketplace,
  parseHppFile,
  validateExcelFile,
  NON_EXCEL_WARNING_MESSAGE,
} from '../lib/analysis.cjs'

/**
 * @param {string} marketplace
 * @param {Function} onFileProcessed
 * @param {Function} onHppFileUpload
 * @param {string} detectedFormat
 * @param {Function} onRecordEvent
 */
export default function UploadSection({
  marketplace,
  onFileProcessed,
  onHppFileUpload,
  detectedFormat,
  onRecordEvent,
}) {
  const [dragActive, setDragActive] = useState(false)
  const [fileName, setFileName] = useState(null)
  const [error, setError] = useState(null)
  const [mappingInfo, setMappingInfo] = useState(null)

  // Reset semua state upload saat komponen mount/refresh agar tidak ada sisa state
  // yang menyebabkan tombol unggah tidak responsif pada klik pertama.
  useEffect(() => {
    setIsProcessing(false)
    setError(null)
    setFileName(null)
    setMappingInfo(null)
    setShowManualMapping(false)
    setUnmappedHeaders([])
    setManualMapping({})
    setPendingRecords(null)
    setPendingHeaders(null)
  }, [])
  // Fallback Manual Mapping state
  const [showManualMapping, setShowManualMapping] = useState(false)
  const [unmappedHeaders, setUnmappedHeaders] = useState([])
  const [manualMapping, setManualMapping] = useState({})
  const [pendingRecords, setPendingRecords] = useState(null)
  const [pendingHeaders, setPendingHeaders] = useState(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const fileInputRef = useRef(null)
  const yellowBoxRef = useRef(null)

  // Auto-scroll ke kotak kuning "Tentukan Kolom yang Belum Dikenali" saat muncul
  useEffect(() => {
    if (showManualMapping && yellowBoxRef.current) {
      yellowBoxRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [showManualMapping])

  const handleRetryUpload = () => {
    setError(null)
    setFileName(null)
    setMappingInfo(null)
    setShowManualMapping(false)
    setUnmappedHeaders([])
    setManualMapping({})
    setPendingRecords(null)
    setPendingHeaders(null)
    fileInputRef.current?.click()
  }

  const handleManualMappingChange = (header, fieldKey) => {
    setManualMapping((prev) => ({ ...prev, [header]: fieldKey }))
  }

  const handleConfirmManualMapping = async () => {
    if (!pendingRecords || !pendingHeaders) return
    // Gabungkan mapping otomatis dengan mapping manual
    const detectedMp = detectMarketplace(pendingHeaders || [])
    const effMp = detectedMp && detectedMp !== 'generic' ? detectedMp : marketplace
    const { mapping: autoMapping } = smartMapHeaders(pendingHeaders, effMp)
    const mergedMapping = { ...autoMapping }

    // Masukkan mapping manual ke dalam mergedMapping
    // manualMapping berisi { header: fieldKey }
    Object.entries(manualMapping).forEach(([header, fieldKey]) => {
      if (fieldKey && fieldKey.trim() !== '') {
        mergedMapping[fieldKey.trim()] = header
      }
    })

    // Verifikasi kolom wajib sudah terpilih setelah pemetaan manual.
    // Cek KEADAAN (existensi) kolom wajib di mergedMapping, bukan confidence
    // dari auto-mapping yang mungkin rendah untuk kolom marketplace asing.
    const missingRequired = []
    if (!mergedMapping.productPrice) missingRequired.push('Harga Jual / Omzet Kotor (productPrice)')
    if (!mergedMapping.settlementAmount) missingRequired.push('Total Dana Bersih Cair (settlementAmount)')

    if (missingRequired.length > 0) {
      setError(`Kolom wajib belum dipilih: ${missingRequired.join(', ')}. Silakan pilih di dropdown di atas.`)
      return
    }

    setMappingInfo({
      headers: pendingHeaders,
      mapping: mergedMapping,
      mappedCount: Object.keys(mergedMapping).length,
    })
    setShowManualMapping(false)
    setUnmappedHeaders([])
    setManualMapping({})
    setPendingRecords(null)
    setPendingHeaders(null)
    
    // Catat kolom yang tidak dikenali ke admin analytics
    if (onRecordEvent) {
      const unmapped = pendingHeaders.filter(h => !Object.values(mergedMapping).includes(h))
      if (unmapped.length > 0) {
        onRecordEvent('unrecognizedColumns', { headers: unmapped, fileName: fileName || 'file' })
      }
    }
    
    await onFileProcessed(pendingRecords, mergedMapping, pendingHeaders, fileName || 'file', {})
  }

  const handleSkipManualMapping = async () => {
    if (!pendingRecords || !pendingHeaders) return
    const detectedMp = detectMarketplace(pendingHeaders || [])
    const effMp = detectedMp && detectedMp !== 'generic' ? detectedMp : marketplace
    const { mapping: autoMapping } = smartMapHeaders(pendingHeaders, effMp)

    // Validasi kolom wajib sebelum boleh melewati (skip) manual mapping
    const missingRequired = []
    if (!autoMapping.productPrice) missingRequired.push('Harga Jual / Omzet Kotor (productPrice)')
    if (!autoMapping.settlementAmount) missingRequired.push('Total Dana Bersih Cair (settlementAmount)')

    if (missingRequired.length > 0) {
      setError(`Kolom wajib belum terdeteksi otomatis: ${missingRequired.join(', ')}. Silakan pilih kolom di dropdown di atas sebelum melanjutkan.`)
      return
    }

    setMappingInfo({
      headers: pendingHeaders,
      mapping: autoMapping,
      mappedCount: Object.keys(autoMapping).length,
    })
    setShowManualMapping(false)
    setUnmappedHeaders([])
    setManualMapping({})
    setPendingRecords(null)
    setPendingHeaders(null)
    await onFileProcessed(pendingRecords, autoMapping, pendingHeaders, fileName || 'file', {})
  }

  const handleFile = async (e) => {
    // Baca file terlebih dahulu sebelum nilai input direset
    const file = e.target.files[0]
    if (!file) return
    // Reset nilai input setelah file terbaca agar onChange selalu terpicu
    // meskipun pengguna memilih file yang sama dengan sebelumnya. Tanpa reset
    // ini, memilih file dengan nama yang sama tidak memicu onChange dan tampak
    // seperti upload gagal di halaman beranda.
    e.target.value = ''
    setIsProcessing(true)
    setError(null)
    await processFile(file)
    setIsProcessing(false)
  }

  const handleDrop = async (e) => {
    e.preventDefault()
    setDragActive(false)
    setIsProcessing(true)
    setError(null)
    const file = e.dataTransfer.files[0]
    if (file) {
      await processFile(file)
      setIsProcessing(false)
    } else {
      setIsProcessing(false)
    }
  }

  const handleDragOver = (e) => {
    e.preventDefault()
    setDragActive(true)
  }

  const handleDragLeave = () => {
    setDragActive(false)
  }

  const processFile = async (file) => {
    const validation = validateExcelFile(file)
    if (!validation.valid) {
      setError(validation.errorMessage)
      return
    }
    setError(null)
    setFileName(file.name)
    setMappingInfo(null)

    // Hoist ke luar try agar catch block dapat mengaksesnya saat zero-safety
    // dari page.js memicu manual mapping.
    let headers, records
    let isKnownMarketplace = false
    let skipManualMapping = false

    try {
      const parsed = await parseExcelFile(file)
      headers = parsed.headers
      records = parsed.records
      
      // Pastikan headers tidak undefined sebelum diproses
      if (!headers || headers.length === 0) {
        setError(NON_EXCEL_WARNING_MESSAGE)
        setIsProcessing(false)
        setFileName(null)
        return
      }
      
      // === Deteksi platform dari header file (auto-detect marketplace) ===
      // Untuk Blibli dan marketplace lainnya, gunakan hasil deteksi alih-alih
      // prop marketplace ('auto') agar kolom Blibli langsung ter-alias dengan benar.
      const detectedMarketplace = detectMarketplace(headers || [])
      let effectiveMarketplace =
        detectedMarketplace && detectedMarketplace !== 'generic'
          ? detectedMarketplace
          : marketplace

      // Untuk marketplace yang dikenal (bukan generic/auto), lewati dialog
      // mapping manual — native parser yang sesuai akan menangani analisis.
      isKnownMarketplace =
        effectiveMarketplace !== 'generic' && effectiveMarketplace !== 'auto'

      // === Deteksi tipe file Shopee: Income.released atau Order.all ====
      // Periksa header dan 10 baris pertama untuk deteksi yang handal
      skipManualMapping = isKnownMarketplace
      const headerTexts = headers.map(h => String(h || '').toLowerCase())
      const rowTexts = (records || []).slice(0, 10).flatMap(r => Object.values(r || {}).map(v => String(v || '').toLowerCase()))
      const allTexts = [...headerTexts, ...rowTexts]

      const hasSalesReportPhrase = allTexts.some(t => t.includes('laporan penghasilan penjual'))
      const hasOrderNo = allTexts.some(t => t.includes('no. pesanan') || t.includes('no pesanan') || t.includes('order no'))
      const hasTotalIncome = allTexts.some(t => t.includes('total penghasilan') || t.includes('total income'))
      const hasOrderAllKeys = allTexts.some(t => t.includes('status pesanan') || t.includes('opsi pengiriman') || t.includes('no. resi'))

      if (hasSalesReportPhrase || (hasOrderNo && hasTotalIncome)) {
        // File Income.released Shopee terdeteksi - lanjutkan analisis otomatis
        // tidak perlu dialog mapping manual meskipun kolom Nama Produk tidak ada
        effectiveMarketplace = 'shopee'
        skipManualMapping = true
      } else if (hasOrderAllKeys && !hasTotalIncome) {
        setError('File yang Anda unggah adalah Laporan Pesanan (Order.all) yang tidak memuat rincian potongan biaya & dana cair Shopee. Silakan unduh file dari menu Shopee Seller Center: Keuangan -> Penghasilan Saya -> Sudah Dilepas (Income.released).')
        setIsProcessing(false)
        setFileName(null)
        return
      }

      const { mapping, requiredColumnConfidence } = smartMapHeaders(
        headers,
        effectiveMarketplace
      )

      // === Strict Confidence Check: kolom wajib (productPrice & settlementAmount) ===
      // Jika skor keyakinan untuk Omzet Kotor atau Dana Bersih Cair di bawah 80,
      // artinya nama kolom asing dari marketplace yang tidak dikenali. Jangan tebak
      // kolom acak—picu Fallback Manual Mapping agar pengguna memilih kolom yang benar.
      const requiredConfidenceBelowThreshold =
        (requiredColumnConfidence.productPrice !== undefined && requiredColumnConfidence.productPrice < 80) ||
        (requiredColumnConfidence.settlementAmount !== undefined && requiredColumnConfidence.settlementAmount < 80)

      // === Zero-Safety Trigger: untuk platform yang terdeteksi (bukan generic/auto),
      // langsung lanjutkan analisis karena dispatchParseReport di page.js akan
      // menggunakan native parser yang tepat (nativeParseBlibli untuk Blibli).
      // Hanya jalankan calculateAnalysis untuk marketplace 'generic' atau 'auto'.
      let totalGross = 0
      let settlementAmount = 0

      if (records.length > 0 && !isKnownMarketplace) {
        const { summary } = calculateAnalysis(
          records,
          mapping,
          {},
          effectiveMarketplace
        )
        totalGross = summary.totalGross || 0
        settlementAmount = summary.settlementAmount || 0
      }
      if (
        records.length > 0 &&
        !isKnownMarketplace &&
        !skipManualMapping &&
        (requiredConfidenceBelowThreshold ||
          totalGross <= 0 ||
          settlementAmount <= 0)
      ) {
        setPendingRecords(records)
        setPendingHeaders(headers)
        // Semua header tersedia agar pengguna dapat memilih ulang semua kolom
        setUnmappedHeaders(headers)
        setManualMapping({})
        setShowManualMapping(true)
        setError(null)
        return
      }

      // Deteksi kolom yang belum ter-alias (tidak muncul di nilai mapping).
      // Kolom non-utama yang belum dikenali diabaikan — kotak kuning HANYA muncul
      // jika kolom wajib (Omzet Kotor / Dana Bersih Cair) confidence < 80 atau nilainya <= 0.
      const mappedColumnNames = new Set(
        Object.values(mapping).map((h) => normalizeHeader(h))
      )
      const unmappedHeaders = headers.filter(
        (h) => !mappedColumnNames.has(normalizeHeader(h))
      )

      setMappingInfo({ headers, mapping, mappedCount: Object.keys(mapping).length })
      
      // Catat event upload ke admin analytics
      if (onRecordEvent) {
        onRecordEvent('uploads', { fileName: file.name, headers: headers.length })
      }
      
      await onFileProcessed(records, mapping, headers, file.name, requiredColumnConfidence, effectiveMarketplace)
    } catch (err) {
      // Jika page.js melempar sinyal zero-safety (total omzet/dana cair nol),
      // tampilkan kotak kuning Fallback Manual Mapping alih-alih dialog error.
      if (err.message === 'ZERO_SAFETY_TRIGGERED' && records && records.length > 0) {
        // Untuk marketplace yang dikenal (Shopee, TikTok, Tokopedia, Lazada, Blibli)
        // atau jika skipManualMapping already true, jangan tampilkan dialog mapping
        // manual — native parser yang sesuai akan menangani analisis meski nilai nol.
        if (isKnownMarketplace || skipManualMapping) {
          setIsProcessing(false)
          setError('Format file tidak dikenali atau data laporan kosong. Pastikan file laporan dari Seller Center yang benar dan belum diedit manual.')
          return
        }
        setPendingRecords(records)
        setPendingHeaders(headers)
        // Semua header tersedia agar pengguna dapat memilih ulang semua kolom
        setUnmappedHeaders(headers)
        setManualMapping({})
        setShowManualMapping(true)
        setError(null)
        setIsProcessing(false)
        return
      }
      setError(err.message || NON_EXCEL_WARNING_MESSAGE)
      setIsProcessing(false)
    }
  }

  // Hitung apakah tombol "Lewati" boleh ditekan: kolom wajib (productPrice & settlementAmount)
  // harus sudah terpetakan oleh auto-mapping, agar hasil audit tidak Rp 0.
  // pendingHeaders masih null sebelum ada file yang diunggah, jadi jaga-jaga dulu
  // agar smartMapHeaders (yang memanggil .map pada header) tidak melempar error.
  let canSkipManual = false
  if (pendingHeaders) {
    const detectedMpSkip = detectMarketplace(pendingHeaders || [])
    const effMpSkip = detectedMpSkip && detectedMpSkip !== 'generic' ? detectedMpSkip : marketplace
    const { mapping: autoMappingForSkip } = smartMapHeaders(pendingHeaders, effMpSkip)
    canSkipManual = !!autoMappingForSkip.productPrice && !!autoMappingForSkip.settlementAmount
  }

  return (
    <section id="mulai-analisis" className="py-4 md:py-6 bg-white">
      {/* Modal Peringatan Gagal Upload */}
      {error && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" />
          <div className="bg-white rounded-2xl p-8 md:p-12 shadow-2xl border border-amber-100 w-full max-w-md mx-4 transform transition-all duration-300 scale-100">
            <div className="flex flex-col items-center justify-center text-center space-y-4">
              <div className="w-12 h-12 bg-amber-100 rounded-full flex items-center justify-center">
                <AlertCircle className="w-6 h-6 text-amber-600" />
              </div>
              <div className="space-y-2">
                <p className="text-lg font-semibold text-slate-900">Gagal Membaca File</p>
                <p className="text-sm text-slate-500 text-center leading-relaxed">
                  {error}
                </p>
              </div>
              <button
                onClick={handleRetryUpload}
                className="inline-flex items-center gap-2 px-6 py-3 btn-gradient text-white rounded-xl font-semibold shadow-premium hover:shadow-xl transition-colors"
              >
                <RefreshCw className="w-4 h-4" /> Upload Ulang File
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-8">
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 mb-2">
            Mulai Analisis Sekarang
          </h2>
          <p className="text-sm text-slate-500 max-w-xl mx-auto">
            Unggah laporan penjualan marketplace dan dapatkan analisis profit
            yang akurat dalam hitungan detik. Tidak perlu daftar akun.
          </p>
        </div>

        {error && (
          <div className="mb-8 p-5 bg-amber-50 border border-amber-100 rounded-2xl text-amber-800 text-sm flex items-center gap-4 shadow-sm">
            <span className="w-6 h-6 text-amber-600">⚠</span>
            <span>{error}</span>
          </div>
        )}

        {/* Single centered upload card */}
        <div className="max-w-2xl mx-auto">
          <div
            className={`border-2 border-dashed rounded-3xl py-6 px-6 text-center transition-all duration-300 shadow-sm bg-slate-50 ${dragActive ? 'border-emerald-500 shadow-md' : 'border-slate-200 hover:border-emerald-400 hover:bg-slate-50/50'}`}
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
          >
            <div className="flex items-center justify-center gap-3 mb-4">
              <FileSpreadsheet className="w-7 h-7 text-slate-400" />
              <span className="text-base font-medium text-slate-600">
                Seret &amp; lepas file di sini
              </span>
            </div>
            <p className="text-sm text-slate-500 mb-8 max-w-sm mx-auto">
              Format yang didukung: .xlsx dan .csv dari Seller Center
              Shopee, TikTok Shop, Tokopedia, Lazada, atau Bukalapak.
            </p>

            <div className="relative flex flex-col sm:flex-row gap-4 justify-center">
              <label
                className="group inline-flex items-center gap-3 px-7 py-4 btn-gradient text-white rounded-2xl font-semibold shadow-premium hover:shadow-xl cursor-pointer min-w-[240px] justify-center"
                onClick={() => fileInputRef.current?.click()}
              >
                <FileSpreadsheet className="w-5 h-5 group-hover:scale-110 transition-transform" />
                {isProcessing ? 'Membaca & menganalisis file...' : 'Pilih File Excel/CSV'}
                <input
                  ref={fileInputRef}
                  id="uploadFileInput"
                  type="file"
                  accept=".xlsx,.csv"
                  className="file-input-hidden"
                  onChange={handleFile}
                />
              </label>
              {isProcessing && (
                <span className="text-xs text-slate-500 mt-2 flex justify-center w-full">
                  Membaca & menganalisis file…
                </span>
              )}
            </div>

            {fileName && (
              <div className="mt-8 flex items-center gap-2 justify-center text-sm text-emerald-700 font-medium bg-emerald-50/50 px-4 py-3 rounded-xl inline-block border border-emerald-100">
                <span className="w-5 h-5 text-emerald-600">✓</span>
                {fileName} siap dianalisis
              </div>
            )}

            {detectedFormat && (
              <div className="mt-6 flex justify-center">
                <span className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-50 text-emerald-700 border border-emerald-100 rounded-xl text-xs font-semibold shadow-sm">
                  ✓ Format Laporan Terdeteksi Otomatis: {detectedFormat}
                </span>
              </div>
            )}

            {mappingInfo && (
              <div className="mt-6 p-4 bg-slate-50 rounded-2xl text-left text-xs text-slate-600 border border-slate-100 shadow-sm">
                <p className="font-semibold mb-1.5 flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                  Kolom yang dikenali otomatis
                </p>
                <p className="text-sm font-medium text-slate-900">
                  {mappingInfo.mappedCount} dari {mappingInfo.headers.length} kolom
                </p>
              </div>
            )}

            {/* Fallback Manual Mapping — tampilkan saat ada kolom yang belum terdeteksi */}
            {showManualMapping && (
              <div ref={yellowBoxRef} className="mt-6 p-5 bg-amber-50 border border-amber-200 rounded-2xl shadow-sm">
                <div className="flex items-start gap-3 mb-4">
                  <span className="w-5 h-5 text-amber-600 flex-shrink-0">⚙️</span>
                  <div>
                    <p className="font-bold text-amber-900 text-sm">Tentukan Kolom yang Belum Dikenali</p>
                    <p className="text-amber-700 text-xs mt-1 leading-relaxed">
                      Beberapa kolom dalam file Anda belum dikenali otomatis. Silakan pilih fungsi setiap kolom
                      di bawah ini agar analisis profit akurat. Kolom yang tidak dipilih akan diabaikan.
                    </p>
                  </div>
                </div>
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {unmappedHeaders.map((header) => (
                    <div key={header} className="flex items-center justify-between p-2 bg-white rounded-lg border border-slate-200">
                      <span className="text-sm text-slate-700 truncate max-w-[200px]">{header}</span>
                      <select
                        value={manualMapping[header] || ''}
                        onChange={(e) => handleManualMappingChange(header, e.target.value)}
                        className="text-xs bg-white border border-slate-300 rounded px-2 py-1 focus:ring-2 focus:ring-amber-500 outline-none"
                      >
                        <option value="">— Pilih fungsi —</option>
                        <option value="orderId">No. Pesanan / Order ID</option>
                        <option value="productName">Nama Produk</option>
                        <option value="sku">SKU / Kode Produk</option>
                        <option value="settlementAmount">Total Penghasilan / Dana Cair</option>
                        <option value="productPrice">Harga Jual Produk</option>
                        <option value="quantity">Jumlah Terjual / Qty</option>
                        <option value="shippingFee">Ongkir / Biaya Kirim</option>
                        <option value="platformCommission">Biaya Administrasi / Komisi Platform</option>
                        <option value="refund">Pengembalian Dana / Refund</option>
                        <option value="voucher">Potongan Voucher</option>
                        <option value="discount">Diskon</option>
                        <option value="adsFee">Biaya Iklan / Ads</option>
                        <option value="shippingDifference">Selisih Ongkir</option>
                        <option value="tax">Pajak (PPN/PPh)</option>
                        <option value="otherFee">Biaya Lainnya</option>
                      </select>
                    </div>
                  ))}
                </div>
                <div className="mt-4 flex items-center justify-between gap-3">
                  <button
                    onClick={handleSkipManualMapping}
                    disabled={!canSkipManual}
                    className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      !canSkipManual
                        ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                        : 'bg-white text-slate-600 border border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    Lewati (gunakan otomatis saja)
                    {!canSkipManual && (
                      <span className="ml-2 text-xs text-slate-400" title="Kolom Harga Jual dan Total Dana Cair wajib terpilih">⚠</span>
                    )}
                  </button>
                  <button
                    onClick={handleConfirmManualMapping}
                    disabled={!pendingRecords}
                    className="flex-1 px-4 py-2 btn-gradient text-white rounded-lg font-semibold shadow-premium hover:shadow-xl transition-colors disabled:opacity-50"
                  >
                    Simpan & Lanjut Analisis
                  </button>
                </div>
              </div>
            )}

            {/* Gerbang 1 — Jaminan Transparansi 100% Gratis Cek Awal */}
            <div className="mt-6 p-5 bg-blue-50 border border-blue-200 rounded-2xl shadow-sm">
              <div className="flex items-start gap-3 mb-2">
                <span className="w-5 h-5 text-blue-600 flex-shrink-0">🔍</span>
                <div>
                  <p className="font-bold text-blue-900 text-sm">Jaminan Transparansi 100% Gratis Cek Awal:</p>
                  <p className="text-blue-700 text-xs mt-1 leading-relaxed">
                    Unggah laporan penjualan Anda secara gratis. Cocokkan terlebih dahulu angka Total Omzet,
                    Potongan Biaya, dan Dana Bersih Cair dengan mutasi saldo toko Anda. Anda hanya perlu
                    membayar <span className="font-semibold">Rp 15.000</span> jika data awal terbukti akurat
                    dan Anda ingin membuka rincian harga jual baru anti-rugi serta download file Excel yg sudah Update harga sesuai target profit yg anda inginkan.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* 3 lencana keandalan */}
          <div className="mt-8 flex items-center justify-center gap-4 text-sm text-slate-500 border-t border-slate-200 pt-6">
            <span>✓ Tanpa Daftar Akun</span>
            <span className="w-px h-px bg-slate-300 mx-1" />
            <span>✓ Privasi 100% Aman</span>
            <span className="w-px h-px bg-slate-300 mx-1" />
            <span>✓ Multi-Marketplace</span>
          </div>
        </div>
      </div>
    </section>
  )
}