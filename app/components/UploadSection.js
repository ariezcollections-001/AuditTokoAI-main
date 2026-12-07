// @ts-nocheck
'use client'

import { useState, useRef, useEffect } from 'react'
// Icons used by this component are implemented inline as SVG components so the
// file does not depend on the (unresolvable) `lucide-react` package. They accept
// `className`/`size`/`color` props like lucide icons and honor Tailwind
// `text-*` color utilities via stroke="currentColor".
/** @param {{ className?: string, [key: string]: any }} props */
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

/** @param {{ className?: string, [key: string]: any }} props */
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
  const [uploadedFiles, setUploadedFiles] = useState([]) // [{ name, role, status, mapping, headers, records }]
  const [error, setError] = useState(null)
  const [mappingInfo, setMappingInfo] = useState(null)
  const [processingQueue, setProcessingQueue] = useState([]) // daftar file yang belum diproses

  // Reset semua state upload saat komponen mount/refresh agar tidak ada sisa state
  // yang menyebabkan tombol unggah tidak responsif pada klik pertama.
  useEffect(() => {
    setIsProcessing(false)
    setError(null)
    setFileName(null)
    setUploadedFiles([])
    setProcessingQueue([])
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
  const [downloadGuideModalOpen, setDownloadGuideModalOpen] = useState(false)

  // Auto-scroll ke kotak kuning "Tentukan Kolom yang Belum Dikenali" saat muncul
  useEffect(() => {
    if (showManualMapping && yellowBoxRef.current) {
      yellowBoxRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [showManualMapping])

  const handleRetryUpload = () => {
    setError(null)
    setFileName(null)
    setUploadedFiles([])
    setProcessingQueue([])
    setMappingInfo(null)
    setShowManualMapping(false)
    setUnmappedHeaders([])
    setManualMapping({})
    setPendingRecords(null)
    setPendingHeaders(null)
    fileInputRef.current?.click()
  }

  /**
   * Klasifikasi peran file: 'SETTLEMENT' (laporan keuangan/penghasilan) atau
   * 'ORDER' (laporan pesanan). Deteksi 100% dinamis dari header + isi baris,
   * tanpa hardcode nomor baris atau indeks kolom.
   * @param {string[]} headers
   * @param {Array} records
   * @returns {'SETTLEMENT' | 'ORDER' | 'UNKNOWN'}
   */
  function classifyFileRole(headers, records) {
    const headerTexts = (headers || []).map(h => String(h || '').toLowerCase())
    const rowTexts = (records || []).slice(0, 10).flatMap(r =>
      Object.values(r || {}).map(v => String(v || '').toLowerCase())
    )
    const allTexts = [...headerTexts, ...rowTexts]

    // Indikator file SETTLEMENT / Income: ada total penghasilan, total settlement, dana cair
    const hasSettlementKeywords = allTexts.some(t =>
      t.includes('total penghasilan') ||
      t.includes('total income') ||
      t.includes('total settlement') ||
      t.includes('dana cair') ||
      t.includes('dana diterima') ||
      t.includes('payout') ||
      t.includes('laporan penghasilan penjual')
    )
    // Indikator file ORDER: ada status pesanan, no resi, opsi pengiriman, no pesanan, nama produk, sku, tanpa total penghasilan
    const hasOrderKeywords = allTexts.some(t =>
      t.includes('status pesanan') ||
      t.includes('opsi pengiriman') ||
      t.includes('no. resi') ||
      t.includes('nomor resi') ||
      t.includes('no resi') ||
      t.includes('no. pesanan') ||
      t.includes('no pesanan') ||
      t.includes('order id') ||
      t.includes('order number') ||
      t.includes('order no') ||
      t.includes('nama produk') ||
      t.includes('product name') ||
      t.includes('sku') ||
      t.includes('seller sku') ||
      t.includes('quantity') ||
      t.includes('sku id')
    )

    if (hasSettlementKeywords && !hasOrderKeywords) return 'SETTLEMENT'
    if (hasOrderKeywords && !hasSettlementKeywords) return 'ORDER'
    if (hasSettlementKeywords && hasOrderKeywords) return 'SETTLEMENT' // prioritas keuangan
    return 'UNKNOWN'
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
    
    await onFileProcessed(
      pendingRecords,
      mergedMapping,
      pendingHeaders,
      fileName || 'file',
      {},
      marketplace,
      uploadedFiles
    )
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
    await onFileProcessed(
      pendingRecords,
      autoMapping,
      pendingHeaders,
      fileName || 'file',
      {},
      marketplace,
      uploadedFiles
    )
  }

  const handleFile = async (e) => {
    const files = Array.from(e.target.files || [])
    if (files.length === 0) return
    e.target.value = ''
    setIsProcessing(true)
    setError(null)
    setUploadedFiles([])
    await processAllFilesInQueue(files)
    setIsProcessing(false)
  }

  const handleDrop = async (e) => {
    e.preventDefault()
    setDragActive(false)
    setIsProcessing(true)
    setError(null)
    const files = Array.from(e.dataTransfer.files || [])
    if (files.length > 0) {
      setUploadedFiles([])
      await processAllFilesInQueue(files)
    }
    setIsProcessing(false)
  }

  /**
   * Proses semua file dalam antrian: validasi, parsing, klasifikasi,
   * lalu simpan ke uploadedFiles. Setelah semua selesai, panggil onFileProcessed
   * sekali dengan file SETTLEMENT utama dan daftar semua file untuk auto-merge.
   */
  const processAllFilesInQueue = async (files = []) => {
    const queue = files.length > 0 ? files : [...processingQueue]
    if (queue.length === 0) return

    // Akumulasi hasil secara lokal agar tidak tergantung state yang belum render (stale closure)
    const results = []

    for (const file of queue) {
      const validation = validateExcelFile(file)
      if (!validation.valid) {
        setError(validation.errorMessage)
        continue
      }

      setError(null)
      setFileName(file.name)

      let headers, records
      try {
        const parsed = await parseExcelFile(file)
        headers = parsed.headers
        records = parsed.records

        // === Tangani baris deskripsi kolom (TikTok Shop All Orders) ===
        // Beberapa file ekspor TikTok Shop memiliki baris ke-2 yang berisi teks
        // deskripsi kolom (bukan data transaksi). Jika baris tersebut masuk ke
        // records, ia akan dianggap sebagai satu "pesanan" palsu dan dapat
        // mengganggu deteksi serta pembangunan orderProductMap.
        // Hapus baris yang nilainya pada kolom pertama terlihat sebagai deskripsi
        // panjang (bukan ID pesanan atau angka).
        if (records && records.length > 0) {
          const firstCol = headers[0] || ''
          const beforeLen = records.length
          records = records.filter((row) => {
            const val = String(row[firstCol] || '').trim()
            if (!val) return false
            // Jika nilai kolom pertama lebih dari 40 karakter dan mengandung spasi,
            // kemungkinan besar ini teks deskripsi bukan ID pesanan.
            if (val.length > 40 && /\s/.test(val)) return false
            // Jika nilai kolom pertama mirip deskripsi (mengandung kata deskriptif)
            const descKeywords = ['description', 'keterangan', 'penjelasan', 'informasi', 'detail', 'column']
            const vLower = val.toLowerCase()
            if (descKeywords.some(kw => vLower.includes(kw)) && val.length > 15) return false
            return true
          })
          if (records.length < beforeLen) {
            console.log(`[TIKTOK DESC FILTER] ${file.name}: removed ${beforeLen - records.length} description row(s), remaining ${records.length}`)
          }
        }

        // Fallback: jika records kosong tapi adjustmentRows ada, berarti sheet Order Details
        // tidak terdeteksi sebagai transaksi utama. Gunakan adjustmentRows sebagai catatan.
        if ((!records || records.length === 0) && parsed.adjustmentRows && parsed.adjustmentRows.length > 0) {
          console.warn(`[TIKTOK WARN] ${file.name}: records kosong, adjustmentRows=${parsed.adjustmentRows.length}. Sheet Order Details mungkin terlewat oleh findHeaderRow.`)
        }

        if (!headers || headers.length === 0) {
          setError(NON_EXCEL_WARNING_MESSAGE)
          continue
        }

        const role = classifyFileRole(headers, records)
        const statusLabel =
          role === 'SETTLEMENT' ? 'File Keuangan Terdeteksi' :
          role === 'ORDER' ? 'File Pesanan Terdeteksi' :
          'Peran File Tidak Diketahui'

        // Deteksi marketplace dan mapping untuk setiap file
        const detectedMarketplace = detectMarketplace(headers || [])
        let effectiveMarketplace =
          detectedMarketplace && detectedMarketplace !== 'generic'
            ? detectedMarketplace
            : marketplace

        // Deteksi tipe file Shopee
        const headerTexts = headers.map(h => String(h || '').toLowerCase())
        const rowTexts = (records || []).slice(0, 10).flatMap(r =>
          Object.values(r || {}).map(v => String(v || '').toLowerCase())
        )
        const allTexts = [...headerTexts, ...rowTexts]

        const hasSalesReportPhrase = allTexts.some(t => t.includes('laporan penghasilan penjual'))
        const hasOrderNo = allTexts.some(t => t.includes('no. pesanan') || t.includes('no pesanan') || t.includes('order no'))
        const hasTotalIncome = allTexts.some(t => t.includes('total penghasilan') || t.includes('total income'))

        if (hasSalesReportPhrase || (hasOrderNo && hasTotalIncome)) {
          effectiveMarketplace = 'shopee'
        }

        // === Deteksi TikTok Shop ORDER (All Orders) ===
        // File pesanan TikTok Shop (TikTokShop_All_Orders) memiliki header:
        // Order ID, Product Name, Variation, Seller SKU, Quantity, dan 52 kolom lainnya.
        // detectMarketplace hanya mencakup kolom settlement TikTok, bukan kolom order,
        // sehingga file ini sering deteksi 'generic'. Tambahkan deteksi lintas marketplace
        // berdasarkan pola header order TikTok Shop yang umum.
        if (effectiveMarketplace === 'auto' || effectiveMarketplace === 'generic') {
          const tiktokOrderHeaderPatterns = [
            'order id', 'order number', 'order sn',
            'product name', 'item name', 'product title',
            'seller sku', 'sku',
            'quantity', 'qty', 'item quantity', 'sku quantity'
          ]
          const tiktokOrderHits = headerTexts.filter(ht =>
            tiktokOrderHeaderPatterns.some(p => ht.includes(p) || p.includes(ht))
          ).length
          // Jika minimal 4 pola header order TikTok cocok, deteksi sebagai tiktok ORDER
          if (tiktokOrderHits >= 4) {
            effectiveMarketplace = 'tiktok'
          }
        }

        const { mapping, requiredColumnConfidence } = smartMapHeaders(headers, effectiveMarketplace)

        results.push({
          name: file.name,
          role,
          status: statusLabel,
          headers,
          records,
          mapping,
          marketplace: effectiveMarketplace,
          requiredColumnConfidence,
          adjustmentRows: parsed.adjustmentRows || []
        })
      } catch (err) {
        setError(err.message || NON_EXCEL_WARNING_MESSAGE)
      }
    }

    setUploadedFiles(results)

    console.log('[DEBUG MERGE] UploadSection: files received:', results.length, '| Settlement:', results.filter((f) => f.role === 'SETTLEMENT').length, '| Order:', results.filter((f) => f.role === 'ORDER').length, '| Unknown:', results.filter((f) => f.role === 'UNKNOWN').length)
    console.log('[DEBUG MERGE] UploadSection: file roles:', results.map(f => ({ name: f.name, role: f.role })))

    // Setelah semua file diunggah, cari file SETTLEMENT utama untuk diproses
    const settlementFile = results.find((f) => f.role === 'SETTLEMENT')
    if (settlementFile) {
      const { records, headers, mapping, name, marketplace: mp, requiredColumnConfidence, adjustmentRows } = settlementFile
      await onFileProcessed(
        records,
        mapping,
        headers,
        name,
        requiredColumnConfidence,
        mp,
        results, // pass semua file untuk auto-merge
        adjustmentRows // pass adjustment rows dari sheet Adjustment (multi-sheet TikTok)
      )
    } else if (results.length > 0) {
      // Tidak ada file SETTLEMENT (Income). File ORDER atau UNKNOWN tidak bisa
      // diproses sendirian karena tidak berisi total omzet dan dana cair.
      // Minta pengguna untuk mengunggah file Settlement terlebih dahulu.
      const orderCount = results.filter((f) => f.role === 'ORDER').length
      setError(
        orderCount > 0
          ? 'File Pesanan terdetensi, tetapi file Settlement (Laporan Penghasilan/Income) belum diunggah. Silakan unggah kedua file sekaligus.'
          : 'Tidak ada file Settlement (Laporan Penghasilan/Income) yang valid. Silakan unggah file Settlement terlebih dahulu.'
      )
    }
  }

  const isKnownMarketplace = (mp) =>
    mp !== 'generic' && mp !== 'auto'

  const handleDragOver = (e) => {
    e.preventDefault()
    setDragActive(true)
  }

  const handleDragLeave = () => {
    setDragActive(false)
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
            Upload Laporan Excel / CSV Marketplace Anda
          </h2>
          <p className="text-sm text-slate-500 max-w-xl mx-auto">
            Pilih atau tarik 1 file maupun 2 file sekaligus — sistem otomatis
            mengenali marketplace & jenis laporannya.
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
                  multiple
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

            {/* Daftar file yang diunggah dengan badge status peran */}
            {uploadedFiles.length > 0 && (
              <div className="mt-8 w-full">
                <div className="mb-3 flex items-center gap-2">
                  <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    File Terdeteksi ({uploadedFiles.length})
                  </span>
                </div>
                <div className="space-y-2">
                  {uploadedFiles.map((f) => {
                    const roleBadge =
                      f.role === 'SETTLEMENT'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-100'
                        : f.role === 'ORDER'
                          ? 'bg-blue-50 text-blue-700 border-blue-100'
                          : 'bg-slate-100 text-slate-500 border-slate-200';
                    const roleLabel =
                      f.role === 'SETTLEMENT'
                        ? 'File Keuangan Terdeteksi'
                        : f.role === 'ORDER'
                          ? 'File Pesanan Terdeteksi'
                          : 'Peran File Tidak Diketahui';
                    return (
                      <div
                        key={f.name}
                        className={`flex items-center justify-between px-3 py-2 rounded-xl border text-sm ${
                          f.role === 'SETTLEMENT' ? 'border-emerald-100' : f.role === 'ORDER' ? 'border-blue-100' : 'border-slate-200'
                        } bg-white`}
                      >
                        <div className="flex items-center gap-2 truncate">
                          <span className="text-slate-600 truncate max-w-[220px]">{f.name}</span>
                          <span
                            className={`text-xs font-medium px-2 py-0.5 rounded-full border ${roleBadge}`}
                          >
                            {roleLabel}
                          </span>
                        </div>
                        <button
                          onClick={() => {
                            setUploadedFiles((prev) => prev.filter((x) => x.name !== f.name));
                            if (uploadedFiles.length === 1) {
                              setFileName(null);
                              setError(null);
                              setMappingInfo(null);
                              setShowManualMapping(false);
                              setUnmappedHeaders([]);
                              setManualMapping({});
                              setPendingRecords(null);
                              setPendingHeaders(null);
                            }
                          }}
                          className="text-xs text-slate-400 hover:text-red-500 transition-colors p-1"
                          title="Hapus file"
                        >
                          ✕
                        </button>
                      </div>
                    );
                  })}
                </div>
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

            {/* Kotak panduan upload untuk pedagang */}
            <div className="mt-8 p-5 bg-slate-50 border border-slate-200 rounded-2xl shadow-sm">
              <h4 className="font-semibold text-slate-900 text-sm mb-3 flex items-center gap-2">
                <span className="w-5 h-5 text-slate-600">📋</span>
                Panduan Upload
              </h4>
              <div className="space-y-3 text-sm text-slate-600">
                <div className="flex gap-2">
                  <span className="text-emerald-600 font-bold text-xs">✓</span>
                  <div>
                    <span className="font-medium text-slate-800">Rekomendasi Paling Lengkap (Upload 2 File Sekaligus):</span>
                    <span className="ml-1">Unggah Laporan Penghasilan (Settlement/Income) + Laporan Pesanan (Order) dari periode tanggal yang sama agar potongan admin 100% akurat sekaligus mengelompokkan Nama Produk & SKU untuk input modal HPP.</span>
                  </div>
                </div>
                <div className="flex gap-2">
                  <span className="text-blue-600 font-bold text-xs">✓</span>
                  <div>
                    <span className="font-medium text-slate-800">Mode Cepat (Upload 1 File):</span>
                    <span className="ml-1">Bisa unggah Laporan Penghasilan saja untuk cek dana cair & kebocoran biaya, atau Laporan Pesanan saja.</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Tombol bantuan accordion cara unduh file asli */}
            <div className="mt-6">
              <button
                onClick={() => setDownloadGuideModalOpen(true)}
                className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-white border border-slate-200 rounded-xl text-sm text-slate-600 font-medium hover:bg-slate-50 hover:text-slate-900 transition-colors"
              >
                <span className="w-4 h-4 text-slate-400">ⓘ</span>
                Cara unduh file asli di Seller Center
              </button>
            </div>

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
    {/* Modal Panduan Unduhan File Asli Seller Center */}
        {downloadGuideModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" />
            <div className="bg-white rounded-2xl p-8 md:p-12 shadow-2xl border border-slate-200 w-full max-w-lg mx-4 transform transition-all duration-300 scale-100">
              <div className="flex items-start gap-3 mb-6">
                <span className="w-6 h-6 text-slate-600 flex-shrink-0">ⓘ</span>
                <div>
                  <h3 className="font-bold text-slate-900 text-sm mb-1">Cara Unduh File Asli di Seller Center</h3>
                  <p className="text-sm text-slate-500">Panduan lokasi menu unduhan laporan untuk setiap marketplace.</p>
                </div>
              </div>
              <div className="space-y-3 text-sm text-slate-600">
                <div className="flex gap-3 mb-2">
                  <span className="w-5 h-5 text-emerald-600 rounded-full flex-shrink-0 text-xs flex items-center justify-center">S</span>
                  <div>
                    <span className="font-medium text-slate-800">Shopee:</span>
                    <span className="ml-1">Seller Center → Keuangan → Penghasilan Saya → Sudah Dilepas (Income.released) → Unduh</span>
                  </div>
                </div>
                <div className="flex gap-3 mb-2">
                  <span className="w-5 h-5 text-emerald-600 rounded-full flex-shrink-0 text-xs flex items-center justify-center">T</span>
                  <div>
                    <span className="font-medium text-slate-800">TikTok Shop:</span>
                    <span className="ml-1">Seller Center → Order Management → Laporan → Unduh Laporan Pesanan & Keuangan</span>
                  </div>
                </div>
                <div className="flex gap-3 mb-2">
                  <span className="w-5 h-5 text-emerald-600 rounded-full flex-shrink-0 text-xs flex items-center justify-center">T</span>
                  <div>
                    <span className="font-medium text-slate-800">Tokopedia:</span>
                    <span className="ml-1">Seller Center → Keuangan → Laporan Penghasilan → Unduh</span>
                  </div>
                </div>
                <div className="flex gap-3 mb-2">
                  <span className="w-5 h-5 text-emerald-600 rounded-full flex-shrink-0 text-xs flex items-center justify-center">L</span>
                  <div>
                    <span className="font-medium text-slate-800">Lazada:</span>
                    <span className="ml-1">Lazada Center → Keuangan → Payout → Unduh Laporan Settlement</span>
                  </div>
                </div>
                <div className="flex gap-3 mb-2">
                  <span className="w-5 h-5 text-emerald-600 rounded-full flex-shrink-0 text-xs flex items-center justify-center">B</span>
                  <div>
                    <span className="font-medium text-slate-800">Blibli:</span>
                    <span className="ml-1">Blibli Seller Center → Laporan → Keuangan → Unduh Laporan Penghasilan</span>
                  </div>
                </div>
              </div>
              <div className="mt-6 pt-4 border-t border-slate-100 flex justify-end">
                <button
                  onClick={() => setDownloadGuideModalOpen(false)}
                  className="px-6 py-2 btn-gradient text-white rounded-xl font-semibold shadow-premium hover:shadow-xl transition-colors"
                >
                  Tutup
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      </section>
  );
}