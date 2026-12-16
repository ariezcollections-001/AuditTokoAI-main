// @ts-nocheck
const XLSX = require('xlsx-js-style')
const Decimal = require('decimal.js')
const { ALIASES, ROOT_RULES, METADATA_WHITELIST, normalizeHeaderDeep, scoreRootRule, isCostHeader, isMetadataHeader, isNonFinancialColumn, buildMergedAliases, FALLBACK_COST_PROMO_KEYWORDS, FALLBACK_SUMMARY_TOTAL_KEYWORDS, isFallbackSummaryOrTotalHeader, classifyOrderStatusNative } = require('./columnAliases.cjs')

/**
 * Normalisasi ID pesanan agar konsisten antar file Income dan Order.
 * Menangani notasi ilmiah dari Excel (scientific notation).
 */
function normalizeOrderId(id) {
  let s = String(id || '').trim()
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

/* ============================================================================
   UNIVERSAL COST KEYWORDS & STRICT BLACKLIST - Dynamic fee breakdown scanning
   ============================================================================ */

// Kata kunci biaya/potongan universal (Bahasa Inggris + Bahasa Indonesia)
// Digunakan untuk pemindaian dinamis semua kolom di setiap baris transaksi.
const UNIVERSAL_COST_KEYWORDS = [
  // Bahasa Inggris (Lazada, TikTok, Shopee Global)
  'commission fee', 'payment fee', 'program fee', 'promotional charges',
  'sponsored affiliates', 'affiliate commission', 'vat', 'ppn fee',
  'service fee', 'transaction fee', 'handling fee', 'processing fee',
  'shipping fee charged by logistics', 'free shipping', 'lazcoins',
  'cashback', 'voucher', 'flexi combo', 'seller discount', 'rebate',
  'penalty', 'adjustment',
  // Bahasa Indonesia (Tokopedia, Shopee, Blibli)
  'biaya layanan', 'biaya administrasi', 'biaya komisi', 'biaya transaksi',
  'biaya pemrosesan', 'biaya dinamis', 'biaya bebas ongkir',
  'biaya gratis ongkir', 'biaya promo', 'biaya cashback', 'biaya asuransi',
  'biaya proteksi', 'biaya afiliasi', 'voucher toko', 'diskon penjual',
  'pajak', 'ppn', 'pph'
]

// Blacklist ketat: kolom yang TIDAK PERNAH dimasukkan ke feeBreakdown / deductionBreakdown
const STRICT_DEDUCTION_BLACKLIST = [
  // Omzet & Dana Cair
  'item price credit', 'harga jual', 'harga asli', 'subtotal',
  'total payout', 'total penghasilan', 'total settlement',
  'total pendapatan bersih', 'dana dilepaskan',
  // Ongkir Mentah (jika sudah dihitung via Selisih Ongkos Kirim)
  'shipping fee paid by buyer', 'shipping fee subsidy',
  'shipping fee charged by logistics', 'ongkos kirim dibayar pembeli',
  'ongkir dibayar pembeli', 'ongkir diteruskan ke kurir',
  'jumlah subsidi',
  // Shipping Fee & Platform Shipping Fee Discount (TikTok) — subsidi positif
  // dan ongkir sudah ditangani melalui net shipping calculation, bukan
  // potongan penjual terpisah
  'shipping fee', 'platform shipping fee discount',
  // Subsidi platform / rebate (bukan biaya potongan penjual)
  'subsidi', 'subsidy', 'rebate',
  'ditanggung platform', 'ditanggung shopee', 'ditanggung tokopedia',
  // Retur/Klaim & Metadata
  'refund amount', 'lost / damaged claim',
  'customer refund',
  'refund of seller discounts',
  'order no', 'order id', 'order/adjustment id', 'sku', 'quantity', 'status', 'date',
  // Kolom teks/kode (bukan nominal): jangan pernah diekstrak sebagai potongan biaya
  'kode voucher', 'voucher code', 'nama kurir', 'jasa kirim',
  'no. resi', 'no resi', 'nomor resi', 'username',
  // Kolom pendapatan/ongkir pembeli (bukan potongan penjual)
  'customer shipping fee', 'buyer paid shipping fee',
  // Kolom subtotal/rekap (jangan muncul di pecahan potongan agar tidak double-count)
  'total fees', 'total biaya', 'total revenue', 'total settlement amount',
  'total pendapatan', 'total payout', 'grand total'
]

/**
 * Cek apakah sebuah header kolom boleh dimasukkan sebagai rincian potongan
 * (feeBreakdown / deductionBreakdown). Mengembalikan false jika header
 * ada di blacklist atau bukan kolom keuangan.
 *
 * @param {string} header - Nama header kolom dari file Excel
 */
function shouldIncludeAsDeduction(header) {
  if (!header) return false
  const h = String(header).toLowerCase().trim()
  if (h === '') return false

  // Blacklist ketat: never include these columns.
  // Entri ongkir (shipping fee / ongkos kirim) gunakan exact match saja agar kata
  // 'shipping' tidak memblokir kolom biaya lain seperti 'Program Fee Free Shipping Max'
  // atau 'Biaya Layanan Bebas Ongkir'. Hanya kolom yang cocok persis yang di-blacklist.
  for (const bl of STRICT_DEDUCTION_BLACKLIST) {
    const blLower = bl.toLowerCase()
    const isShippingBlacklist =
      blLower === 'shipping fee paid by buyer' ||
      blLower === 'shipping fee subsidy' ||
      blLower === 'shipping fee charged by logistics'
    if (isShippingBlacklist) {
      if (h === blLower) return false
    } else if (h === blLower || h.includes(blLower)) return false
  }

  // PRIORITAS: jika header mengandung kata kunci biaya/potongan universal,
  // langsung terima meski mungkin mengandung kata non-finansial (contoh: 'Payment Fee'
  // mengandung 'paid' yang ada di NON_FINANCIAL_KEYWORDS, tapi adalah kolom biaya valid).
  if (UNIVERSAL_COST_KEYWORDS.some(kw => h.includes(kw))) return true

  // Blokir kolom non-finansial (tanggal, id, status, sku, dll)
  if (isNonFinancialColumn(h)) return false

  // Harus mengandung kata kunci biaya/potongan (dari COST_KEYWORDS)
  if (!isCostHeader(h)) return false

  return true
}

/**
 * Pindai semua kolom pada satu baris transaksi. Setiap kolom yang nama
 * headernya mengandung kata kunci biaya/potongan, nilainya tidak nol,
 * dan tidak ada di blacklist, akan ditambahkan ke deductionBreakdownMap
 * dengan nama header asli sebagai label.
 *
 * @param {object} row - Satu baris data dari Excel
 * @param {string[]} allHeaders - Daftar semua nama header asli
 * @param {object} deductionBreakdownMap - Map label -> { label, amount }
 * @param {Set} usedColsSet - Set header yang sudah diproses (untuk deduplikasi)
 */
function scanRowForDynamicCosts(row, allHeaders, deductionBreakdownMap, usedColsSet) {
  for (const header of allHeaders) {
    if (usedColsSet.has(header)) continue
    if (!shouldIncludeAsDeduction(header)) continue

    // Blokir kolom subtotal "Total fees" dan variannya agar tidak double-count
    // dan tidak menumpuk ke "Lainnya / Tidak Teridentifikasi".
    // Rincian fee sudah dipecah ke komponen individual via tikTokFeeCols di nativeParseTikTok.
    const hLower = String(header || '').toLowerCase()
    if (/total\s*fees/i.test(hLower) || /total\s*biaya/i.test(hLower)) continue

    const val = parseNumberUniversal(row[header])
    if (val === 0) continue

    const label = header // nama header asli dari file Excel untuk tampilan
    const labelKey = String(header || '').toLowerCase() // kunci case-insensitive agar label duplikat digabung
    if (!deductionBreakdownMap[labelKey]) {
      deductionBreakdownMap[labelKey] = { label, amount: 0 }
    }
    deductionBreakdownMap[labelKey].amount += Math.abs(val)
    usedColsSet.add(header)
  }
  }

  /**
   * Rekonsiliasi akhir: jika setelah semua kolom asli diuraikan masih terdapat
   * selisih (totalDeduction - sumBreakdown > 0), sisanya dimasukkan ke
   * 'Lainnya / Tidak Teridentifikasi'. Jika sudah terurai semua, baris tersebut
   * tidak ditambahkan.
   */
function reconcileDeductionBreakdown(deductionBreakdownMap, totalDeduction, rows = [], allHeaders = [], totalGross = 0, netSettlement = 0, excludedHeaders = []) {
  let sumBreakdown = 0
  for (const entry of Object.values(deductionBreakdownMap)) {
    sumBreakdown += Math.abs(entry.amount || 0)
  }
  // Gunakan totalGross - netSettlement sebagai total potongan sebenarnya (Omzet Kotor - Dana Cair)
  // bukan jumlah dari deductionBreakdownMap yang sama, agar selisih dapat terdeteksi
  const actualTotalDeduction = (totalGross > 0 && netSettlement >= 0) ? Math.max(0, totalGross - netSettlement) : totalDeduction
  let selisih = actualTotalDeduction - sumBreakdown

  // Pecahkan "Lainnya / Tidak Teridentifikasi" menjadi nama kolom asli Excel
  // Jika masih ada selisih, pindai semua kolom baris yang belum tercatat
  if (selisih > 0 && rows && rows.length > 0) {
    const headers = allHeaders && allHeaders.length > 0
      ? allHeaders
      : Object.keys(rows[0])
    const usedLabels = new Set(Object.keys(deductionBreakdownMap))
    const excludedSet = new Set(excludedHeaders.map(h => String(h).toLowerCase()))
    for (const row of rows) {
      if (selisih <= 0) break
      for (const header of headers) {
        if (selisih <= 0) break
        const headerKey = String(header || '').toLowerCase()
        if (usedLabels.has(headerKey)) continue
        if (excludedSet.has(String(header).toLowerCase())) continue
        // Rekonsiliasi: tangkap SETIAP kolom sisa yang bernilai non-nol dan bukan
        // kolom omzet/metadata (blacklist), agar "Lainnya / Tidak Teridentifikasi"
        // menyentuh Rp 0 sesuai file asli. Tidak menggunakan shouldIncludeAsDeduction
        // di sini karena fungsi itu terlalu ketat (wajib cocok keyword kosakata)
        // dan akan membiarkan kolom biaya asli Excel yang tidak cocok keyword
        // tetap menjadi selisih tidak teridentifikasi.
        const hLower = String(header || '').toLowerCase().trim()
        const isShippingBl = hLower === 'shipping fee paid by buyer' || hLower === 'shipping fee subsidy' || hLower === 'shipping fee charged by logistics'
        let isBlacklisted = false
        for (const bl of STRICT_DEDUCTION_BLACKLIST) {
          const blLower = String(bl).toLowerCase()
          if (isShippingBl) { if (hLower === blLower) { isBlacklisted = true; break } }
          else if (hLower === blLower || hLower.includes(blLower)) { isBlacklisted = true; break }
        }
        if (isBlacklisted) continue
        // Skip kolom metadata identitas transaksi (bukan biaya)
        if (/^(order ?id|orderid|no ?pesanan|nomor pesanan|sku|product ?name|nama produk|quantity|qty|status|date|tanggal|time|waktu|tracking|resi|awb|invoice|no ?invoice|nomor invoice|transaction ?id|id transaksi|order ?number|no ?order)$/i.test(hLower)) continue
        const val = parseNumberUniversal(row[header])
        if (val === 0) continue
        if (!deductionBreakdownMap[headerKey]) {
          deductionBreakdownMap[headerKey] = { label: header, amount: 0 }
          usedLabels.add(headerKey)
        }
        deductionBreakdownMap[headerKey].amount += Math.abs(val)
        selisih -= Math.abs(val)
      }
    }
  }

  if (selisih > 0) {
    const label = 'Lainnya / Tidak Teridentifikasi'
    if (!deductionBreakdownMap[label]) {
      deductionBreakdownMap[label] = { label, amount: 0 }
    }
    deductionBreakdownMap[label].amount += selisih
  }

  // Normalisasi akhir: gabungkan entri yang memiliki nama label yang sama
  // (case-insensitive, setelah di-trim) agar tidak ada biaya yang muncul dua
  // kali di tabel "Pecahan Potongan per Kolom Asli Excel". Misalnya "Biaya
  // Komisi AMS" dan "biaya komisi ams" dijadikan satu baris dengan nominal
  // dijumlahkan. Tidak ada nominal atau nama produk yang dicantumkan secara
  // hardcode di sini — semua diambil dari label kolom asli file Excel.
  normalizeDeductionBreakdown(deductionBreakdownMap)

  return selisih
}

/**
 * Gabungkan entri deductionBreakdownMap yang memiliki nama label yang sama
 * (case-insensitive, setelah di-trim) agar tidak ada nama biaya yang muncul
 * dua kali di tabel Pecahan Potongan. Menjumlahkan nominal dan mempertahankan
 * label kanonikal (label entri pertama yang muncul per grup label).
 *
 * @param {Record<string, { label: string; amount: number }>} map
 */
function normalizeDeductionBreakdown(map) {
  if (!map || typeof map !== 'object') return
  const groups = {} // labelLower -> { label, amount, keys[] }
  for (const key of Object.keys(map)) {
    const entry = map[key]
    if (!entry) continue
    const label = String(entry.label || key || '').trim()
    const labelLower = label.toLowerCase()
    if (!groups[labelLower]) {
      groups[labelLower] = { label, amount: 0, keys: [] }
    }
    groups[labelLower].amount += Number(entry.amount || 0)
    groups[labelLower].keys.push(key)
  }
  // Hapus semua kunci lama, lalu masukkan ulang entri yang sudah digabung
  for (const key of Object.keys(map)) delete map[key]
  for (const labelLower of Object.keys(groups)) {
    const g = groups[labelLower]
    if (Math.abs(g.amount) > 0) {
      map[g.label] = { label: g.label, amount: g.amount }
    }
  }
}

/* ============================================================================
   SMART HEADER MAPPER - Multi-marketplace column recognition
   ============================================================================ */

const COLUMN_ALIASES = {
  orderId: [
    'order id', 'no. pesanan', 'nomer pesanan', 'nomor pesanan', 'orderid',
    'invoice', 'no invoice', 'order number', 'no order', 'pesanan id', 'id pesanan',
    'no transaksi', 'kode transaksi', 'transaction id', 'transaksi id',
    'nomor order', 'no pemesanan', 'id order', 'order id shopee', 'order id tiktok',
    'order id tokopedia', 'order id lazada', 'order id bukalapak',
    'nomor invoice', 'no invoice', 'invoice number', 'invoice no',
    'order reference', 'referensi pesanan', 'nomor pesanan',
    // Alias Bukalapak (No. Pesanan / Tagihan)
    'id tagihan', 'nomor tagihan',
    // Alias TikTok Shop (Order / Adjustment ID)
    'adjustment id', 'order adjustment id', 'order/adjustment id'
  ],
  productName: [
    'product name', 'nama produk', 'namaproduk', 'produk', 'item name',
    'nama item', 'product', 'nama barang', 'barang',
    'nama item produk', 'nama produk shopee', 'nama produk tiktok',
    'nama produk tokopedia', 'nama produk lazada', 'nama produk bukalapak',
    'barang yang dijual', 'nama barang terjual', 'sku produk', 'item',
    'product title', 'judul produk', 'deskripsi produk',
    // Alias Bukalapak (Nama Produk)
    'judul barang', 'nama barang',
    // Alias TikTok Shop (Nama Produk) - variasi lengkap
    'variation', 'sku name', 'sku penjual', 'variasi', 'seller sku',
    'product', 'product sku', 'item sku', 'goods name'
  ],
  sku: [
    'sku', 'kode produk', 'kodebarang', 'product sku', 'item sku',
    'kode barang', 'kode item', 'kode sku', 'seller sku', 'variant sku',
    'kode varian', 'product code', 'kode produk shopee', 'kode produk tiktok',
    'kode produk tokopedia', 'kode produk lazada', 'kode produk bukalapak',
    'barcode', 'kode batang', 'ean', 'upc',
    // Alias TikTok Shop (SKU Reference)
    'sku reference', 'sku id'
  ],
  settlementAmount: [
    'settlement amount', 'total penghasilan', 'totalpendapatan',
    'pendapatan total', 'amount', 'total amount', 'net amount',
    'total receive', 'total diterima', 'jumlah diterima',
    'net payout', 'pendapatan bersih', 'pendapatan netto', 'payout',
    'total payout', 'pendapatan akhir', 'saldo akhir',
    'estimasi total penghasilan', 'estimated total income', 'est total income',
    'total income', 'pendapatan bersih akhir', 'saldo tersedia', 'dana cair', 'dana tersedia',
    'total dana diterima', 'jumlah dana', 'total settlement', 'settlement',
    'payout amount', 'net settlement', 'total payout amount',
    'pendapatan marketplace', 'pendapatan toko', 'penghasilan toko',
    // Alias bahasa Inggris TikTok Shop (Dana Bersih Cair / Net Payout)
    'net settlement amount', 'total settlement amount', 'net settlement',
    'dana masuk rekening', 'dana masuk', 'uang masuk', 'transfer ke rekening',
    // Alias Bukalapak (Dana Remit / Pencairan)
    'dana remit', 'dana remit seller', 'total remit', 'pencairan dana',
    // Alias bahasa Indonesia TikTok Shop (Dana Cair / Penyelesaian)
    'total jumlah penyelesaian', 'jumlah penyelesaian',
  ],
  shippingFee: [
    'shipping fee', 'ongkir', 'biaya kirim', 'ongkos kirim',
    'biaya pengiriman', 'shipping', 'ongkos delivery', 'biaya ongkir',
    'subsidi ongkir', 'voucher ongkir', 'ongkir subsidi',
    'ongkos kirim pembeli', 'ongkir pembeli', 'biaya kirim pembeli',
    'ongkos dikurir', 'biaya dikurir', 'shipping charged', 'ongkir dibebankan',
    'biaya pengiriman pembeli', 'ongkir jasa kirim', 'biaya ongkir kurir',
    // Alias bahasa Indonesia TikTok Shop (Actual Shipping Fee / Customer Shipping Fee)
    'biaya pengiriman aktual', 'biaya pengiriman pembeli',
    'ongkir dikurir', 'ongkos kurir', 'biaya kurir', 'ongkir ekspedisi',
    'biaya ekspedisi', 'ongkir logistic', 'biaya logistic'
  ],
  platformCommission: [
    'platform commission', 'biaya administrasi', 'biaya admin',
    'admin fee', 'commission', 'platform fee', 'biaya platform',
    'biaya jasa', 'jasa penjualan', 'biaya layanan', 'biaya layanan termasuk ppn',
    'layanan', 'biaya service', 'biaya komisi platform', 'komisi platform',
    'biaya komisi shopee', 'komisi shopee', 'biaya komisi tiktok',
    'komisi tiktok', 'biaya komisi tokopedia', 'komisi tokopedia',
    'biaya komisi lazada', 'komisi lazada', 'biaya komisi bukalapak',
    'komisi bukalapak', 'fee platform', 'marketplace fee', 'biaya marketplace',
    'biaya jasa platform', 'potongan platform', 'potongan komisi',
    'biaya admin marketplace', 'admin marketplace', 'biaya transaksi platform',
    // Alias Bukalapak (Potongan Marketplace)
    'potongan super seller', 'biaya super seller',
    // Alias TikTok Shop (Potongan Marketplace)
    'platform commission tiktok', 'seller shipping fee', 'customer shipping fee', 'service fee tiktok'
  ],
  affiliateCommission: [
    'affiliate commission', 'komisi afiliasi', 'affiliate fee',
    'biaya afiliasi', 'komisi influencer', 'biaya influencer',
    'komisi mitra', 'biaya mitra', 'komisi reseller', 'biaya reseller'
  ],
  // --- Kolom harga jual produk dari file Excel pelanggan ---
  // Sumber utama "Total Omzet Kotor" (grossSales): kolom subtotal baris
  // ('Total Harga Produk' / 'Subtotal Produk'; harga per pcs = total / qty).
  // CATATAN: 'total penghasilan' / 'penghasilan' SENGaja JANGAN dimasukkan di sini +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½
  // kolom penghasilan hanya boleh milik settlementAmount (netPayout / Total Dana Bersih Cair),
  // agar Total Omzet Kotor tidak ikut mengambil nilai Total Penghasilan.
  productPrice: [
    'total harga produk', 'subtotal produk',
    'harga asli produk', 'product price', 'harga jual', 'price',
    'harga', 'unit price', 'harga satuan', 'harga produk',
    'harga jual produk', 'harga jual satuan', 'harga unit', 'harga barang',
    'harga jual barang', 'paid price', 'harga bayar', 'harga pembeli',
    'harga penjualan', 'harga jual satuan produk', 'price per unit',
    'harga jual per unit', 'harga produkn', 'original price', 'harga asli',
    // Alias bahasa Inggris TikTok Shop (kolom total baris / harga satuan produk)
    'gross product sales', 'total product sales',
    'unit retail price', 'retail price',
    // Alias Bukalapak (Omzet Kotor / Harga Barang)
    'total harga barang',
    // Alias TikTok Shop (Omzet Kotor / Gross Revenue)
    'total revenue', 'subtotal before seller discounts', 'subtotal after seller discounts', 'gross sales', 'order amount'
  ],
  quantity: [
    'quantity', 'qty', 'jumlah', 'jumlah terjual', 'terjual',
    'jumlah produk', 'qty terjual', 'jumlah unit', 'jumlah pcs',
    'jumlah barang', 'pcs terjual', 'kuantitas', 'jumlah order',
    'jumlah item', 'jumlah pembelian', 'qty order'
  ],
  productWeight: [
    'product weight', 'berat produk', 'berat', 'weight',
    'berat barang', 'gram'
  ],
  shippingEstimate: [
    'estimasi ongkir', 'estimated shipping', 'shipping estimate',
    'estimated shipping cost', 'ongkir estimasi',
    'estimasi biaya kirim', 'estimasi ongkos kirim',
    'shipping estimate cost', 'ongkir estimasi shopee'
  ],
  buyerShipping: [
    'ongkir dibayar pembeli', 'buyer shipping', 'shipping paid by buyer',
    'ongkir pembeli', 'ongkir dibayar customer', 'biaya kirim pembeli',
    'ongkos kirim dibeli', 'shipping paid customer', 'ongkir customer'
  ],
  resi: [
    'resi', 'no resi', 'nomor resi', 'tracking number', 'tracking no',
    'nomor pengiriman', 'awb', 'nomor tracking', 'tracking id',
    'nomor resi shopee', 'resi tiktok', 'resi tokopedia', 'resi lazada',
    'resi bukalapak', 'no resi pengiriman', 'nomor resi pengiriman'
  ],
  voucher: [
    'voucher', 'voucher diskon', 'diskon voucher', 'potongan voucher',
    'kode voucher', 'promo', 'potongan promo', 'potongan voucher shopee',
    'voucher shopee', 'voucher tiktok', 'voucher tokopedia', 'voucher lazada',
    'voucher bukalapak', 'diskon promo', 'kode promo', 'potongan diskon',
    'diskon voucher pembeli', 'voucher pembeli',
    // Alias Bukalapak (Voucher Lapak)
    'voucher lapak',
    // Alias Tokopedia (Nilai Voucher Toko Terpakai)
    'nilai voucher toko terpakai', 'voucher toko terpakai', 'nilai voucher toko'
  ],
  subsidi: [
    'subsidi', 'subsidi ongkir', 'subsidi biaya kirim', 'bantuan ongkir',
    'subsidi shopee', 'subsidi tiktok', 'subsidi tokopedia', 'subsidi lazada',
    'subsidi bukalapak', 'bantuan biaya kirim', 'subsidi pengiriman'
  ],
  // --- Alias Biaya Shopee Terbaru ---
  orderProcessFee: [
    'biaya proses pesanan', 'order process fee', 'biaya proses order',
    'biaya proses pesanan shopee', 'order processing fee'
  ],
  adjustmentFee: [
    'biaya penyesuaian', 'biaya penyesuaian pesanan', 'order adjustment',
    'penyesuaian', 'adjustment fee', 'biaya koreksi',
    'biaya penyesuaian order', 'koreksi pesanan', 'adjustment pesanan'
  ],
  sellerDiscount: [
    'diskon penjual', 'diskon seller', 'promo penjual',
    'diskon penjual shopee', 'seller discount', 'potongan penjual'
  ],
  promoServiceFee: [
    'biaya layanan promo xtra', 'promo xtra service fee', 'biaya layanan promo',
    'biaya layanan xtra', 'biaya layanan xtra shopee', 'promo xtra shopee'
  ],
  // --- Kolom potongan Shopee baru ---
  platformFee: [
    'biaya platform', 'platform fee', 'platform fee shopee',
    'biaya platform shopee', 'biaya platform marketplace',
    // Alias Tokopedia (Biaya Layanan Power Merchant / Mall)
    'biaya layanan power merchant', 'biaya layanan mall', 'power merchant', 'biaya power merchant'
  ],
  freeShippingXtra: [
    'biaya gratis Ongkir XTRA', 'biaya gratis ongkir xtra', 'gratis ongoing xtra',
    'biaya gratis ongkir', 'free shipping xtra', 'ongkir gratis xtra',
    'biaya gratis ongkir shopee', 'biaya gratis kirim xtra',
    // Alias Tokopedia (Biaya Layanan Bebas Ongkir)
    'biaya layanan bebas ongkir', 'bebas ongkir', 'ongkir bebas'
  ],
  serviceFee: [
    'biaya layanan', 'biaya jasa', 'service fee',
    'biaya layanan shopee', 'service fee shopee', 'biaya jasa shopee'
  ],
  promoFee: [
    'biaya promosi', 'biaya promo', 'promo fee',
    'biaya promosi shopee', 'promo fee shopee', 'biaya iklan promosi',
    // Alias Bukalapak (Biaya Fitur Promosi)
    'biaya fitur promosi',
    // Alias Tokopedia (Biaya Layanan Promo / Cashback)
    'biaya layanan promo', 'biaya layanan cashback', 'cashback', 'promo cashback'
  ],
  otherFee: [
    'biaya lainnya', 'biaya lain-lain', 'other fee',
    'biaya lain', 'biaya tambahan lainnya', 'miscellaneous fee'
  ],
  adminFee: [
    'biaya administrasi', 'biaya admin', 'admin fee',
    'biaya administrasi shopee', 'admin fee shopee', 'biaya admin marketplace',
    // Alias Bukalapak (Biaya Admin Transaksi)
    'biaya admin transaksi'
  ],
  shippingDifference: [
    'selisih ongkir', 'selisih Ongkir', 'shipping difference',
    'selisih biaya kirim', 'selisih ongkos kirim', 'shipping diff',
    'selisih ongkir shopee', 'perbedaan ongkir'
  ],
  shippingRevenue: [
    'pendapatan ongkir', 'ongkir pendapatan', 'pendapatan pengiriman',
    'shipping revenue', 'shipping income', 'pendapatan ongkos kirim',
    'biaya kirim dibebankan pembeli'
  ],
  shippingBorneBySeller: [
    'ongkir ditanggung penjual', 'ongkir dibebankan penjual',
    'biaya ongkir ditanggung penjual', 'ongkir penjual ditanggung',
    'shipping borne by seller', 'seller shipping burden', 'ongkir tanggung penjual'
  ],
  shippingActualCourier: [
    'ongkir aktual ekspedisi', 'ongkir aktual kurir', 'ongkir aktual',
    'biaya ongkir aktual', 'actual shipping courier', 'actual shipping cost',
    'biaya kirim aktual', 'biaya aktual ekspedisi'
  ],
  shippingFeeDiscrepancy: [
    'shipping fee discrepancy', 'selisih ongkir pembelian',
    'perbedaan ongkir pembelian', 'shipping fee diff'
  ],
  amsCommission: [
    'biaya komisi ams', 'ams commission', 'komisi ams',
    'biaya ams', 'komisi iklan shopee', 'biaya iklan shopee'
  ],
  shippingSavingProgram: [
    'biaya program hemat biaya kirim', 'shipping saving program',
    'program hemat ongkir', 'hemat biaya kirim',
    'program hemat ongkir shopee', 'biaya program hemat ongkir'
  ],
  refund: [
    'refund', 'pengembalian dana', 'nominal pengembalian dana', 'jumlah pengembalian dana',
    'pengembalian', 'biaya retur', 'retur', 'return', 'total pengembalian',
    'pengembalian dana pembeli', 'pengembalian dana ke pembeli', 'biaya pengembalian', 'nominal retur', 'jumlah retur',
  'biaya pengiriman pengembalian',
  ],
  orderStatus: [
    'order status', 'order_status', 'type', 'order type', 'status pesanan', 'status',
    'jenis pesanan', 'order status shopee', 'order status tiktok',
    // Alias TikTok Shop (Transaction / Order Type)
    'transaction type'
  ],
  // --- Kolom biaya potongan dari file Excel pelanggan ---
  transactionFee: [
    'biaya transaksi', 'biaya transaksi resmi', 'fee transaksi',
    'biaya transaksi shopee', 'transaction fee shopee', 'biaya transaksi marketplace',
    // Alias bahasa Inggris TikTok Shop
    'transaction fee', 'transaction fee tiktok'
  ],
  premium: [
    'premi', 'biaya premi', 'asuransi premi',
    'biaya asuransi', 'premi asuransi', 'asuransi pengiriman'
  ],
  tax: [
    'pajak', 'pph 22', 'pajak penghasilan', 'tax',
    'ppn', 'pajak pertambahan nilai', 'biaya pajak', 'pajak transaksi',
    // Alias bahasa Inggris TikTok Shop
    'tax amount', 'vat'
  ],
  additionalServiceFee: [
    'biaya layanan tambahan', 'additional service fee', 'biaya tambahan',
    'biaya layanan tambahan shopee', 'additional service fee shopee'
  ],
  estimatedTotalIncome: [
    'estimasi total penghasilan', 'estimated total income', 'est total income'
  ],
  shippingDeduction: [
    'potongan ongkos kirim dari shopee', 'shipping deduction', 'potongan ongkir shopee',
    'deduksi ongkir', 'ongkir ditanggung shopee', 'potongan ongkir',
    // Alias bahasa Inggris TikTok Shop (Potongan Ongkir)
    'shipping fee deduction'
  ],
  returnShippingFee: [
    'return shipping fee', 'biaya pengiriman retur', 'ongkir retur', 'biaya retur',
    'biaya pengiriman pengembalian', 'ongkir pengembalian', 'shipping return fee'
  ],
  shippingPaidToCourier: [
    'ongkos kirim yang dibayarkan ke jasa kirim', 'shipping paid to courier',
    'biaya kirim ke kurir', 'ongkir dikurir', 'biaya pengiriman ke kurir',
    'ongkos dikurir', 'biaya jasa kirim', 'biaya kurir'
  ],
  discount: [
    'diskon', 'discount', 'potongan diskon', 'diskon produk',
    'diskon penjualan', 'potongan harga', 'price discount',
    'harga setelah diskon', 'nominal diskon', 'diskon nominal'
  ],
  salesDiscount: [
    'diskon penjual (tambahan)', 'sales discount', 'penjual discount',
    'biaya diskon penjual', 'potongan diskon penjual'
  ],
  commission: [
    'komisi', 'commission', 'biaya komisi', 'potongan komisi',
    'komisi penjualan', 'nominal komisi', 'komisi marketplace'
  ],
  adsFee: [
    'biaya iklan / ads', 'biaya iklan', 'ads fee', 'biaya iklan shopee',
    'biaya iklan tiktok', 'biaya iklan tokopedia', 'biaya iklan lazada',
    'biaya promosi iklan', 'cost per click', 'cpc', 'biaya iklan marketplace'
  ],
  voucherFee: [
    'biaya voucher', 'voucher fee', 'potongan voucher pembeli',
    'biaya potongan voucher', 'nominal voucher', 'biaya kode voucher'
  ],
  shippingSubsidy: [
    'subsidi ongkir', 'ongkir subsidi', 'biaya subsidi ongkir',
    'subsidi ongkos kirim', 'biaya subsidi pengiriman'
  ],
  platformDeduction: [
    'potongan platform', 'platform deduction', 'biaya potongan platform',
    'nominal potongan platform', 'potongan marketplace platform'
  ],
  serviceCharge: [
    'service charge', 'biaya layanan tambahan', 'charge layanan',
    'biaya service charge', 'biaya jasa tambahan'
  ],
  paymentFee: [
    'biaya pembayaran', 'payment fee', 'biaya transaksi pembayaran',
    'biaya pembayaran marketplace', 'biaya pembayaran online', 'biaya metode pembayaran'
  ],
  penaltyFee: [
    'denda', 'penalty', 'biaya denda', 'potongan denda',
    'denda keterlambatan', 'denda pelanggaran', 'biaya penalti'
  ],
  codFee: [
    'biaya cod', 'cod fee', 'biaya pembayaran cod',
    'biaya cash on delivery', 'ongkir cod', 'biaya cod pembeli'
  ],
  insuranceFee: [
    'biaya asuransi', 'insurance fee', 'biaya asuransi pengiriman',
    'asuransi paket', 'biaya asuransi paket',
    // Alias Tokopedia (Biaya Asuransi Pengiriman)
    'biaya asuransi pengiriman', 'asuransi pengiriman', 'asuransi paket', 'biaya asuransi'
  ],
  handlingFee: [
    'biaya handling', 'handling fee', 'biaya penanganan',
    'biaya pengemasan', 'packing fee', 'biaya packing'
  ],
  packingFee: [
    'biaya packing', 'packing fee', 'biaya kemasan', 'biaya paket',
    'biaya kemasan produk', 'packing cost', 'biaya pack'
  ],
  warehouseFee: [
    'biaya gudang', 'warehouse fee', 'biaya penyimpanan',
    'biaya storage', 'storage fee', 'biaya gudang marketplace'
  ],
  lateFee: [
    'biaya terlambat', 'late fee', 'biaya keterlambatan',
    'potongan terlambat', 'denda terlambat', 'biaya terlambat pengiriman'
  ],
  reversalFee: [
    'biaya reversi', 'reversal fee', 'potongan reversi',
    'biaya pembatalan', 'cancellation fee', 'potongan pembatalan'
  ],
  chargebackFee: [
    'biaya chargeback', 'chargeback fee', 'potongan chargeback',
    'biaya sengketa', 'dispute fee', 'potongan sengketa'
  ],
  currencyFee: [
    'biaya kurs', 'currency fee', 'biaya konversi mata uang',
    'biaya konversi', 'exchange fee', 'biaya exchange'
  ],
  withdrawalFee: [
    'biaya penarikan', 'withdrawal fee', 'biaya transfer dana',
    'biaya cairkan dana', 'biaya payout', 'biaya penarikan saldo'
  ],
  subscriptionFee: [
    'biaya langganan', 'subscription fee', 'biaya member',
    'biaya membership', 'biaya paket langganan', 'biaya toko langganan'
  ],
  listingFee: [
    'biaya listing', 'listing fee', 'biaya pasang produk',
    'biaya upload produk', 'biaya listing produk', 'biaya daftar produk'
  ],
  featuredFee: [
    'biaya featured', 'featured fee', 'biaya unggulan',
    'biaya produk unggulan', 'biaya promosi unggulan', 'biaya featured produk'
  ],
  boostFee: [
    'biaya boost', 'boost fee', 'biaya boost produk',
    'biaya boosting', 'biaya promosi boost', 'biaya tambahan boost'
  ],
  topAdsFee: [
    'biaya top ads', 'top ads fee', 'biaya top ads shopee',
    'biaya iklan top ads', 'potongan top ads', 'biaya topup ads'
  ],
  searchAdsFee: [
    'biaya search ads', 'search ads fee', 'biaya iklan search',
    'biaya pencarian iklan', 'potongan search ads', 'biaya iklan pencarian'
  ],
  affiliateFee: [
    'biaya afiliasi', 'affiliate fee', 'potongan afiliasi',
    'biaya komisi afiliasi', 'nominal afiliasi', 'biaya mitra afiliasi'
  ],
  influencerFee: [
    'biaya influencer', 'influencer fee', 'potongan influencer',
    'biaya komisi influencer', 'nominal influencer', 'biaya mitra influencer'
  ],
  voucherDiscount: [
    'potongan voucher pembeli', 'voucher discount', 'biaya potongan voucher',
    'nominal voucher pembeli', 'diskon voucher pembeli', 'potongan kode voucher'
  ],
  shippingSubsidyFee: [
    'biaya subsidi ongkir', 'shipping subsidy fee', 'potongan subsidi ongkir',
    'nominal subsidi ongkir', 'biaya subsidi pengiriman pembeli'
  ],
  buyerSubsidy: [
    'subsidi pembeli', 'buyer subsidy', 'potongan subsidi pembeli',
    'biaya subsidi pembeli', 'nominal subsidi pembeli'
  ],
  sellerSubsidy: [
    'subsidi penjual', 'seller subsidy', 'potongan subsidi penjual',
    'biaya subsidi penjual', 'nominal subsidi penjual'
  ],
  voucherReimbursement: [
    'reimburse voucher', 'biaya reimburse voucher', 'potongan reimburse',
    'biaya pengembalian voucher', 'nominal reimburse', 'reimbursement voucher'
  ],
  crossBorderFee: [
    'biaya lintas negara', 'cross border fee', 'biaya impor',
    'biaya bea masuk', 'biaya cukai', 'biaya perpajakan lintas negara'
  ],
  customsFee: [
    'biaya cukai', 'customs fee', 'biaya bea cukai',
    'biaya impor barang', 'biaya perpajakan impor', 'potongan cukai'
  ],
  vatFee: [
    'biaya ppn', 'vat fee', 'biaya pertambahan nilai',
    'potongan ppn', 'biaya pajak ppn', 'nominal ppn'
  ],
  withholdingTax: [
    'biaya pph', 'pph fee', 'biaya pph 22', 'biaya pph 23',
    'potongan pph', 'biaya pajak penghasilan', 'nominal pph'
  ],
  serviceTax: [
    'biaya pajak layanan', 'service tax', 'potongan pajak layanan',
    'biaya ppn layanan', 'biaya pajak jasa', 'nominal pajak layanan'
  ],
  transactionTax: [
    'biaya pajak transaksi', 'transaction tax', 'potongan pajak transaksi',
    'biaya pajak penjualan', 'nominal pajak transaksi'
  ],
  platformTax: [
    'biaya pajak platform', 'platform tax', 'potongan pajak platform',
    'biaya pajak marketplace', 'nominal pajak platform'
  ],
  shippingTax: [
    'biaya pajak ongkir', 'shipping tax', 'potongan pajak ongkir',
    'biaya pajak pengiriman', 'nominal pajak ongkir'
  ],
  paymentGatewayFee: [
    'biaya gateway pembayaran', 'payment gateway fee', 'potongan gateway',
    'biaya pembayaran online', 'nominal gateway', 'biaya payment gateway'
  ],
  walletFee: [
    'biaya dompet digital', 'wallet fee', 'potongan dompet',
    'biaya e-wallet', 'nominal dompet digital', 'biaya dompet elektronik'
  ],
  bankFee: [
    'biaya bank', 'bank fee', 'biaya transfer bank',
    'biaya administrasi bank', 'nominal biaya bank', 'biaya transfer'
  ],
  virtualAccountFee: [
    'biaya va', 'va fee', 'biaya virtual account',
    'potongan va', 'biaya admin va', 'nominal biaya va'
  ],
  creditCardFee: [
    'biaya kartu kredit', 'credit card fee', 'potongan kartu kredit',
    'biaya transaksi kartu kredit', 'nominal kartu kredit'
  ],
  installmentFee: [
    'biaya cicilan', 'installment fee', 'potongan cicilan',
    'biaya kartu kredit cicilan', 'nominal cicilan', 'biaya cicilan pembeli'
  ],
  buyNowPayLaterFee: [
    'biaya bpnl', 'bpnl fee', 'potongan bpnl',
    'biaya bayar nanti', 'nominal bpnl', 'biaya bayar nanti kemudian'
  ],
  shopeePayFee: [
    'biaya shopeepay', 'shopeepay fee', 'potongan shopeepay',
    'biaya dompet shopee', 'nominal shopeepay', 'biaya shopee pay'
  ],
  goPayFee: [
    'biaya gopay', 'gopay fee', 'potongan gopay',
    'biaya dompet gojek', 'nominal gopay', 'biaya go pay'
  ],
  ovoFee: [
    'biaya ovo', 'ovo fee', 'potongan ovo',
    'biaya dompet ovo', 'nominal ovo', 'biaya ovo pay'
  ],
  danaFee: [
    'biaya dana', 'dana fee', 'potongan dana',
    'biaya dompet dana', 'nominal dana', 'biaya dana wallet'
  ],
  linkAjaFee: [
    'biaya link aja', 'link aja fee', 'potongan link aja',
    'biaya dompet link aja', 'nominal link aja', 'biaya link aja pay'
  ],
  shopeePayLaterFee: [
    'biaya spaylater', 'spaylater fee', 'potongan spaylater',
    'biaya bayar nanti shopee', 'nominal spaylater', 'biaya shopee pay later'
  ],
  akulakuFee: [
    'biaya akulaku', 'akulaku fee', 'potongan akulaku',
    'biaya cicilan akulaku', 'nominal akulaku', 'biaya akulaku paylater'
  ],
  atomeFee: [
    'biaya atome', 'atome fee', 'potongan atome',
    'biaya bayar nanti atome', 'nominal atome', 'biaya atome paylater'
  ]
}

function getColumnAliases() {
  return ALIASES
}

// Marketplace-specific column alias mappings (multi-marketplace support)
function getTikTokColumnAliases() {
  return {
    orderId: ['order id', 'order id tiktok', 'no order', 'order details id'],
    productName: ['product name', 'product name tiktok', 'nama produk', 'item name'],
    sku: ['sku', 'seller sku'],
    settlementAmount: [
      'settlement amount', 'total settlement', 'total pendapatan',
      'net settlement amount', 'dana cair', 'dana bersih', 'dana bersih cair',
      'total dana cair', 'total dana cair bersih', 'dana dilepas',
      'total dana dilepas', 'dana masuk', 'dana masuk saldo',
      'dana masuk rekening', 'total pencairan', 'nilai pencairan',
      'pembayaran bersih', 'total diterima', 'diterima penjual',
      'penerimaan', 'total penerimaan', 'diterima', 'net sales',
      'net revenue', 'net income', 'net profit', 'net settlement',
      'total settlement', 'total settlement amount',
      'release amount', 'payout amount', 'net payout', 'remittance',
      'net remittance', 'seller payout', 'final settlement',
      'transfer amount', 'net settlement amount', 'total payout amount',
      'pendapatan marketplace', 'pendapatan toko', 'total income tiktok',
      'jumlah cair', 'penghasilan toko', 'total dana diterima',
      'jumlah dana', 'dana remit', 'dana remit seller', 'total remit',
      'pencairan dana', 'uang masuk', 'transfer ke rekening',
      'saldo akhir', 'pendapatan akhir', 'pendapatan bersih',
      'pendapatan netto', 'estimated total income', 'est total income',
      'total income', 'pendapatan toko tiktok'
    ],
    shippingFee: [
      'shipping fee', 'customer shipping fee', 'shipping fee tiktok',
      'actual shipping fee', 'seller shipping fee', 'shipping fee paid by seller',
      'courier shipping fee', 'est shipping fee', 'ongkir aktual',
      'ongkir ekspedisi', 'ongkir kurir', 'biaya pengiriman kurir',
      'biaya pengiriman aktual', 'biaya pengiriman aktual',
      'ongkos kirim dibebankan ke penjual', 'ongkir ditanggung penjual',
      'ongkir diteruskan', 'ongkir diteruskan ke kurir', 'ongkos kirim',
      'biaya pengiriman', 'shipping fee charged by logistics',
      'ongkir yang diteruskan oleh tiktok ke jasa kirim'
    ],
    platformCommission: ['platform commission', 'platform commission tiktok', 'fee tiktok', 'platform fee', 'tiktok shop commission fee', 'commission tiktok'],
    paymentFee: ['payment fee', 'payment fee tiktok', 'biaya pembayaran', 'biaya transaksi pembayaran'],
    affiliateCommission: ['affiliate commission', 'affiliate tiktok', 'affiliate partner commission', 'komisi afiliasi mitra'],
    refund: ['refund', 'refund tiktok'],
    productPrice: ['product price', 'price', 'harga jual tiktok', 'gross product sales', 'total product sales', 'unit retail price', 'retail price'],
    quantity: ['quantity', 'qty'],
    buyerShipping: [
      'buyer shipping', 'customer shipping fee', 'ongkir dibayar pembeli',
      'ongkir pembeli', 'biaya ongkir pembeli', 'ongkir yang dibayar pembeli',
      'biaya kirim dibayar pembeli', 'ongkos kirim pembeli',
      'shipping fee paid by buyer', 'shipping paid by customer',
      'pendapatan ongkir', 'biaya pengiriman pembeli',
      'biaya pengiriman dibayar pembeli', 'ongkos kirim yang dibayar pembeli',
      'ongkir pembeli (idr)', 'ongkir dibayar pembeli (idr)',
      'customer paid shipping', 'buyer paid shipping fee',
      'shipping fee subsidy', 'subsidi ongkir', 'biaya pengiriman pembeli'
    ],
    resi: ['resi', 'tracking number', 'resi tiktok'],
    orderStatus: ['order status', 'order_status', 'type', 'order type'],
    shippingDeduction: ['shipping deduction', 'shipping fee deduction', 'return shipping fee', 'biaya pengiriman retur'],
    returnShippingFee: ['return shipping fee', 'biaya pengiriman retur', 'ongkir retur', 'biaya retur'],
    transactionFee: ['transaction fee'],
    tax: ['tax amount'],
    sellerDiscount: ['seller discount'],
    platformFee: ['platform fee'],
  }
}

function getTokopediaColumnAliases() {
  return {
    orderId: [
      'no invoice', 'nomor invoice', 'order number', 'invoice', 'no invoice',
      'nomor pesanan', 'no pesanan', 'order id', 'id pesanan', 'id order',
      'transaction id', 'no transaksi', 'nomor transaksi', 'invoice id',
      'invoice number', 'no faktur', 'nomor faktur', 'faktur id',
      'reference id', 'no referensi', 'order reference', 'referensi pesanan',
      'nomor inv', 'no inv', 'order no', 'no order',
      'kode pesanan', 'kode order', 'kode transaksi', 'kode invoice',
      'id tagihan', 'nomor tagihan', 'order #', 'order#',
      'order id tokopedia', 'no. invoice tokopedia', 'nomor invoice tokopedia',
      'pesanan id', 'no pemesanan'
    ],
    productName: [
      'nama produk', 'product name', 'produk tokopedia', 'nama barang',
      'nama barang tokopedia', 'judul produk', 'judul barang',
      'item name', 'item tokopedia', 'nama item', 'produk',
      'deskripsi produk', 'nama variasi', 'varian', 'varian tokopedia',
      'tipe produk tokopedia', 'nama produk tokopedia', 'barang',
      'nama barang terjual', 'sku produk', 'barang yang dijual',
      'nama item produk', 'goods name', 'merchandise name'
    ],
    sku: [
      'nomor sku', 'sku toko', 'sku', 'seller sku', 'kode sku',
      'kode barang', 'kode produk', 'kode item', 'kode artikel',
      'item code', 'product code', 'article code', 'merchant sku',
      'shop sku', 'barcode', 'ean', 'upc', 'kode gudang',
      'kodebarang', 'product sku', 'item sku', 'kode varian',
      'variant sku', 'sku id', 'nomor sku tokopedia', 'sku toko tokopedia',
      'kode variasi', 'kode item tokopedia'
    ],
    productPrice: ['harga jual (rp)', 'harga awal produk (idr)', 'harga awal produk', 'harga awal (idr)'],
    settlementAmount: ['total pendapatan bersih', 'total pendapatan', 'total dana diterima penjual', 'total dana diterima', 'dana diterima penjual'],
    shippingFee: [
      'ongkir diteruskan ke kurir', 'ongkos kirim',
      'ongkir ke kurir', 'ongkos kirim kurir',
      'biaya pengiriman kurir', 'actual shipping fee',
      'seller shipping fee', 'shipping fee paid by seller',
      'courier shipping fee', 'est shipping fee',
      'ongkir yang diteruskan oleh shopee ke jasa kirim',
      'ongkir diteruskan', 'ongkir aktual',
      'ongkir aktual ekspedisi', 'ongkir ekspedisi', 'ongkir kurir',
      'ongkir sesungguhnya', 'biaya kirim aktual',
      'ongkos kirim dibebankan ke penjual', 'ongkir ditanggung penjual',
      'biaya pengiriman atual', 'biaya pengiriman aktual',
      'shipping fee', 'shipping fee tokopedia',
      'shipping fee charged by logistics', 'ongkir diteruskan ke jasa kirim'
    ],
    buyerShipping: [
      'ongkir dibayar pembeli', 'ongkir pembeli',
      'biaya ongkir pembeli', 'ongkir yang dibayar pembeli',
      'ongkir yang dibayar oleh pembeli', 'biaya kirim dibayar pembeli',
      'ongkos kirim pembeli', 'customer shipping fee',
      'buyer shipping fee', 'shipping fee paid by buyer',
      'shipping paid by customer', 'pendapatan ongkir',
      'biaya pengiriman pembeli', 'biaya pengiriman dibayar pembeli',
      'ongkos kirim yang dibayar pembeli', 'ongkir pembeli (idr)',
      'ongkir dibayar pembeli (idr)', 'biaya ongkir pembeli (idr)',
      'customer paid shipping', 'buyer paid shipping fee',
      'shipping fee subsidy', 'subsidi ongkir'
    ],
    resi: ['resi', 'tracking number', 'no resi', 'nomor resi', 'awb'],
    // Kolom biaya/potongan Tokopedia (untuk deductionBreakdownMap)
    diskonProduk: [
      'diskon produk', 'diskon penjual', 'diskon produk penjual',
      'diskon produk penjual (idr)', 'diskon produk (rp)',
      'total diskon produk', 'diskon dari penjual',
      'diskon dari shopee', 'paket diskon', 'bundle deal discount',
      'diskon nominal', 'diskon seller', 'promo penjual',
      'potongan diskon', 'potongan harga'
    ],
    biayaLayanan: [
      'biaya layanan', 'biaya layanan tokopedia',
      'biaya layanan tokopedia (idr)', 'biaya layanan tokopedia baru',
      'service fee', 'service fee tokopedia', 'biaya layanan baru',
      'biaya administrasi', 'administrasi fee'
    ],
    biayaBebasOngkir: [
      'biaya bebas ongkir', 'biaya layanan bebas ongkir',
      'biaya layanan bebas ongkir (idr)', 'biaya gratis ongkir',
      'free shipping fee', 'shipping subsidy', 'subsidi ongkir',
      'biaya layanan bebas ongkir baru'
    ],
    voucherPenjual: [
      'voucher penjual', 'nilai voucher toko terpakai',
      'voucher toko terpakai', 'voucher toko', 'kode voucher toko',
      'nilai voucher', 'voucher nilai', 'promo voucher',
      'diskon voucher', 'potongan voucher'
    ],
    biayaTransaksi: [
      'biaya transaksi', 'biaya transaksi pembayaran',
      'biaya transaksi pembayaran (idr)', 'biaya pembayaran',
      'transaction fee', 'payment fee', 'mdr',
      'biaya pemrosesan', 'order processing fee'
    ],
    biayaOngkirRetur: [
      'biaya ongkir pengembalian', 'biaya ongkir pengembalian barang',
      'biaya ongkir pengembalian barang (idr)', 'biaya retur',
      'ongkir retur', 'biaya pengiriman retur', 'ongkos kirim retur',
      'return shipping fee', 'shipping return fee',
      'biaya pengiriman pengembalian', 'ongkir pengembalian'
    ],
    potonganKomisi: [
      'potongan komisi', 'biaya komisi', 'komisi',
      'potongan komisi tokopedia', 'biaya komisi tokopedia',
      'komisi tokopedia', 'commission fee', 'commission fee tokopedia',
      'platform commission', 'platform commission toktok'
    ],
    biayaPowerMerchant: [
      'biaya layanan power merchant', 'biaya layanan power merchant / mall',
      'power merchant fee', 'biaya power merchant',
      'biaya layanan mall', 'mall service fee'
    ],
    biayaAsuransi: [
      'biaya asuransi', 'biaya asuransi pengiriman',
      'biaya asuransi pengiriman (idr)', 'asuransi',
      'asuransi pengiriman', 'biaya asuransi transport',
      'insurance', 'shipping insurance'
    ],
    biayaPromo: [
      'biaya layanan promo', 'biaya layanan promo / cashback',
      'biaya promo', 'promo fee', 'cashback fee',
      'biaya cashback', 'biaya layanan cashback'
    ],
    biayaLainnya: [
      'biaya lainnya', 'biaya lain-lain', 'biaya lain',
      'miscellaneous fee', 'other fee', 'lainnya',
      'biaya tambahan', 'biaya tambahan lain'
    ],
    potonganLainnya: [
      'potongan lainnya', 'potongan lain', 'other deduction',
      'deduction lainnya', 'biaya potongan lain'
    ],
    diskonLainnya: [
      'diskon lainnya', 'diskon lain', 'other discount',
      'additional discount', 'diskon tambahan'
    ],
    biayaCOD: [
      'biaya cod', 'biaya pembayaran cod', 'cod fee',
      'cash on delivery fee', 'biaya cod (idr)'
    ],
    // Kolom tambahan untuk masa depan
    biayaLayananTokopedia: ['biaya layanan tokopedia', 'service fee tokopedia'],
    biayaKomisiTokopedia: ['biaya komisi tokopedia', 'komisi tokopedia'],
    biayaAdminTokopedia: ['biaya admin tokopedia', 'administrasi tokopedia'],
    biayaPackingTokopedia: ['biaya packing tokopedia', 'packing fee tokopedia'],
    biayaAsuransiTokopedia: ['biaya asuransi tokopedia', 'asuransi tokopedia'],
    biayaPromoTokopedia: ['biaya promo tokopedia', 'promo tokopedia'],
    potonganSeller: ['potongan seller', 'seller deduction', 'potongan penjual'],
    potonganPlatform: ['potongan platform', 'platform deduction'],
    biayaLainTokopedia: ['biaya lain tokopedia', 'other fee tokopedia']
  }
}

function getLazadaColumnAliases() {
  return {
    orderId: ['order number', 'order number lazada'],
    productName: ['item name', 'product name lazada'],
    sku: ['seller sku', 'seller sku lazada'],
    settlementAmount: [
      'payout amount', 'payout amount lazada', 'dana cair', 'dana bersih',
      'dana bersih cair', 'total dana cair', 'total dana cair bersih',
      'dana dilepas', 'total dana dilepas', 'dana masuk', 'dana masuk saldo',
      'dana masuk rekening', 'total pencairan', 'nilai pencairan',
      'pembayaran bersih', 'total diterima', 'diterima penjual',
      'penerimaan', 'total penerimaan', 'diterima', 'net sales',
      'net revenue', 'net income', 'net profit', 'net settlement',
      'total settlement', 'total settlement amount', 'settlement amount',
      'release amount', 'net payout', 'remittance', 'net remittance',
      'seller payout', 'final settlement', 'transfer amount',
      'net settlement amount', 'total payout amount', 'pendapatan marketplace',
      'pendapatan toko', 'total income lazada'
    ],
    shippingFee: [
      'shipping fee charged by lazada', 'shipping fee paid by customer',
      'actual shipping fee', 'seller shipping fee', 'shipping fee paid by seller',
      'courier shipping fee', 'est shipping fee', 'ongkir aktual',
      'ongkir ekspedisi', 'ongkir kurir', 'biaya pengiriman kurir',
      'biaya pengiriman aktual', 'ongkos kirim dibebankan ke penjual',
      'ongkir ditanggung penjual', 'ongkir diteruskan', 'ongkos kirim',
      'biaya pengiriman', 'shipping fee lazada', 'ongkir lazada'
    ],
    platformCommission: [
      'commission fee', 'commission fee lazada', 'biaya komisi lazada',
      'komisi lazada', 'potongan komisi lazada', 'platform commission lazada'
    ],
    affiliateCommission: [],
    refund: ['refund', 'pengembalian dana', 'dana dikembalikan'],
    productPrice: ['paid price', 'harga jual', 'gross sales', 'total harga jual',
      'product price', 'price', 'harga barang', 'total harga barang'],
    quantity: ['qty', 'jumlah', 'jumlah barang', 'kuantitas', 'quantity'],
    buyerShipping: [
      'shipping fee paid by customer', 'ongkir dibayar pembeli',
      'ongkir pembeli', 'biaya ongkir pembeli', 'ongkir yang dibayar pembeli',
      'biaya kirim dibayar pembeli', 'ongkos kirim pembeli',
      'shipping fee paid by buyer', 'shipping paid by customer',
      'pendapatan ongkir', 'biaya pengiriman pembeli',
      'ongkos kirim yang dibayar pembeli', 'ongkir pembeli (idr)',
      'ongkir dibayar pembeli (idr)', 'customer paid shipping',
      'buyer paid shipping fee', 'shipping fee subsidy', 'subsidi ongkir'
    ],
    resi: ['resi', 'tracking number', 'awb', 'no resi', 'nomor resi']
  }
}

const BUKALAPAK_COLUMN_ALIASES = {
  orderId: ['kode transaksi', 'kode transaksi bukalapak', 'id tagihan', 'nomor tagihan'],
  productName: ['nama barang', 'nama barang bukalapak', 'judul barang'],
  sku: ['sku'],
  settlementAmount: [
    'total dana diterima', 'dana remit', 'dana remit seller', 'total remit',
    'pencairan dana', 'dana cair', 'dana bersih', 'dana bersih cair',
    'total dana cair', 'total dana cair bersih', 'dana dilepas',
    'total dana dilepas', 'dana masuk', 'dana masuk saldo',
    'dana masuk rekening', 'total pencairan', 'nilai pencairan',
    'pembayaran bersih', 'total diterima', 'diterima penjual',
    'penerimaan', 'total penerimaan', 'diterima', 'net sales',
    'net revenue', 'net income', 'net profit', 'net settlement',
    'total settlement', 'total settlement amount', 'settlement amount',
    'release amount', 'net payout', 'remittance', 'net remittance',
    'seller payout', 'final settlement', 'transfer amount',
    'net settlement amount', 'total payout amount', 'pendapatan marketplace',
    'pendapatan toko', 'total income bukalapak'
  ],
  shippingFee: [
    'ongkos kirim pembeli', 'ongkos kirim kurir',
    'actual shipping fee', 'seller shipping fee', 'shipping fee paid by seller',
    'courier shipping fee', 'est shipping fee', 'ongkir aktual',
    'ongkir ekspedisi', 'ongkir kurir', 'biaya pengiriman kurir',
    'biaya pengiriman aktual', 'ongkos kirim dibebankan ke penjual',
    'ongkir ditanggung penjual', 'ongkir diteruskan', 'ongkos kirim',
    'biaya pengiriman', 'shipping fee bukalapak', 'ongkir bukalapak'
  ],
  platformCommission: [
    'biaya komisi bukalapak', 'biaya komisi', 'potongan super seller',
    'biaya super seller', 'potongan komisi bukalapak',
    'commission fee bukalapak', 'komisi bukalapak',
    'platform commission bukalapak'
  ],
  affiliateCommission: [],
  refund: ['refund', 'pengembalian dana', 'dana dikembalikan'],
  productPrice: [
    'harga barang', 'total harga barang', 'harga jual', 'gross sales',
    'total harga jual', 'product price', 'price', 'harga jual bukalapak',
    'total penjualan bukalapak'
  ],
  quantity: ['jumlah', 'jumlah barang', 'kuantitas', 'quantity', 'terjual'],
  buyerShipping: [
    'ongkos kirim pembeli', 'ongkir dibayar pembeli', 'ongkir pembeli',
    'biaya ongkir pembeli', 'ongkir yang dibayar pembeli',
    'biaya kirim dibayar pembeli', 'ongkos kirim pembeli',
    'shipping fee paid by buyer', 'shipping paid by customer',
    'pendapatan ongkir', 'biaya pengiriman pembeli',
    'ongkos kirim yang dibayar pembeli', 'ongkir pembeli (idr)',
    'ongkir dibayar pembeli (idr)', 'customer paid shipping',
    'buyer paid shipping fee', 'shipping fee subsidy', 'subsidi ongkir'
  ],
  resi: ['resi', 'tracking number', 'no resi', 'nomor resi'],
  // Potongan tambahan Bukalapak
  adminFee: ['biaya admin transaksi'],
  promoFee: ['biaya fitur promosi'],
  voucher: ['voucher lapak']
}

function getBlibliColumnAliases() {
  return {
    orderId: ['nomor pesanan', 'order id', 'id pesanan', 'no order'],
    productName: ['nama produk', 'product name', 'produk', 'item name'],
    sku: ['merchant sku', 'blibli sku', 'sku', 'seller sku'],
    settlementAmount: [
      'dana diterima', 'net settlement', 'total diterima', 'settlement amount',
      'payout amount', 'dana cair', 'dana bersih', 'dana bersih cair',
      'total dana cair', 'total dana cair bersih', 'dana dilepas',
      'total dana dilepas', 'dana masuk', 'dana masuk saldo',
      'dana masuk rekening', 'total pencairan', 'nilai pencairan',
      'pembayaran bersih', 'total diterima', 'diterima penjual',
      'penerimaan', 'total penerimaan', 'diterima', 'net sales',
      'net revenue', 'net income', 'net profit', 'net settlement',
      'total settlement', 'total settlement amount', 'release amount',
      'net payout', 'remittance', 'net remittance', 'seller payout',
      'final settlement', 'transfer amount', 'net settlement amount',
      'total payout amount', 'pendapatan marketplace', 'pendapatan toko',
      'total dana diterima blibli', 'settlement amount blibli',
      'pendapatan bersih', 'total dana diterima / settlement'
    ],
    shippingFee: [
      'ongkir', 'shipping fee', 'biaya kirim', 'fulfillment fee',
      'actual shipping fee', 'seller shipping fee', 'shipping fee paid by seller',
      'courier shipping fee', 'est shipping fee', 'ongkir aktual',
      'ongkir ekspedisi', 'ongkir kurir', 'biaya pengiriman kurir',
      'biaya pengiriman aktual', 'ongkos kirim dibebankan ke penjual',
      'ongkir ditanggung penjual', 'ongkir diteruskan', 'ongkos kirim',
      'biaya pengiriman', 'shipping fee blibli', 'ongkir blibli'
    ],
    platformCommission: [
      'potongan komisi', 'commission fee', 'biaya komisi', 'komisi',
      'potongan komisi blibli', 'commission fee blibli', 'biaya komisi blibli',
      'komisi blibli', 'platform commission blibli'
    ],
    affiliateCommission: [],
    refund: ['pengembalian', 'refund', 'retur', 'returned', 'dana dikembalikan'],
    productPrice: [
      'harga jual', 'gross sales', 'total harga jual', 'product price', 'price',
      'harga jual blibli', 'gross sales blibli', 'total harga jual blibli',
      'harga satuan', 'harga satuan (rp)', 'unit price', 'item price',
      'total harga produk', 'total harga produk (rp)', 'total product price',
      'gross amount', 'harga barang', 'total harga barang'
    ],
    quantity: ['jumlah', 'qty', 'quantity', 'kuantitas', 'jumlah blibli',
      'qty blibli', 'jumlah barang', 'qty order', 'terjual'],
    buyerShipping: [
      'ongkir pembeli', 'buyer shipping', 'ongkir dibayar pembeli',
      'ongkir pembeli', 'biaya ongkir pembeli', 'ongkir yang dibayar pembeli',
      'biaya kirim dibayar pembeli', 'ongkos kirim pembeli',
      'shipping fee paid by buyer', 'shipping paid by customer',
      'pendapatan ongkir', 'biaya pengiriman pembeli',
      'ongkos kirim yang dibayar pembeli', 'ongkir pembeli (idr)',
      'ongkir dibayar pembeli (idr)', 'customer paid shipping',
      'buyer paid shipping fee', 'shipping fee subsidy', 'subsidi ongkir'
    ],
    resi: ['resi', 'tracking number', 'awb', 'no resi', 'nomor resi'],
    orderStatus: ['terkirim', 'delivered', 'settled', 'pengembalian', 'returned', 'dibatalkan', 'cancelled', 'status'],
    shippingDeduction: ['subsidi ongkir', 'shipping subsidy', 'potongan ongkir'],
    transactionFee: ['biaya transaksi', 'transaction fee'],
    tax: ['pajak', 'tax'],
    sellerDiscount: ['diskon penjual', 'seller discount'],
    platformFee: ['biaya platform', 'platform fee'],
  }
}

function getZaloraColumnAliases() {
  return {
    orderId: ['order number', 'order no', 'order id', 'nomor pesanan'],
    productName: ['item name', 'product name', 'nama produk', 'produk'],
    sku: ['seller sku', 'zalora sku', 'sku', 'merchant sku'],
    settlementAmount: [
      'payout amount', 'net payout', 'settlement amount', 'total diterima',
      'dana diterima', 'dana cair', 'dana bersih', 'dana bersih cair',
      'total dana cair', 'total dana cair bersih', 'dana dilepas',
      'total dana dilepas', 'dana masuk', 'dana masuk saldo',
      'dana masuk rekening', 'total pencairan', 'nilai pencairan',
      'pembayaran bersih', 'total diterima', 'diterima penjual',
      'penerimaan', 'total penerimaan', 'diterima', 'net sales',
      'net revenue', 'net income', 'net profit', 'net settlement',
      'total settlement', 'total settlement amount', 'release amount',
      'net payout', 'remittance', 'net remittance', 'seller payout',
      'final settlement', 'transfer amount', 'net settlement amount',
      'total payout amount', 'pendapatan marketplace', 'pendapatan toko',
      'total income zalora', 'payout amount zalora', 'net payout zalora',
      'settlement amount zalora'
    ],
    shippingFee: [
      'shipping fee', 'ongkir', 'fulfillment fee', 'biaya kirim',
      'actual shipping fee', 'seller shipping fee', 'shipping fee paid by seller',
      'courier shipping fee', 'est shipping fee', 'ongkir aktual',
      'ongkir ekspedisi', 'ongkir kurir', 'biaya pengiriman kurir',
      'biaya pengiriman aktual', 'ongkos kirim dibebankan ke penjual',
      'ongkir ditanggung penjual', 'ongkir diteruskan', 'ongkos kirim',
      'biaya pengiriman', 'shipping fee zalora', 'ongkir zalora'
    ],
    platformCommission: [
      'commission', 'komisi', 'biaya komisi', 'potongan komisi',
      'commission zalora', 'komisi zalora', 'zalora commission fee',
      'zalora komisi', 'potongan komisi zalora', 'platform commission zalora'
    ],
    affiliateCommission: [],
    refund: ['returned', 'refund', 'pengembalian', 'retur', 'dana dikembalikan'],
    productPrice: [
      'unit price', 'paid price', 'item price', 'harga jual', 'price',
      'unit price zalora', 'paid price zalora', 'item price zalora',
      'gross sales', 'total harga jual', 'product price', 'harga barang',
      'total harga barang', 'harga jual zalora'
    ],
    quantity: ['quantity', 'qty', 'jumlah', 'kuantitas', 'quantity zalora',
      'qty zalora', 'jumlah barang', 'qty order', 'terjual'],
    buyerShipping: [
      'shipping fee paid by customer', 'ongkir pembeli', 'buyer shipping',
      'ongkir dibayar pembeli', 'ongkir pembeli', 'biaya ongkir pembeli',
      'ongkir yang dibayar pembeli', 'biaya kirim dibayar pembeli',
      'ongkos kirim pembeli', 'shipping fee paid by buyer',
      'shipping paid by customer', 'pendapatan ongkir',
      'biaya pengiriman pembeli', 'ongkos kirim yang dibayar pembeli',
      'ongkir pembeli (idr)', 'ongkir dibayar pembeli (idr)',
      'customer paid shipping', 'buyer paid shipping fee',
      'shipping fee subsidy', 'subsidi ongkir'
    ],
    resi: ['resi', 'tracking number', 'awb', 'no resi', 'nomor resi'],
    orderStatus: ['delivered', 'completed', 'returned', 'canceled', 'cancelled', 'status'],
    shippingDeduction: ['shipping fee deduction', 'potongan ongkir'],
    transactionFee: ['payment fee', 'biaya transaksi', 'transaction fee'],
    tax: ['pajak', 'tax'],
    sellerDiscount: ['diskon penjual', 'seller discount'],
    platformFee: ['biaya platform', 'platform fee'],
  }
}

const BLIBLI_COLUMN_ALIASES = getBlibliColumnAliases()
const ZALORA_COLUMN_ALIASES = getZaloraColumnAliases()

const TIKTOK_COLUMN_ALIASES = getTikTokColumnAliases()
const TOKOPEDIA_COLUMN_ALIASES = getTokopediaColumnAliases()
const LAZADA_COLUMN_ALIASES = getLazadaColumnAliases()

// ---------- Kamus Alias Khusus Shopee (Isolasi - Hanya Jalur Shopee) ----------
// Deep-copy ALIASES (global) lalu tambahkan variasi Shopee (ID & EN) tanpa duplikasi.
// Tidak mengubah ALIASES global maupun kamus marketplace lain (TikTok, Tokopedia, Lazada, Blibli).
function getShopeeColumnAliases() {
  const sh = {}
  for (const [key, list] of Object.entries(ALIASES)) sh[key] = [...list]

  const _add = (key, list) => {
    if (!sh[key]) sh[key] = []
    for (const a of list) {
      const na = String(a).toLowerCase().trim()
      if (!sh[key].some(x => String(x).toLowerCase().trim() === na)) sh[key].push(a)
    }
  }

  // --- Order ID / Nomor Pesanan ---
  _add('orderId', [
    'No. Pesanan', 'Nomor Pesanan', 'Order ID', 'Order SN', 'Order Number',
    'no pesanan', 'nomor pesanan', 'no order', 'nomor order', 'order id',
    'id pesanan', 'id order', 'transaction id', 'no transaksi', 'nomor transaksi',
    'invoice id', 'invoice number', 'no invoice', 'nomor invoice', 'reference id',
    'no referensi', 'order reference', 'referensi pesanan', 'order no', 'no order',
    'kode pesanan', 'kode order', 'kode transaksi', 'kode invoice',
    'order #', 'order#', 'order id shopee', 'no. pesanan shopee',
    'nomor pesanan shopee', 'pesanan id', 'no pemesanan'
  ])

  // --- Tanggal / Waktu (kunci baru, tidak ada di ALIASES global) ---
  sh['tanggalWaktu'] = [
    'Tanggal Dana Dilepaskan', 'Waktu Pesanan Dibuat', 'Waktu Pesanan Selesai',
    'Waktu Pembayaran Dilakukan', 'Payout Completed Time', 'Order Creation Date',
    'Order Complete Time', 'Release Time'
  ]

  // --- Harga Bruto / Omzet Kotor ---
  _add('productPrice', [
    'Harga Asli Produk', 'Harga Awal', 'Total Harga Produk', 'Original Product Price',
    'Original Price', 'Product Subtotal', 'Merchandise Subtotal',
    'harga jual', 'harga jual produk', 'harga produk', 'total harga produk',
    'subtotal produk', 'gross sales', 'gross revenue', 'total revenue',
    'item price', 'unit price', 'selling price', 'original price',
    'order amount', 'merchandise subtotal', 'product subtotal', 'sales amount',
    'harga jual shopee', 'harga produk shopee', 'total penjualan shopee'
  ])

  // --- Diskon Produk ---
  _add('sellerDiscount', [
    'Total Diskon Produk', 'Diskon Produk dari Shopee', 'Total Diskon', 'Diskon Dari Penjual',
    'Diskon Dari Shopee', 'Paket Diskon', 'Paket Diskon (Diskon dari Penjual)',
    'Paket Diskon (Diskon dari Shopee)', 'Product Discount', 'Seller Discount',
    'Shopee Discount', 'Bundle Deal Discount',
    'diskon produk', 'diskon penjual', 'diskon produk shopee',
    'diskon produk (rp)', 'total diskon produk', 'diskon dari penjual',
    'diskon dari shopee', 'potongan diskon', 'potongan harga'
  ])

  // --- Pengembalian Dana (Refund) ---
  _add('refund', [
    'Jumlah Pengembalian Dana ke Pembeli', 'Pengembalian Dana', 'Total Pengembalian Dana',
    'Refund Amount', 'Buyer Refund Amount', 'Return Refund Amount',
    'dana dikembalikan', 'biaya pengembalian', 'biaya ongkir pengembalian barang',
    'biaya ongkir pengembalian', 'ongkir retur', 'biaya retur',
    'return shipping fee', 'shipping return fee', 'ongkos kirim retur',
    'biaya pengiriman retur', 'biaya pengiriman pengembalian', 'ongkir pengembalian'
  ])

  // --- Voucher & Koin Penjual ---
  _add('voucher', [
    'Voucher Ditanggung Penjual', 'Cashback Koin Ditanggung Penjual', 'Cashback Koin',
    'Promo Gratis Ongkir dari Penjual', 'Seller Voucher', 'Voucher Sponsored by Seller',
    'Coin Cashback Sponsored by Seller', 'Seller Coin Cashback',
    'voucher penjual', 'nilai voucher toko terpakai', 'voucher toko terpakai',
    'voucher toko', 'kode voucher toko', 'nilai voucher', 'voucher nilai',
    'promo voucher', 'diskon voucher', 'potongan voucher'
  ])

  // --- Ongkir Diteruskan ke Kurir (Shipping Fee / Actual Shipping) ---
  _add('shippingFee', [
    'Ongkir yang Diteruskan oleh Shopee ke Jasa Kirim', 'Actual Shipping Fee',
    'Shipping Fee Charged by Logistic', 'ongkir diteruskan ke kurir',
    'ongkos kirim', 'ongkir ke kurir', 'ongkos kirim kurir',
    'biaya pengiriman kurir', 'seller shipping fee', 'shipping fee paid by seller',
    'courier shipping fee', 'est shipping fee', 'ongkir aktual',
    'ongkir ekspedisi', 'ongkir kurir', 'biaya pengiriman kurir',
    'ongkos kirim dibebankan ke penjual', 'ongkir ditanggung penjual',
    'biaya pengiriman aktual', 'biaya pengiriman atual',
    'shipping fee', 'shipping fee shopee', 'shipping fee charged by logistics',
    'ongkir diteruskan ke jasa kirim', 'ongkir diteruskan',
    'ongkir yang diteruskan oleh shopee ke jasa kirim'
  ])
  _add('buyerShipping', [
    'Ongkir Dibayar Pembeli', 'Ongkos Kirim Dibayar oleh Pembeli',
    'Buyer Paid Shipping Fee', 'Shipping Fee Paid by Buyer',
    'ongkir dibayar pembeli', 'ongkir pembeli', 'biaya ongkir pembeli',
    'ongkir yang dibayar pembeli', 'ongkir yang dibayar oleh pembeli',
    'biaya kirim dibayar pembeli', 'ongkos kirim pembeli',
    'shipping fee paid by buyer', 'shipping paid by customer',
    'pendapatan ongkir', 'biaya pengiriman pembeli',
    'biaya pengiriman dibayar pembeli', 'ongkos kirim yang dibayar pembeli',
    'ongkir pembeli (idr)', 'ongkir dibayar pembeli (idr)',
    'biaya ongkir pembeli (idr)', 'customer paid shipping',
    'buyer paid shipping fee', 'shipping fee subsidy', 'subsidi ongkir',
    'biaya pengiriman pembeli'
  ])
  _add('shippingDifference', [
    'Estimasi Potongan Biaya Pengiriman', 'Perkiraan Ongkos Kirim',
    'selisih ongkir', 'selisih ongkos kirim', 'ongkir selisih',
    'shipping difference', 'shipping discrepancy', 'net shipping'
  ])

  // --- Ongkir Retur / Biaya Hangus Retur ---
  _add('refund', [
    'Ongkos Kirim Pengembalian Barang', 'Pengembalian Biaya Kirim', 'Return Shipping Fee',
    'Failed Delivery Shipping Fee'
  ])

  // --- Biaya Administrasi, Layanan, Transaksi & Komisi ---
  _add('adminFee', ['Biaya Administrasi', 'Admin Fee', 'Administration Fee'])
  _add('serviceFee', ['Biaya Layanan', 'Service Fee'])
  _add('transactionFee', ['Biaya Transaksi', 'Transaction Fee'])
  _add('amsCommission', ['Biaya Komisi AMS', 'AMS Commission Fee'])
  _add('premium', ['Premi', 'Insurance Premium'])
  _add('orderProcessFee', ['Biaya Pemrosesan Pesanan', 'Order Processing Fee'])
  _add('platformFee', ['Biaya Program', 'Program Fee'])

  // --- Dana Bersih Cair / Total Penghasilan ---
  _add('settlementAmount', [
    'Total Penghasilan', 'Total Pembayaran', 'Total Released Amount',
    'Total Settlement Amount', 'Net Income', 'Escrow Amount',
    'dana cair', 'dana bersih', 'dana bersih cair', 'total dana cair',
    'total dana cair bersih', 'dana dilepas', 'total dana dilepas',
    'dana masuk', 'dana masuk saldo', 'dana masuk rekening',
    'total pencairan', 'nilai pencairan', 'pembayaran bersih',
    'total diterima', 'diterima penjual', 'penerimaan',
    'total penerimaan', 'diterima', 'net sales', 'net revenue',
    'net income', 'net profit', 'net settlement',
    'total settlement', 'total settlement amount', 'settlement amount',
    'release amount', 'payout amount', 'net payout', 'remittance',
    'net remittance', 'seller payout', 'final settlement',
    'transfer amount', 'net settlement amount', 'total payout amount',
    'pendapatan marketplace', 'pendapatan toko', 'total income shopee',
    'total penghasilan shopee', 'settlement amount shopee',
    'pendapatan bersih', 'pendapatan netto'
  ])

  return sh
}

const SHOPEE_COLUMN_ALIASES = getShopeeColumnAliases()

const MARKETPLACE_ALIASES = {
  shopee: SHOPEE_COLUMN_ALIASES,
  tiktok: TIKTOK_COLUMN_ALIASES,
  tokopedia: TOKOPEDIA_COLUMN_ALIASES,
  lazada: LAZADA_COLUMN_ALIASES,
  bukalapak: BUKALAPAK_COLUMN_ALIASES,
  blibli: BLIBLI_COLUMN_ALIASES,
  zalora: ZALORA_COLUMN_ALIASES,
}

// Marketplace-specific column header names for example file download and lookup
const MARKETPLACE_COLUMNS = {
  shopee: [
    'No. Pesanan', 'Nama Produk', 'SKU', 'Jumlah Terjual',
    'Harga Asli Produk', 'Diskon Penjual', 'Biaya Administrasi',
    'Biaya Layanan Gratis Ongkir XTRA', 'Biaya Transaksi',
    'Ongkir Dibayar Pembeli', 'Estimasi Ongkir Jasa Kirim',
    'Pengembalian Dana', 'Total Penghasilan',
  ],
  tiktok: [
    'Order ID', 'Product Name', 'SKU', 'Quantity',
    'Settlement Amount', 'Shipping Fee', 'Platform Commission',
    'Affiliate Commission', 'Refund', 'Product Price',
    'Buyer Shipping', 'Resi',
  ],
  tokopedia: [
    'No Invoice', 'Nama Produk', 'SKU', 'Jumlah Terjual',
    'Harga Produk', 'Diskon', 'Biaya Administrasi',
    'Biaya Transaksi', 'Ongkir', 'Pengembalian',
    'Total Penghasilan', 'Resi',
  ],
  lazada: [
    'Order ID', 'Product Name', 'SKU', 'Quantity Sold',
    'Product Price', 'Seller Discount', 'Platform Fee',
    'Shipping Fee', 'Buyer Shipping', 'Refund',
    'Total Income', 'Tracking Number',
  ],
  bukalapak: [
    'Order ID', 'Product Name', 'SKU', 'Quantity',
    'Settlement Amount', 'Shipping Fee', 'Platform Commission',
    'Affiliate Commission', 'Refund', 'Product Price',
    'Buyer Shipping', 'Resi',
  ],
  blibli: [
    'Order ID', 'Product Name', 'SKU', 'Quantity',
    'Harga Jual', 'Potongan Komisi', 'Dana Diterima',
    'Ongkir', 'Resi', 'Status',
  ],
  zalora: [
    'Order Number', 'Item Name', 'SKU', 'Quantity',
    'Unit Price', 'Commission', 'Payout Amount',
    'Shipping Fee', 'Resi', 'Status',
  ],
}

/**
 * Get column aliases for a specific marketplace
 */
/**
 * Get column aliases for a specific marketplace
 */
function getMarketplaceAliases(marketplace) {
  if (marketplace === 'shopee') return SHOPEE_COLUMN_ALIASES
  return buildMergedAliases(marketplace)
}

function normalizeHeader(h) {
  // Ubah semua pemisah simbol (_ - . / \) menjadi spasi, lalu collapse spasi ganda
  // menjadi spasi tunggal agar header seperti "Gross_Product_Sales" cocok dengan
  // alias kamus "gross product sales".
  return String(h)
    .trim()
    .toLowerCase()
    .replace(/[_\-.\/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function scoreMatch(header, alias) {
  if (header === alias) return 100
  if (header.includes(alias)) return 85
  if (alias.includes(header)) return 70

  // Word overlap scoring with stemming-lite (remove common suffixes/prefixes)
  const hWords = header.split(' ').filter(Boolean)
  const aWords = alias.split(' ').filter(Boolean)

  // Exact word match overlap
  let overlap = hWords.filter(w => aWords.includes(w)).length
  if (overlap > 0) return 60 + overlap * 5

  // Partial word match (e.g., "ongkir" matches "ongkos-kirim")
  let partialOverlap = 0
  for (const hw of hWords) {
    for (const aw of aWords) {
      if (hw.length >= 4 && aw.length >= 4 && (hw.includes(aw) || aw.includes(hw))) {
        partialOverlap++
        break
      }
    }
  }
  if (partialOverlap > 0) return 45 + partialOverlap * 3

  return 0
}

function smartMapHeaders(rawHeaders, marketplace = 'auto') {
  const headers = rawHeaders.map(h => String(h).trim())
  const normalizedDeep = headers.map(normalizeHeaderDeep) // { cleanFull, cleanBase, original }
  const mapping = {}
  const usedIndices = new Set()

  // Kamus gabungan seluruh marketplace (auto maupun spesifik) agar deteksi
  // lintas marketplace selalu aktif.
  const aliases = (marketplace === 'shopee') ? SHOPEE_COLUMN_ALIASES : buildMergedAliases(marketplace)

  // Ambang keyakinan untuk kolom wajib (productPrice & settlementAmount).
  // Jika di bawah 80, dianggap tidak yakin +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ memicu Fallback Manual Mapping.
  const STRICT_CONFIDENCE = 80
  const REQUIRED_COLUMNS = ['productPrice', 'settlementAmount']
  const requiredColumnConfidence = {}

  // ============================================================================
  // FASE 1: Cocokkan setiap kunci kamus terhadap header menggunakan kedua
  // versi normalisasi (cleanFull & cleanBase) + aturan pola akar kata.
  // Kolom yang dikenal mendapatkan skor +ï¿½ï¿½Ç¦-ï¿½ 85 (alias eksak 100, substring 85,
  // pola akar kata 90), sehingga kotak kuning tidak muncul secara tidak perlu.
  // ============================================================================
  // Deteksi kolom kuantitas tingkat order (total item per keranjang/pesanan),
  // BUKAN kuantitas per item baris. Kolom seperti "Jumlah Produk di Pesan" /
  // "Total Quantity in Order" tidak boleh dipetakan sebagai quantity per-item.
  function isOrderLevelQtyColumn(header) {
    const h = String(header || '').toLowerCase()
    return /di pesan|in order|keranjang|cart|total quantity|total qty|jumlah produk di pesan/i.test(h)
  }

  for (const [key, aliasList] of Object.entries(aliases)) {
    let bestScore = 0
    let bestIdx = -1
    for (let i = 0; i < headers.length; i++) {
      if (usedIndices.has(i)) continue
      const { cleanFull, cleanBase } = normalizedDeep[i]

      // Jika key quantity, lewati kolom kuantitas tingkat order (total per keranjang/pesanan)
      if (key === 'quantity' && isOrderLevelQtyColumn(cleanFull)) continue

      // Jika key status/orderStatus, lewati kolom yang berisi kata waktu/tanggal
      // agar "Order settled time" (kolom tanggal) tidak salah dipetakan sebagai status.
      if ((key === 'status' || key === 'orderStatus') && /time|waktu|tanggal|date|created|paid|settled time/i.test(cleanFull)) continue

      // Jika key status/orderStatus, lewati kolom yang jelas adalah kolom biaya/refund/pengiriman
      // bukan kolom status (contoh: "Refunded customer shipping fee" bukan status).
      if ((key === 'status' || key === 'orderStatus') && /refund|shipping|fee|commission|discount|voucher|penyesuaian|adjustment|biaya|potongan|ongkir/i.test(cleanFull)) continue

      // Jika key sku, lewati kolom yang juga cocok sebagai nama produk (agar productName
      // bisa menggunakannya). Header seperti "SKU Name" sebaiknya untuk productName.
      if (key === 'sku' && /product name|nama produk|item name|nama barang|goods name|sku name/i.test(cleanFull)) continue

      // Pencocokan alias eksak terhadap kedua versi normalisasi
      for (const a of aliasList) {
        let score = scoreMatch(cleanFull, a)
        const scoreBase = scoreMatch(cleanBase, a)
        if (scoreBase > score) score = scoreBase
        if (score > bestScore) {
          bestScore = score
          bestIdx = i
        }
      }

      // Aturan pola akar kata (root word)
      const rule = ROOT_RULES[key]
      if (rule) {
        const rScore = Math.max(scoreRootRule(cleanFull, rule), scoreRootRule(cleanBase, rule))
        if (rScore > bestScore) {
          bestScore = rScore
          bestIdx = i
        }
      }
    }
    // Kolom wajib ambang 80; kolom lainnya ambang 85 (hanya kolom yang
    // benar-benar dikenal yang di-alias, agar tidak ada pencocokan akak).
    const threshold = REQUIRED_COLUMNS.includes(key) ? STRICT_CONFIDENCE : 85
    if (bestScore >= threshold && bestIdx >= 0) {
      mapping[key] = headers[bestIdx]
      usedIndices.add(bestIdx)
      if (REQUIRED_COLUMNS.includes(key)) {
        requiredColumnConfidence[key] = bestScore
      }
    } else if (REQUIRED_COLUMNS.includes(key)) {
      requiredColumnConfidence[key] = bestScore
    }
  }

  // ============================================================================
  // PASTIKAN productName SELALU TERMAP (threshold lebih rendah, tidak memicu kotak kuning)
  // Karena productName bukan required column, mungkin terlewat jika skor < 85.
  // Namun kita butuh nama produk untuk returnedOrders dan shippingDifferenceItems.
  // ============================================================================
  if (!mapping.productName) {
    const productAliasList = aliases.productName || []
    for (let i = 0; i < headers.length; i++) {
      if (usedIndices.has(i)) continue
      const { cleanFull, cleanBase } = normalizedDeep[i]
      for (const a of productAliasList) {
        let score = scoreMatch(cleanFull, a)
        const scoreBase = scoreMatch(cleanBase, a)
        if (scoreBase > score) score = scoreBase
        if (score >= 55 && score > 0) {  // threshold lebih rendah untuk productName
          mapping.productName = headers[i]
          usedIndices.add(i)
          break
        }
      }
      if (mapping.productName) break
    }
  }

  // ============================================================================
  // PRIORITAS shippingDifference atas shippingFee untuk kolom 'selisih'
  // Pastikan kolom seperti "Selisih Ongkos Kirim (Rp)" tidak di-alias sebagai
  // shippingFee (karena mengandung kata 'ongkos kirim') sebelum shippingDifference
  // dicek. Jika mapping.shippingFee menunjuk ke kolom yang mengandung 'selisih'
  // dan mapping.shippingDifference juga ada, lepaskan shippingFee dari kolom itu.
  // ============================================================================
  if (mapping.shippingFee && mapping.shippingDifference) {
    const sfCol = String(mapping.shippingFee || '').toLowerCase()
    const sdCol = String(mapping.shippingDifference || '').toLowerCase()
    if (sfCol === sdCol && sfCol.includes('selisih')) {
      delete mapping.shippingFee
      usedIndices.delete(headers.indexOf(mapping.shippingFee || ''))
    }
  }

  // ============================================================================
  // KUNCI PEMETAAN status untuk TikTok Shop (Universal)
  // Pastikan 'status' selalu memetakan ke 'Order status' / 'Status Pesanan',
  // bukan ke 'Type'. Jika keduanya ada di header, 'status' = Order status,
  // dan 'Type' dipetakan terpisah sebagai 'transactionType' untuk deteksi
  // baris non-produk (Logistics adjustment).
  // ============================================================================
  const _hasOrderStatusCol = headers.some(h => {
    const nh = normalizeHeader(h)
    return nh === 'order status' || nh === 'status pesanan' || nh === 'status order'
  })
  const _hasTypeCol = headers.some(h => {
    const nh = normalizeHeader(h)
    return nh === 'type' || nh === 'transaction type' || nh === 'order type'
  })
  if (_hasOrderStatusCol && _hasTypeCol) {
    const _orderStatusCol = headers.find(h => {
      const nh = normalizeHeader(h)
      return nh === 'order status' || nh === 'status pesanan' || nh === 'status order'
    })
    const _typeCol = headers.find(h => {
      const nh = normalizeHeader(h)
      return nh === 'type' || nh === 'transaction type' || nh === 'order type'
    })
    // Jika status saat ini menunjuk ke Type, ganti ke Order status
    if (mapping.status && _typeCol && String(mapping.status).trim().toLowerCase() === String(_typeCol).trim().toLowerCase()) {
      mapping.status = _orderStatusCol
    }
    // Map Type sebagai transactionType untuk deteksi baris non-produk
    if (_typeCol && !mapping.transactionType) {
      mapping.transactionType = _typeCol
    }
  }

  // Kumpulkan nama kolom yang sudah di-alias untuk deduplikasi
  const mappedColumnNames = new Set()
  for (const [key, colName] of Object.entries(mapping)) {
    if (!key.startsWith('cost_') && !key.startsWith('meta_')) {
      mappedColumnNames.add(normalizeHeader(colName))
    }
  }

  // ============================================================================
  // FASE 2: Sisa kolom nominal yang mengandung kata kunci potongan/beban
  // (biaya, fee, komisi, diskon, dll) +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ masuk ke rincian potongan (cost_*)
  // dan TIDAK pernah memicu kotak kuning.
  // ============================================================================
  for (let i = 0; i < headers.length; i++) {
    if (usedIndices.has(i)) continue
    const header = normalizedDeep[i].cleanFull
    const original = headers[i]

    // Skip jika terlalu mirip dengan kolom yang sudah di-alias (deduplikasi)
    let isDuplicate = false
    for (const mapped of mappedColumnNames) {
      if (header === mapped || header.includes(mapped) || mapped.includes(header)) {
        isDuplicate = true
        break
      }
      const hWords = header.split(' ').filter(Boolean)
      const mWords = mapped.split(' ').filter(Boolean)
      const overlap = hWords.filter(w => mWords.includes(w) && w.length >= 3).length
      if (overlap > 0) { isDuplicate = true; break }
    }
    if (isDuplicate) continue

    // Blokir kolom non-finansial (tanggal/waktu/id/status/dll) agar tidak pernah
    // masuk sebagai cost_* / deductionBreakdown meski mengandung kata kunci biaya.
    if (!isNonFinancialColumn(header) && isCostHeader(header)) {
      mapping[`cost_${i}`] = original
      usedIndices.add(i)
    }
  }

  // ============================================================================
  // FASE 3: Metadata non-keuangan (daftar putih) +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ meta_*, diabaikan dari
  // unrecognizedColumns dan tidak pernah memicu kotak kuning.
  // ============================================================================
  for (let i = 0; i < headers.length; i++) {
    if (usedIndices.has(i)) continue
    const header = normalizedDeep[i].cleanFull
    if (isMetadataHeader(header)) {
      mapping[`meta_${i}`] = headers[i]
      usedIndices.add(i)
    }
  }

  return { mapping, headers, requiredColumnConfidence }
}

/* ============================================================================
   UNIVERSAL NUMBER PARSER - Anti-error format angka
   ============================================================================ */

/**
 * Parses virtually any number format into a clean Number.
 * Handles:
 *   - "Rp 150.000"       +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ 150000
 *   - "Rp150.000"        +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ 150000
 *   - "150.000"          +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ 150000
 *   - "150,000.00"       +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ 150000
 *   - "(15.000)"         +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ -15000   (accounting negative)
 *   - "-15000"           +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ -15000
 *   - "150000"           +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ 150000
 *   - null / undefined / "" +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ 0
 *   - Anything else      +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ 0 (never NaN)
 */
function parseNumberUniversal(val) {
  if (val === null || val === undefined || val === '') return 0
  if (typeof val === 'number') return isNaN(val) ? 0 : val

  const s = String(val).trim()
  if (s === '') return 0

  // Detect accounting-style negative: (15.000) +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ -15000
  let isNegative = /^\(\s*[\d.,]+\s*\)$/.test(s)

  // Remove all non-numeric chars except digits, comma, dot, minus
  let cleaned = s.replace(/[^0-9.,-]/g, '')

  // If accounting format detected, ensure negative sign
  if (isNegative && !cleaned.startsWith('-')) {
    cleaned = '-' + cleaned
  }

  // Indonesian format: "150.000" +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ thousand separator dot
  // US format: "150,000.00" +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ comma thousand, dot decimal
  // Strategy: remove dots (thousand sep), replace comma with dot (decimal)
  const hasDot = cleaned.includes('.')
  const hasComma = cleaned.includes(',')

  if (hasDot && hasComma) {
    // "1.234,56" (EU/ID) or "1,234.56" (US)
    // If last comma is after last dot +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ EU/ID: 1.234,56
    // If last dot is after last comma +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ US: 1,234.56
    const lastDot = cleaned.lastIndexOf('.')
    const lastComma = cleaned.lastIndexOf(',')
    if (lastComma > lastDot) {
      // EU/ID format: remove dots, replace comma with dot
      cleaned = cleaned.replace(/\./g, '').replace(',', '.')
    } else {
      // US format: remove commas, keep dot
      cleaned = cleaned.replace(/,/g, '')
    }
  } else if (hasDot && !hasComma) {
    // Could be "150.000" (ID thousand) or "150.00" (US decimal)
    // Heuristic: if dot is followed by exactly 2 digits at end +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ decimal
    // Otherwise +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ thousand separator, remove dots
    const parts = cleaned.split('.')
    if (parts.length === 2 && parts[1].length === 2 && parts[0].length <= 3) {
      // Likely decimal like "150.00"
      cleaned = parts.join('.')
    } else {
      // Thousand separator like "150.000" or "1.234.567"
      cleaned = cleaned.replace(/\./g, '')
    }
  } else if (hasComma && !hasDot) {
    // "150,000" +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ could be thousand (US) or decimal (EU)
    const parts = cleaned.split(',')
    if (parts.length === 2 && parts[1].length === 2) {
      // Decimal like "150,00"
      cleaned = parts.join('.')
    } else {
      // Thousand separator like "150,000"
      cleaned = cleaned.replace(/,/g, '')
    }
  }

  const n = parseFloat(cleaned)
  return isNaN(n) ? 0 : n
}

/**
 * Backward-compatible alias for existing callers
 */
function toNumber(val) {
  return parseNumberUniversal(val)
}

/* ============================================================================
   SMART HEADER ROW FINDER - Deteksi baris judul tabel otomatis
   ============================================================================ */

/**
 * Keywords yang menunjukkan baris adalah header tabel transaksi
 */
const HEADER_KEYWORDS = [
  'pesanan', 'order', 'invoice', 'produk', 'product', 'item',
  'harga', 'price', 'penghasilan', 'settlement', 'jumlah', 'qty',
  'sku', 'ongkir', 'commission', 'biaya', 'refund', 'retur',
  'resi', 'tracking', 'pembeli', 'buyer',
  // Ledger / mutasi saldo vertikal headers
  'kredit', 'debit', 'tipe', 'saldo', 'keterangan', 'nomor invoice',
  // Lazada Account Statement headers (single-amount format)
  'fee name', 'amount', 'transaction date',
  // Lazada Orders (74 kolom camelCase) headers
  'orderitemid', 'ordernumber', 'sellersku', 'itemname', 'paidprice', 'unitprice'
]

/**
 * Memindai baris pertama (maxRows) pada sheet untuk menemukan baris header
 * yang berisi kata kunci kolom transaksi. Mengembalikan index baris header
 * atau -1 jika tidak ditemukan.
 */
function findHeaderRow(sheet, maxRows = 20) {
  if (!sheet || !sheet['!ref']) return -1

  const range = XLSX.utils.decode_range(sheet['!ref'])
  const endRow = Math.min(range.e.r, maxRows - 1)

  for (let r = range.s.r; r <= endRow; r++) {
    let keywordHits = 0
    let totalCells = 0

    for (let c = range.s.c; c <= range.e.c; c++) {
      const cellAddress = XLSX.utils.encode_cell({ r, c })
      const cell = sheet[cellAddress]
      if (!cell) continue

      const val = String(cell.v !== undefined ? cell.v : cell.w || '').trim().toLowerCase()
      if (val === '') continue

      totalCells++
      for (const kw of HEADER_KEYWORDS) {
        if (val.includes(kw)) {
          keywordHits++
          break
        }
      }
    }

    // Jika lebih dari 30% sel pada baris ini mengandung keyword header
    if (totalCells >= 3 && keywordHits / totalCells >= 0.3) {
      return r
    }
  }

  return -1
}

/**
 * Membaca semua sheet dalam workbook dan mengembalikan data gabungan.
 * Sheet yang berisi 'Penyesuaian' atau 'Adjustment' akan ditangani secara khusus
 * untuk menambahkan data biaya penyesuaian ke dalam klaim.
 */
function scanAllSheets(workbook) {
  const allRecords = []
  const allHeaders = new Set()
  const sheetInfo = []
  let adjustmentRows = []
  let mainSheetName = null
  let mainSheetRecordCount = 0

  for (const sheetName of workbook.SheetNames) {
    const lowerName = sheetName.toLowerCase()

    // Abaikan sheet riwayat penarikan bank (Withdrawal / Penarikan)
    // agar tidak terhitung ganda dalam total dana cair.
    if (lowerName.includes('withdrawal') || lowerName.includes('penarikan')) {
      sheetInfo.push({ name: sheetName, type: 'withdrawal', headerRow: -1, recordCount: 0, skipped: true })
      continue
    }

    const sheet = workbook.Sheets[sheetName]
    // Untuk sheet Adjustment/Penyesuaian, pindai seluruh baris hingga akhir sheet
    // agar blok header kedua ("Adjustment ID" & "Related Order ID") dan blok
    // Withdrawal yang terletak di luar 20 baris pertama tetap terdeteksi.
    const headerRowIdx = findHeaderRow(sheet, lowerName.includes('penyesuaian') || lowerName.includes('adjustment') ? 1000000 : 20)

    if (headerRowIdx === -1) {
      // Sheet tanpa header yang terdeteksi, skip atau coba baca sebagai adjustment
      const lowerName = sheetName.toLowerCase()

      // Abaikan sheet riwayat penarikan bank (Withdrawal / Penarikan)
      if (lowerName.includes('withdrawal') || lowerName.includes('penarikan')) {
        sheetInfo.push({ name: sheetName, type: 'withdrawal', headerRow: -1, recordCount: 0, skipped: true })
        continue
      }

      // Jika sheet adalah Adjustment/Penyesuaian, tetap baca datanya meski header
      // tidak terdeteksi otomatis. Gunakan baris pertama sebagai header.
      if (lowerName.includes('penyesuaian') || lowerName.includes('adjustment')) {
        const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1')
        const adjRows = []
        for (let R = range.s.r; R <= range.e.r; ++R) {
          const row = []
          for (let C = range.s.c; C <= range.e.c; ++C) {
            const cell = sheet[XLSX.utils.encode_cell({ r: R, c: C })]
            if (cell) {
              row.push(cell.w !== undefined ? cell.w : cell.v !== undefined ? cell.v : '')
            } else {
              row.push('')
            }
          }
          adjRows.push(row)
        }
        if (adjRows.length > 1) {
          const adjHeaders = adjRows[0].map(h => String(h || '').trim())
          const adjRecords = adjRows.slice(1).map(row => {
            const obj = {}
            adjHeaders.forEach((h, i) => {
              if (h !== '') obj[h] = row[i] !== undefined ? row[i] : ''
            })
            return obj
          }).filter(obj => Object.keys(obj).length > 0)
          adjustmentRows.push(...adjRecords)
          sheetInfo.push({ name: sheetName, type: 'adjustment', headerRow: 0, recordCount: adjRecords.length })
        } else {
          sheetInfo.push({ name: sheetName, type: 'adjustment', headerRow: -1, recordCount: 0, skipped: true })
        }
        continue
      }

      // === Safety net: deteksi sheet ledger meskipun findHeaderRow gagal ===
      // Baca seluruh baris dan periksa apakah baris pertama mengandung header ledger
      const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1')
      const firstRow = []
      for (let C = range.s.c; C <= range.e.c; ++C) {
        const cell = sheet[XLSX.utils.encode_cell({ r: range.s.r, c: C })]
        if (cell) {
          firstRow.push(String(cell.w !== undefined ? cell.w : cell.v !== undefined ? cell.v : '').trim())
        } else {
          firstRow.push('')
        }
      }
      const firstRowTexts = firstRow.map(h => h.toLowerCase())
      const hasLedgerHeader = firstRowTexts.some(h =>
        h.includes('tipe transaksi') || h.includes('jenis transaksi') || h.includes('transaction type') || h.includes('tipe')
      ) && firstRowTexts.some(h =>
        h.includes('kredit') || h.includes('credit')
      ) && firstRowTexts.some(h =>
        h.includes('debit')
      ) && firstRowTexts.some(h =>
        h.includes('saldo akhir') || h.includes('saldo (rp)') || h.includes('balance') || h.includes('saldo')
      )

      if (hasLedgerHeader) {
        const ledgerRecords = []
        for (let R = range.s.r + 1; R <= range.e.r; ++R) {
          const row = []
          for (let C = range.s.c; C <= range.e.c; ++C) {
            const cell = sheet[XLSX.utils.encode_cell({ r: R, c: C })]
            if (cell) {
              row.push(cell.w !== undefined ? cell.w : cell.v !== undefined ? cell.v : '')
            } else {
              row.push('')
            }
          }
          ledgerRecords.push(row)
        }
        if (ledgerRecords.length > 0) {
          const ledgerHeaders = firstRow
          const ledgerObjRecords = ledgerRecords.map(row => {
            const obj = {}
            ledgerHeaders.forEach((h, i) => {
              if (h !== '') obj[h] = row[i] !== undefined ? row[i] : ''
            })
            return obj
          }).filter(obj => Object.keys(obj).length > 0)
          allRecords.push(...ledgerObjRecords)
          ledgerHeaders.forEach(h => allHeaders.add(h))
          if (!mainSheetName || ledgerObjRecords.length > mainSheetRecordCount) {
            mainSheetName = sheetName
            mainSheetRecordCount = ledgerObjRecords.length
          }
          sheetInfo.push({ name: sheetName, type: 'transaction', headerRow: range.s.r, recordCount: ledgerObjRecords.length })
        }
        continue
      }

      // === Safety net: deteksi sheet Orders 74 kolom Lazada meskipun findHeaderRow gagal ===
      // File CSV/Excel ekspor penuh Lazada Orders memiliki puluhan kolom, sehingga rasio
      // keyword per sel di bawah 30%. Deteksi berdasarkan kehadiran kolom khas Lazada Orders.
      const rangeLaz = XLSX.utils.decode_range(sheet['!ref'] || 'A1')
      const firstRowLaz = []
      for (let C = rangeLaz.s.c; C <= rangeLaz.e.c; ++C) {
        const cell = sheet[XLSX.utils.encode_cell({ r: rangeLaz.s.r, c: C })]
        if (cell) {
          firstRowLaz.push(String(cell.w !== undefined ? cell.w : cell.v !== undefined ? cell.v : '').trim())
        } else {
          firstRowLaz.push('')
        }
      }
      const firstRowLazTexts = firstRowLaz.map(h => h.toLowerCase())
      const lazadaOrderKeywords = ['orderitemid', 'ordernumber', 'sellersku', 'itemname', 'paidprice', 'unitprice']
      const lazadaOrderHitCount = lazadaOrderKeywords.filter(kw =>
        firstRowLazTexts.some(h => h.includes(kw) || kw.includes(h))
      ).length

      if (lazadaOrderHitCount >= 2) {
        const lazadaRecords = []
        for (let R = rangeLaz.s.r + 1; R <= rangeLaz.e.r; ++R) {
          const row = []
          for (let C = rangeLaz.s.c; C <= rangeLaz.e.c; ++C) {
            const cell = sheet[XLSX.utils.encode_cell({ r: R, c: C })]
            if (cell) {
              row.push(cell.w !== undefined ? cell.w : cell.v !== undefined ? cell.v : '')
            } else {
              row.push('')
            }
          }
          lazadaRecords.push(row)
        }
        if (lazadaRecords.length > 0) {
          const lazadaHeaders = firstRowLaz
          const lazadaObjRecords = lazadaRecords.map(row => {
            const obj = {}
            lazadaHeaders.forEach((h, i) => {
              if (h !== '') obj[h] = row[i] !== undefined ? row[i] : ''
            })
            return obj
          }).filter(obj => Object.keys(obj).length > 0)
          allRecords.push(...lazadaObjRecords)
          lazadaHeaders.forEach(h => allHeaders.add(h))
          if (!mainSheetName || lazadaObjRecords.length > mainSheetRecordCount) {
            mainSheetName = sheetName
            mainSheetRecordCount = lazadaObjRecords.length
          }
          sheetInfo.push({ name: sheetName, type: 'transaction', headerRow: rangeLaz.s.r, recordCount: lazadaObjRecords.length })
        }
        continue
      }

      continue
    }

    const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1')
    const rows = []
    for (let R = range.s.r; R <= range.e.r; ++R) {
      const row = []
      for (let C = range.s.c; C <= range.e.c; ++C) {
        const cell = sheet[XLSX.utils.encode_cell({ r: R, c: C })]
        if (cell) {
          // Prefer formatted string value (cell.w) to preserve number formatting.
          // This prevents XLSX from misinterpreting Indonesian-format numbers
          // like "125.850" (125 ribu 850) as JavaScript number 125.85.
          row.push(cell.w !== undefined ? cell.w : cell.v !== undefined ? cell.v : '')
        } else {
          row.push('')
        }
      }
      rows.push(row)
    }
    if (rows.length <= headerRowIdx + 1) continue

    const headers = rows[headerRowIdx].map(h => String(h || '').trim())
    const records = rows.slice(headerRowIdx + 1).map(row => {
      const obj = {}
      headers.forEach((h, i) => {
        if (h !== '') obj[h] = row[i] !== undefined ? row[i] : ''
      })
      return obj
    }).filter(obj => Object.keys(obj).length > 0)

    headers.forEach(h => allHeaders.add(h))

    // === Deteksi sheet mutasi saldo vertikal (Ledger Mode) ===
    // Sheet dengan kolom Tipe Transaksi / Kredit / Debit / Saldo Akhir
    // diterima sebagai transaksi valid meski hanya memiliki 5–7 kolom.
    const headerTexts = headers.map(h => String(h || '').toLowerCase().trim())
    const isLedgerSheet = headerTexts.some(h =>
      h.includes('tipe transaksi') || h.includes('jenis transaksi') || h.includes('transaction type') || h.includes('tipe')
    ) && headerTexts.some(h =>
      h.includes('kredit') || h.includes('credit')
    ) && headerTexts.some(h =>
      h.includes('debit')
    ) && headerTexts.some(h =>
      h.includes('saldo akhir') || h.includes('saldo (rp)') || h.includes('balance') || h.includes('saldo')
    )

    const isAdjustment = lowerName.includes('penyesuaian') || lowerName.includes('adjustment')

    // === Shopee Income: potong kop metadata atas & sub-tabel penutup bawah ===
    // Baris header utama adalah baris yang secara bersamaan mengandung kolom
    // "No. Pesanan" dan "Total Penghasilan" (case-insensitive). Jika header
    // ditemukan di baris bukan pertama (karena kop metadata di atasnya), baris
    // di atasnya sudah tidak masuk ke records (records = rows.slice di atas).
    // Saring baris data di bawah header sehingga hanya baris dengan nilai nomor
    // pesanan transaksi valid pada kolom "No. Pesanan" yang diteruskan ke parser;
    // abaikan baris kosong dan baris judul penutup sub-tabel "Tanggal Penyesuaian"
    // yang terletak di baris paling bawah.
    if (!isAdjustment) {
      const lowerHeaders = headers.map(h => String(h || '').toLowerCase())
      const hasOrderNoHeader = lowerHeaders.some(h => h.includes('no. pesanan') || h.includes('no pesanan'))
      const hasTotalIncomeHeader = lowerHeaders.some(h => h.includes('total penghasilan') || h.includes('total income'))
      if (hasOrderNoHeader && hasTotalIncomeHeader) {
        const orderNoIdx = lowerHeaders.findIndex(h => h.includes('no. pesanan') || h.includes('no pesanan'))
        if (orderNoIdx >= 0) {
          const orderNoHeader = headers[orderNoIdx]
          const beforeLen = records.length
          const trimmedRecords = records.filter((row) => {
            const val = String(row[orderNoHeader] || '').trim()
            if (!val) return false
            const rowText = Object.values(row).map(v => String(v || '')).join(' ').toLowerCase()
            if (rowText.includes('tanggal penyesuaian')) return false
            return true
          })
          records.splice(0, records.length, ...trimmedRecords)
          if (trimmedRecords.length < beforeLen) {
            console.log(`[SHOPEE TRIM] ${sheetName}: dibuang ${beforeLen - trimmedRecords.length} baris kop metadata/penutup, tersisa ${trimmedRecords.length} baris data`)
          }
        }
      }
    }

    sheetInfo.push({ name: sheetName, type: isAdjustment ? 'adjustment' : 'transaction', headerRow: headerRowIdx, recordCount: records.length })

    if (isAdjustment) {
      // Sheet penyesuaian: hanya kumpulkan ke adjustmentRows, JANGAN masukkan ke allRecords
      // untuk menghindari double counting pada data transaksi utama.
      adjustmentRows.push(...records)
    } else {
      // Sheet transaksi utama (Order Details / Rincian Pesanan): masukkan ke allRecords
      allRecords.push(...records)
      if (!mainSheetName || records.length > mainSheetRecordCount) {
        mainSheetName = sheetName
        mainSheetRecordCount = records.length
      }
    }
  }

  console.log(`[TIKTOK DEBUG] scanAllSheets: mainSheet=${mainSheetName}, mainRows=${mainSheetRecordCount}, adjustmentRows=${adjustmentRows.length}, totalSheets=${workbook.SheetNames.length}`)

  return { allRecords, allHeaders: Array.from(allHeaders), sheetInfo, adjustmentRows }
}

/**
 * Validasi file sebelum diproses. Mengembalikan { valid, errorMessage }
 */
function validateExcelFile(file) {
  if (!file) {
    return { valid: false, errorMessage: 'Tidak ada file yang dipilih.' }
  }

  const fileName = file.name.toLowerCase()
  const isExcel = fileName.endsWith('.xlsx') || fileName.endsWith('.xls') || fileName.endsWith('.csv')

  if (!isExcel) {
    return {
      valid: false,
      errorMessage: 'File ini bukan laporan rincian pesanan Excel (.xlsx/.csv). Silakan unduh file rincian berformat Excel dari menu Penghasilan / Keuangan Seller Center Anda.'
    }
  }

  return { valid: true, errorMessage: null }
}

/**
 * Warning message untuk file non-Excel
 */
const NON_EXCEL_WARNING_MESSAGE = 'File ini bukan laporan rincian pesanan Excel (.xlsx/.csv). Silakan unduh file rincian berformat Excel dari menu Penghasilan / Keuangan Seller Center Anda.'

function parseExcelFile(file) {
  return new Promise((resolve, reject) => {
    // Validasi file terlebih dahulu
    const validation = validateExcelFile(file)
    if (!validation.valid) {
      return reject(new Error(validation.errorMessage))
    }

    const reader = new FileReader()
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result)
        const workbook = XLSX.read(data, { type: 'array' })

        if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
          return reject(new Error('File Excel tidak mengandung sheet/tab apa pun.'))
        }

        // Scan semua sheet, bukan hanya sheet pertama
        const { allRecords, allHeaders, sheetInfo, adjustmentRows } = scanAllSheets(workbook)

        if (allRecords.length === 0) {
          return reject(new Error('Tidak ditemukan data transaksi pada sheet mana pun dalam file ini.'))
        }

        // Gunakan semua header yang ditemukan di seluruh sheet
        const headers = allHeaders

        resolve({
          headers,
          records: allRecords,
          sheetInfo,
          adjustmentRows,
          source: 'multi-sheet'
        })
      } catch (err) {
        reject(new Error('Gagal membaca file Excel: ' + err.message))
      }
    }
    reader.onerror = () => reject(new Error('Gagal membaca file.'))
    reader.readAsArrayBuffer(file)
  })
}

function parseHppFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result)
        const workbook = XLSX.read(data, { type: 'array' })
        const firstSheet = workbook.Sheets[workbook.SheetNames[0]]
        const rows = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: '' })
        if (rows.length < 2) {
          return reject(new Error('File HPP tidak mengandung data.'))
        }
        const hppMap = {}
        rows.slice(1).forEach(row => {
          const name = String(row[0] || '').trim()
          const price = toNumber(row[1])
          if (name && price > 0) {
            hppMap[name] = price
          }
        })
        resolve(hppMap)
      } catch (err) {
        reject(err)
      }
    }
    reader.onerror = () => reject(new Error('Gagal membaca file HPP.'))
    reader.readAsArrayBuffer(file)
  })
}

const DEFAULT_HPP_RATIO = 0
const DEFAULT_TARGET_PROFIT = 0.15
const FAKE_STAR_MARGIN_THRESHOLD = 0.05

/**
 * Hitung Harga Jual Minimal Baru dengan rumus:
 * Harga Baru = HPP / (1 - Rasio_Potongan_Marketplace - Target_Profit)
 * Bulatkan ke atas ke angka berakhiran .900 (contoh: 547900 -> 547900, 548000 -> 548900)
 */
function calculateRecommendedPrice(totalModalUnit, feeRate, targetProfit) {
  if (!totalModalUnit || totalModalUnit <= 0) return null
  const denominator = Math.max(0.1, 1 - feeRate - targetProfit)
  if (denominator <= 0) return null
  const rawNewPrice = totalModalUnit / denominator
  // Bulatkan ke atas ke akhiran .900
  let recommended = Math.ceil(rawNewPrice / 1000) * 1000 - 100
  // Jika hasil pembulatan masih di bawah rawNewPrice, naikkan 1000 lagi agar margin tidak pernah kurang dari target
  if (recommended < rawNewPrice) recommended += 1000
  return Math.max(recommended, 0)
}

/**
 * Kolom yang nilainya SUDAH merupakan total untuk seluruh qty pada satu baris pesanan
 * (contoh: Total Harga Produk, Subtotal Produk, Total Pembayaran). Nilai di kolom ini
 * JANGAN boleh dikalikan qty/Jumlah lagi +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ ambil nominal baris apa adanya.
 * Hanya kolom harga SATUAN (Harga Produk / Harga Satuan) yang baru dikalikan qty untuk
 * mendapatkan total baris.
 */
const ROW_TOTAL_KEYWORDS = [
  'total harga produk', 'totalproduk', 'subtotal produk', 'subtotal', 'sub total',
  'total pembayaran', 'total tagihan', 'total harga', 'total penjualan',
  'total bayar', 'grand total', 'jumlah total', 'total pembeli', 'total harga jual', 'harga total',
  // Alias bahasa Inggris TikTok Shop (kolom total baris, jangan dikalikan qty)
  'gross product sales', 'total product sales', 'gross sales', 'total sales'
]

function isRowTotalPriceColumn(colName) {
  if (!colName) return false
  const h = normalizeHeader(colName)
  return ROW_TOTAL_KEYWORDS.some(kw => h === kw || h.includes(kw) || kw.includes(h))
}

/** 
 * Klasifikasi status pesanan berdasarkan teks status.
 * Mengembalikan: 'cancelled' | 'returned' | 'valid'
 */
function classifyOrderStatus(statusStr) {
  if (!statusStr) return 'valid'
  const s = String(statusStr).toLowerCase()
  const cancelledWords = ['batal', 'dibatalkan', 'cancel', 'cancelled', 'canceled', 'void', 'failed', 'gagal', 'expired']
  const returnedWords = ['retur', 'return', 'returned', 'pengembalian', 'refund', 'refunded', 'dikembalikan', 'komplain', 'dispute']
  if (cancelledWords.some(w => s.includes(w))) return 'cancelled'
  if (returnedWords.some(w => s.includes(w))) return 'returned'
  return 'valid'
}

function calculateAnalysis(rows, mapping, hppInputs = {}, marketplace = 'auto', targetProfit = DEFAULT_TARGET_PROFIT, packingCost = 0, packingCostPerProduct = {}, adCost = 0) {
  const products = {}
  const claims = []
  const shippingDifferenceItems = []
  const returnedOrders = []
  // Order ID +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ selisih ongkir pertama (untuk deduplikasi ongkir tingkat order yang di-duplikasi di semua baris produk)
  const shippingDiffByOrderId = new Map()
  let totalRefundCosts = 0
  let globalDeductions = 0
  let totalUnitsSuccess = 0
  let totalUnitsReturned = 0

  // --- Langkah 1: Pecahan potongan marketplace dari kolom asli Excel ---
  const deductionBreakdownMap = {}
  const usedColsSet = new Set()

// Inisialisasi semua kolom potongan Shopee dengan label yang benar
const initShopeeDeductionColumns = () => {
  const columns = [
    { key: 'platformFee', label: 'Biaya Platform' },
    { key: 'freeShippingXtra', label: 'Biaya Gratis Ongkir XTRA' },
    { key: 'serviceFee', label: 'Biaya Layanan' },
    { key: 'promoFee', label: 'Biaya Promosi' },
    { key: 'otherFee', label: 'Biaya Lainnya' },
    { key: 'tax', label: 'Pajak' },
    { key: 'adminFee', label: 'Biaya Administrasi' },
    { key: 'transactionFee', label: 'Biaya Transaksi' },
    { key: 'shippingDifference', label: 'Selisih Ongkir' }
  ]
  columns.forEach(col => {
    if (!deductionBreakdownMap[col.key]) {
      deductionBreakdownMap[col.key] = { label: col.label, amount: 0 }
    }
  })
}

initShopeeDeductionColumns()

  // === Deteksi Format Mutasi Saldo Vertikal (Ledger Mode) ===
  // Header: Tipe Transaksi, Keterangan, Nomor Invoice, Kredit (Rp), Debit (Rp), Saldo Akhir (Rp)
  // Jika terdeteksi, proses sebagai Ledger Mode dan skip jalur parser menyamping.
  const allRowHeaders = rows.length > 0 ? Object.keys(rows[0]) : []
  const headerSet = new Set(allRowHeaders.map(h => String(h || '').toLowerCase().trim()))
  const hasTipeTransaksi = [...headerSet].some(h =>
    h.includes('tipe transaksi') || h.includes('jenis transaksi') || h.includes('transaction type')
  )
  const hasKredit = [...headerSet].some(h => h.includes('kredit') || h.includes('credit'))
  const hasDebit = [...headerSet].some(h => h.includes('debit'))
  const hasSaldo = [...headerSet].some(h => h.includes('saldo akhir') || h.includes('saldo'))

  if (hasTipeTransaksi && hasKredit && hasDebit && hasSaldo) {
    return processLedgerMode(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
  }

  /**
   * Temukan nama kolom asli (seperti di file Excel) untuk kunci potongan tertentu.
   * 1. Cek mapping dari smartMapHeaders
   * 2. Cek alias terhadap nama header asli (case-insensitive, normalized)
   */
  const findActualDeductionColumn = (key, aliases) => {
    // 1. Cek mapping dari smartMapHeaders
    if (mapping[key] && allRowHeaders.includes(mapping[key])) return mapping[key]
    // 2. Cek alias terhadap nama header asli dengan fuzzy matching (includes / substring)
    //    agar header seperti "Selisih Ongkos Kirim (Rp)" cocok dengan alias "selisih ongkos kirim"
    const normAliases = aliases.map(a => normalizeHeader(a))
    for (const h of allRowHeaders) {
      const nh = normalizeHeader(h)
      // Exact normalized match
      if (normAliases.includes(nh)) return h
      // Fuzzy: alias is substring of header (or vice versa) with score >= 85
      for (const na of normAliases) {
        if (na && (nh.includes(na) || na.includes(nh))) return h
      }
    }
    // 3. Fallback: scan cost_* columns (untuk kolom yang jatuh ke bucket cost_* karena tidak ada alias eksplisit)
    for (const [mk, mcol] of Object.entries(mapping)) {
      if (!mk.startsWith('cost_')) continue
      if (mcol && allRowHeaders.includes(mcol)) {
        const nh = normalizeHeader(mcol)
        for (const na of normAliases) {
          if (na && (nh.includes(na) || na.includes(nh))) return mcol
        }
      }
    }
    return null
  }

  // Deduplikasi deductionColumns agar setiap key hanya diproses sekali per baris,
  // mencegah double-counting pada deductionBreakdownMap (Langkah 1)
  const rawDeductionColumns = [
    { key: 'shippingFee', label: 'Ongkir' },
    { key: 'platformCommission', label: 'Biaya Administrasi' },
    { key: 'affiliateCommission', label: 'Komisi Afiliasi' },
    { key: 'transactionFee', label: 'Biaya Transaksi' },
    { key: 'sellerDiscount', label: 'Diskon Penjual' },
    { key: 'orderProcessFee', label: 'Biaya Proses Pesanan' },
    { key: 'promoServiceFee', label: 'Biaya Layanan Promo XTRA' },
    { key: 'amsCommission', label: 'Komisi AMS' },
    { key: 'shippingSavingProgram', label: 'Program Hemat Ongkir' },
    { key: 'premium', label: 'Biaya Premi' },
    { key: 'tax', label: 'Pajak' },
    { key: 'additionalServiceFee', label: 'Biaya Layanan Tambahan' },
    { key: 'shippingDeduction', label: 'Potongan Ongkos Kirim' },
    { key: 'refund', label: 'Biaya Penyesuaian & Selisih Ongkir' },
    { key: 'discount', label: 'Diskon Penjual' },
    { key: 'voucher', label: 'Potongan Voucher' },
    { key: 'subsidi', label: 'Subsidi Ongkir' },
    // Tambahan kolom yang diminta
    { key: 'platformFee', label: 'Biaya Platform' },
    { key: 'freeShippingXtra', label: 'Biaya Gratis Ongkir XTRA' },
    { key: 'serviceFee', label: 'Biaya Layanan' },
    { key: 'promoFee', label: 'Biaya Promosi' },
    { key: 'adsFee', label: 'Biaya Iklan / Ads' },
    { key: 'otherFee', label: 'Biaya Lainnya' },
    { key: 'adminFee', label: 'Biaya Administrasi' },
    { key: 'adjustmentFee', label: 'Biaya Penyesuaian Pesanan' },
    { key: 'salesDiscount', label: 'Diskon Penjual (Tambahan)' },
    { key: 'commission', label: 'Komisi' },
    { key: 'paymentFee', label: 'Biaya Pembayaran' },
    { key: 'shippingDifference', label: 'Selisih Ongkir' },
    // === TikTok Shop fee columns (dikenali sebagai komponen potongan biaya) ===
    { key: 'tiktokCommissionFee', label: 'TikTok Shop commission fee' },
    { key: 'tiktokPaymentFee', label: 'Payment fee' },
    { key: 'tiktokAffiliateCommission', label: 'Affiliate commission' },
    { key: 'tiktokAffiliatePartnerCommission', label: 'Affiliate partner commission' },
    { key: 'tiktokDynamicCommission', label: 'Komisi Dinamis' },
    { key: 'tiktokSFPServiceFee', label: 'SFP service fee' },
    { key: 'tiktokCashbackServiceFee', label: 'Cashback service fee' },
    { key: 'tiktokLiveSpecialsServiceFee', label: 'Live Specials service fee' },
    { key: 'tiktokVoucherXtraServiceFee', label: 'Voucher Xtra service fee' },
    { key: 'tiktokEAMSProgramServiceFee', label: 'EAMS Program service fee' },
    { key: 'tiktokFBTfulfillmentFee', label: 'FBT fulfillment fee' },
  ]
  const seenDeductionKeys = new Set()
  const deductionColumns = rawDeductionColumns.filter((dc) => {
    if (seenDeductionKeys.has(dc.key)) return false
    seenDeductionKeys.add(dc.key)
    return true
  })

  // ============================================================================
  // FALLBACK: Deteksi otomatis kolom potongan baru yang belum terdaftar di alias eksplisit
  // ============================================================================
  // Kumpulkan header yang sudah tertangani (dari mapping values)
  const mappedHeaders = new Set()
  for (const [, colName] of Object.entries(mapping)) {
    if (!String(colName).startsWith('cost_') && !String(colName).startsWith('meta_')) {
      mappedHeaders.add(String(colName).toLowerCase().trim())
    }
  }

  // Cek apakah header sudah tercakup dalam ALIASES (normalized)
  function isHeaderCoveredByAliases(header) {
    const norm = normalizeHeader(header)
    for (const [, aliasList] of Object.entries(ALIASES)) {
      for (const alias of aliasList) {
        if (normalizeHeader(alias) === norm) return true
      }
    }
    return false
  }

  // Cek apakah header adalah kolom utama (produk/ongkir/refund/dll yang tidak boleh jadi potongan)
  function isFallbackMainColumn(header) {
    const h = String(header).toLowerCase().trim()
    if (h === 'type' || h === 'transaction type' || h === 'order type' || h === 'jenis transaksi' || h === 'jenis pesanan') return true
    for (const [key, aliasList] of Object.entries(ALIASES)) {
      if (key === 'cost_' || key.startsWith('cost_')) continue
      for (const alias of aliasList) {
        if (normalizeHeader(alias) === h) return true
      }
    }
    return false
  }

  // Cek apakah header mengandung kata kunci biaya/promo
  function isFallbackCostPromoHeader(header) {
    const h = String(header).toLowerCase()
    return FALLBACK_COST_PROMO_KEYWORDS.some(kw => h.includes(kw))
  }

  // ============================================================================
  // UNIVERSAL DETECTION: Biaya / Potongan dari semua header file (dinamis)
  // ============================================================================
  const UNIVERSAL_FEE_KEYWORDS = [
    'biaya', 'fee', 'komisi', 'commission', 'potongan', 'voucher toko', 'voucher penjual',
    'seller voucher', 'diskon penjual', 'seller discount', 'layanan', 'service', 'admin',
    'administrasi', 'asuransi', 'insurance', 'proteksi', 'protection', 'selisih ongkir',
    'selisih ongkos kirim', 'shipping fee difference', 'bebas ongkir', 'free shipping',
    'promo', 'cashback', 'affiliate', 'afiliasi', 'pemrosesan', 'processing', 'handling',
    'pajak', 'ppn', 'pph'
  ]
  const UNIVERSAL_BLACKLIST_KEYWORDS = [
    'subsidi', 'subsidy', 'rebate', 'ditanggung shopee', 'ditanggung tokopedia',
    'ditanggung platform', 'platform voucher', 'ongkos kirim dibayar pembeli',
    'ongkos kirim aktual', 'harga awal', 'harga jual', 'total pendapatan',
    'total penghasilan', 'settlement', 'dana dilepaskan', 'status', 'tanggal',
    'kurir', 'sku', 'invoice', 'pesanan'
  ]
  const UNIVERSAL_SHIPPING_DIFF_KEYWORDS = [
    'selisih ongkir', 'selisih ongkos kirim', 'shipping fee difference', 'ongkir ditanggung penjual'
  ]
  const UNIVERSAL_RETURN_KEYWORDS = [
    'biaya pengembalian', 'biaya retur', 'return cost', 'return fee', 'biaya hangus'
  ]

  const universalFeeColumns = []
  const universalShippingDiffCols = []
  const universalReturnCols = []
  const universalHeaderSet = new Set()

  for (const header of allRowHeaders) {
    const hLower = String(header).toLowerCase().trim()

    // Skip jika sudah di-mapping atau tercakup dalam alias
    if (mappedHeaders.has(hLower) || isHeaderCoveredByAliases(header)) continue
    // Skip jika non-finansial
    if (isNonFinancialColumn(header)) continue
    // Skip jika kolom ringkasan/total
    if (isFallbackSummaryOrTotalHeader(header)) continue
    // Skip jika kolom utama
    if (isFallbackMainColumn(header)) continue
    // Skip jika sudah diproses
    if (universalHeaderSet.has(hLower)) continue

    // BLACKLIST: Jangan pernah masuk ke potongan
    if (UNIVERSAL_BLACKLIST_KEYWORDS.some(kw => hLower.includes(kw))) continue

    // Deteksi selisih ongkir (universal) -> diprioritaskan
    if (UNIVERSAL_SHIPPING_DIFF_KEYWORDS.some(kw => hLower.includes(kw))) {
      universalShippingDiffCols.push(header)
      universalHeaderSet.add(hLower)
      continue
    }

    // Deteksi biaya retur (universal)
    if (UNIVERSAL_RETURN_KEYWORDS.some(kw => hLower.includes(kw))) {
      universalReturnCols.push(header)
      universalHeaderSet.add(hLower)
      continue
    }

    // Deteksi biaya/potongan umum (universal)
    if (UNIVERSAL_FEE_KEYWORDS.some(kw => hLower.includes(kw))) {
      universalFeeColumns.push({ key: `universal_${universalHeaderSet.size}`, label: header })
      universalHeaderSet.add(hLower)
    }
  }

  // Inisialisasi deductionBreakdownMap untuk universal fee columns
  universalFeeColumns.forEach((col) => {
    if (!deductionBreakdownMap[col.key]) {
      deductionBreakdownMap[col.key] = { label: col.label, amount: 0 }
    }
  })

  // Kumpulkan kolom potongan fallback dari header yang belum terdeteksi (berdasarkan kata kunci)
  const fallbackDeductionColumns = []
  const fallbackHeaderSet = new Set()

  for (const header of allRowHeaders) {
    const hLower = String(header).toLowerCase().trim()

    // Skip jika sudah di-mapping atau tercakup dalam alias
    if (mappedHeaders.has(hLower) || isHeaderCoveredByAliases(header)) continue
    // Skip jika non-finansial
    if (isNonFinancialColumn(header)) continue
    // Skip jika kolom ringkasan/total
    if (isFallbackSummaryOrTotalHeader(header)) continue
    // Skip jika kolom utama
    if (isFallbackMainColumn(header)) continue
    // Skip jika sudah ada di fallback
    if (fallbackHeaderSet.has(hLower)) continue

    // Cek kata kunci biaya/promo
    if (isFallbackCostPromoHeader(header)) {
      fallbackDeductionColumns.push({ key: `fallback_${fallbackHeaderSet.size}`, label: header })
      fallbackHeaderSet.add(hLower)
    }
  }

  // Deteksi berbasis data: kolom dengan mayoritas nilai negatif pada pesanan selesai
  // (hanya untuk kolom yang belum masuk fallback di atas)
  if (rows.length > 0) {
    const completedRows = rows.filter(row => {
      // Inline getStr equivalent (getStr didefinisikan di bawah blok ini)
      let status = ''
      const statusCol = mapping.status
      if (statusCol && row[statusCol] !== undefined && row[statusCol] !== '') {
        status = String(row[statusCol]).trim()
      } else {
        const rowKeyByLower = {}
        for (const rk of Object.keys(row)) rowKeyByLower[String(rk).toLowerCase()] = rk
        for (const fb of ['Status Pesanan', 'status', 'status pesanan', 'order status', 'order_status', 'Status Settlement', 'status settlement']) {
          const actualKey = row[fb] !== undefined ? fb : rowKeyByLower[String(fb).toLowerCase()]
          if (actualKey && row[actualKey] !== undefined && row[actualKey] !== '') {
            status = String(row[actualKey]).trim()
            break
          }
        }
      }
      return classifyOrderStatus(status) === 'valid' || !status
    })

    for (const header of allRowHeaders) {
      const hLower = String(header).toLowerCase().trim()
      if (fallbackHeaderSet.has(hLower)) continue
      if (mappedHeaders.has(hLower) || isHeaderCoveredByAliases(header)) continue
      if (isNonFinancialColumn(header)) continue
      if (isFallbackSummaryOrTotalHeader(header)) continue
      if (isFallbackMainColumn(header)) continue

      // Hitung rasio nilai negatif pada baris selesai
      let negCount = 0
      let totalCount = 0
      for (const row of completedRows) {
        const val = toNumber(row[header])
        if (val !== 0) {
          totalCount++
          if (val < 0) negCount++
        }
      }
      // Jika lebih dari 50% nilai non-nol adalah negatif, masukkan sebagai potongan
      if (totalCount > 0 && negCount / totalCount > 0.5) {
        fallbackDeductionColumns.push({ key: `fallback_${fallbackHeaderSet.size}`, label: header })
        fallbackHeaderSet.add(hLower)
      }
    }
  }

  // Inisialisasi deductionBreakdownMap untuk kolom fallback
  fallbackDeductionColumns.forEach((col) => {
    if (!deductionBreakdownMap[col.key]) {
      deductionBreakdownMap[col.key] = { label: col.label, amount: 0 }
    }
  })

  // Deteksi kolom potongan tambahan dari mapping cost_* (deteksi otomatis)
  const deductionCostKeys = []
  for (const [key, colName] of Object.entries(mapping)) {
    if (key.startsWith('cost_')) {
      deductionCostKeys.push({ key, label: colName })
    }
  }

  const get = (row, key, fallbackKeys = []) => {
    const mappedKey = mapping[key]
    if (mappedKey && row[mappedKey] !== undefined && row[mappedKey] !== '') {
      return toNumber(row[mappedKey])
    }
    // Fallback pencarian nama header asli secara case-insensitive
    // (mis. header Excel 'Jumlah' tetap ditemukan oleh alias 'jumlah';
    // 'Total Harga Produk' tetap ditemukan oleh alias 'total harga produk')).
    const rowKeyByLower = {}
    for (const rk of Object.keys(row)) rowKeyByLower[String(rk).toLowerCase()] = rk
    for (const fb of fallbackKeys) {
      const actualKey = row[fb] !== undefined ? fb : rowKeyByLower[String(fb).toLowerCase()]
      if (actualKey && row[actualKey] !== undefined && row[actualKey] !== '') {
        return toNumber(row[actualKey])
      }
    }
    // Fallback: indir semua header baris terhadap kamus alias untuk kunci ini,
    // agar nilai tetap terbaca meskipun pemetaan otomatis melewatkan kolom
    // (mis. karena perbedaan pemisah simbol atau nama properti yang tidak persis).
    const aliases = ALIASES[key] || []
    const normAliases = aliases.map(a => normalizeHeader(a))
    for (const h of Object.keys(row)) {
      if (normAliases.includes(normalizeHeader(h))) {
        return toNumber(row[h])
      }
    }
    // Emergency fallback: baca langsung kolom TikTok Shop utama berdasarkan
    // nama asli (termasuk variasi pemisah _ / spasi) agar Gross_Product_Sales
    // dan Net_Settlement_Amount selalu terbaca walaupun smartMapHeaders gagal.
    const emergencyCols = {
      productPrice: ['Gross_Product_Sales', 'Gross Product Sales', 'gross_product_sales', 'gross product sales'],
      settlementAmount: ['Net_Settlement_Amount', 'Net Settlement Amount', 'net_settlement_amount', 'net settlement amount']
    }
    if (emergencyCols[key]) {
      // Cek exact key match terlebih dahulu
      for (const ec of emergencyCols[key]) {
        if (row[ec] !== undefined && row[ec] !== '') {
          return toNumber(row[ec])
        }
      }
      // Fallback: normalized header comparison untuk menangani variasi pemisah
      const normEmergency = emergencyCols[key].map(e => normalizeHeader(e))
      for (const h of Object.keys(row)) {
        if (normEmergency.includes(normalizeHeader(h))) {
          return toNumber(row[h])
        }
      }
    }
    return 0
  }
  const getStr = (row, key, fallbackKeys = []) => {
    const mappedKey = mapping[key]
    if (mappedKey && row[mappedKey] !== undefined && row[mappedKey] !== '') {
      return String(row[mappedKey]).trim()
    }
    const rowKeyByLower = {}
    for (const rk of Object.keys(row)) rowKeyByLower[String(rk).toLowerCase()] = rk
    for (const fb of fallbackKeys) {
      const actualKey = row[fb] !== undefined ? fb : rowKeyByLower[String(fb).toLowerCase()]
      if (actualKey && row[actualKey] !== undefined && row[actualKey] !== '') {
        return String(row[actualKey]).trim()
      }
    }
    return ''
  }

  // Deteksi apakah file Excel memiliki kolom No. Pesanan / Order ID yang nyata
  const hasOrderIdColumn = !!mapping.orderId

  // Hitung jumlah produk unik per orderId untuk alokasi proporsional biaya packing
  const orderProductCounts = {}
  // Counter untuk urutan asli kemunculan produk (fixed order di tabel)
  let originalIndexCounter = 0
  // Akumulator total selisih ongkir beban penjual (seluruh variasi kolom)
  let summaryShippingDiffTotal = 0
  // Akumulator total Logistics adjustment (TikTok Shop) - dikurangkan dari laba bersih
  let totalLogisticsAdjustment = 0
  // Akumulator settlement negatif dari baris retur (dikurangkan dari Dana Bersih Cair)
  let totalReturnedSettlement = 0

  for (const row of rows) {
    const orderId = getStr(row, 'orderId', ['No. Pesanan', 'order id', 'invoice'])
    if (orderId && hasOrderIdColumn) {
      if (!orderProductCounts[orderId]) orderProductCounts[orderId] = new Set()
      const productNameRaw = getStr(row, 'productName', ['Nama Produk', 'product name', 'produk']) || ''
      if (productNameRaw) orderProductCounts[orderId].add(productNameRaw.toLowerCase().trim())
    }
  }
  // Konversi Set ke angka
  const orderProductCountMap = {}
  for (const [oid, set] of Object.entries(orderProductCounts)) {
    orderProductCountMap[oid] = set.size
  }

  // Track orderId yang sudah memiliki settlementAmount terhitung untuk mencegah duplikasi
  const settledOrderIds = new Set()

  // Track orderId yang sudah memiliki grossRevenue (omzet kotor) terhitung
  for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
    const row = rows[rowIdx]

    // Hentikan loop pembacaan baris saat menemukan baris Total / Grand Total /
    // Settlement Report Summary (blok ringkasan di bawah tabel utama)
    const _rowVals = Object.values(row)
    const _firstNonEmpty = _rowVals.find(v => String(v || '').trim() !== '')
    const _firstCellStr = String(_firstNonEmpty || '').trim().toUpperCase()
    const _isSummaryRow = /^TOTAL|^GRAND TOTAL|^SETTLEMENT REPORT SUMMARY|^RINGKASAN/i.test(_firstCellStr)
    if (_isSummaryRow) break

    // ============================================================================
    // Deteksi baris Logistics adjustment (TikTok Shop) ï¿½ jangan masukkan ke tabel produk
    // Type berisi "adjustment" atau "logistics", Order status = "Completed",
    // Quantity = 0, Total settlement amount negatif (misal -5000).
    // Nominal absolut dikomponen ke Selisih Ongkir (Beban Penjual) dan dikurangkan
    // dari Laba Bersih Toko Sesungguhnya.
    // ============================================================================
    const typeRaw = getStr(row, 'transactionType', ['Type', 'type', 'order type', 'transaction type', 'jenis transaksi', 'jenis pesanan']) || ''
    const isLogisticsAdjustment = /adjustment|logistics/i.test(typeRaw)
    if (isLogisticsAdjustment) {
      const adjSettlementVal = toNumber(get(row, 'settlementAmount', ['Total Penghasilan', 'settlement amount', 'amount']) || 0)
      if (adjSettlementVal !== 0) {
        const adjAbs = Math.abs(adjSettlementVal)
        summaryShippingDiffTotal += adjAbs
        totalLogisticsAdjustment += adjSettlementVal  // nilai asli (biasanya negatif)
      }
      continue // Jangan masukkan ke products / Input Modal & Packing
    }

    const orderId = getStr(row, 'orderId', ['No. Pesanan', 'order id', 'invoice'])
    const productNameRaw = getStr(row, 'productName', ['Nama Produk', 'product name', 'produk']) || ''
    const sku = getStr(row, 'sku', ['SKU', 'sku', 'kode produk']) || ''

    // FALLBACK: Deteksi baris adjustment berdasarkan Quantity = 0 dan Settlement negatif
    // untuk kasus kolom Type tidak tersedia dalam mapping (file CSV TikTok Shop tertentu)
    const adjQty = parseNumberUniversal(get(row, 'quantity', ['Quantity', 'qty', 'kuantitas', 'jumlah'])) || 0
    const adjSettlementVal = toNumber(get(row, 'settlementAmount', ['Total Penghasilan', 'settlement amount', 'amount']) || 0)
    const adjProductName = String(productNameRaw || '').toLowerCase()
    const isAltAdjustment = adjQty <= 0 && adjSettlementVal < 0 &&
      (/adjustment|logistics|penyesuaian/.test(typeRaw) || /adjustment|logistics|penyesuaian/.test(adjProductName))

    if (isAltAdjustment) {
      const adjAbs = Math.abs(adjSettlementVal)
      summaryShippingDiffTotal += adjAbs
      totalLogisticsAdjustment += adjSettlementVal
      const adjDiffItem = {
        orderId: orderId || 'Logistics adjustment',
        product: productNameRaw || 'Penyesuaian Ongkir',
        sku: sku || '-',
        difference: adjAbs,
        shippingDiffSource: 'Penyesuaian Ongkir'
      }
      claims.push(adjDiffItem)
      shippingDifferenceItems.push(adjDiffItem)
      continue
    }
    const variation = getStr(row, 'variation', ['Nama Variasi', 'nama variasi', 'variation', 'variant name', 'varian', 'variasinya']) || ''
    // Dedup: jika orderId sudah pernah di-settlement, jangan tambahkan settlementAmount lagi (hindari 2x lipat)
    const isDuplicateSettlement = orderId && settledOrderIds.has(orderId)
    const settlement = isDuplicateSettlement ? 0 : get(row, 'settlementAmount', ['Total Penghasilan', 'settlement amount', 'amount'])
    if (orderId && !isDuplicateSettlement) settledOrderIds.add(orderId)
    const shippingFee = get(row, 'shippingFee', ['Ongkir', 'shipping fee', 'ongkos kirim'])
    const platformComm = get(row, 'platformCommission', ['Biaya Administrasi', 'platform commission', 'commission'])
    const affiliateComm = get(row, 'affiliateCommission', ['Affiliate Commission', 'komisi afiliasi'])
    const refund = get(row, 'refund', ['Nominal Pengembalian Dana', 'nominal pengembalian dana', 'Jumlah Pengembalian Dana', 'Pengembalian Dana', 'Total Pengembalian', 'refund', 'Refund', 'retur', 'pengembalian dana', 'biaya retur'])
    // Additional refund detection: scan cost_* columns for refund-related values
    let extraRefund = 0
    for (const [key, colName] of Object.entries(mapping)) {
      if (key.startsWith('cost_')) {
        const colLower = String(colName).toLowerCase()
        if (colLower.includes('refund') || colLower.includes('pengembalian') || colLower.includes('retur')) {
          const v = Math.abs(toNumber(row[colName]))
          if (v > 0) extraRefund += v
        }
      }
    }
    // Gunakan Math.abs agar nilai negatif (misal -115000 atau -Rp 115.000)
    // tetap terdeteksi sebagai pengembalian dana
    const refundAbs = isFinite(refund) ? Math.abs(refund) : 0
    const safeRefund = Math.max(refundAbs, extraRefund)
    // Prioritas ambil dari 'Total Harga Produk' / 'Subtotal Produk' (grossSales),
    // lalu baru harga satuan ('Harga Produk' / 'Harga Jual' dst).
    const productPrice = get(row, 'productPrice', ['Total Harga Produk', 'Subtotal Produk', 'Harga Asli Produk', 'Harga Produk', 'Harga Jual Produk', 'Harga Jual', 'product price', 'price', 'harga jual'])
    // 'jumlah' (exact) selain 'jumlah produk' dan 'qty' +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ pencarian case-insensitive
    // di atas memastikan kolom 'Jumlah' dari Excel selalu terbaca.
    const qty = get(row, 'quantity', ['Quantity', 'qty', 'jumlah', 'jumlah produk', 'qty terjual', 'jumlah pcs']) || 1
    const estShipping = get(row, 'shippingEstimate', ['Estimasi Ongkir', 'estimated shipping'])
    const buyerShipping = get(row, 'buyerShipping', ['Ongkir Dibayar Pembeli', 'buyer shipping', 'customer shipping fee'])
    const resi = getStr(row, 'resi', ['Resi', 'no resi', 'tracking number'])

    // --- Biaya Shopee Terbaru ---
    const orderProcessFee = get(row, 'orderProcessFee', ['Biaya Proses Pesanan', 'order process fee'])
    const promoServiceFee = get(row, 'promoServiceFee', ['Biaya Layanan Promo XTRA', 'promo service fee'])
    const amsCommission = get(row, 'amsCommission', ['Biaya Komisi AMS', 'ams commission'])
    const shippingSavingProgram = get(row, 'shippingSavingProgram', ['Biaya Program Hemat Biaya Kirim', 'shipping saving program'])
    const premium = get(row, 'premium', ['Premi', 'biaya premi'])
    const tax = get(row, 'tax', ['Pajak', 'PPh 22', 'pajak'])
    const additionalServiceFee = get(row, 'additionalServiceFee', ['Biaya Layanan Tambahan', 'additional service fee'])
    const shippingDeduction = get(row, 'shippingDeduction', ['Potongan Ongkos Kirim dari Shopee', 'shipping deduction', 'platform shipping fee discount', 'seller shipping fee discount'])
    const shippingPaidToCourier = get(row, 'shippingPaidToCourier', ['Ongkos Kirim yang Dibayarkan ke Jasa Kirim', 'shipping paid to courier'])
    const shippingRevenue = get(row, 'shippingRevenue', ['Pendapatan Ongkir', 'ongkir pendapatan', 'shipping revenue', 'pendapatan ongkos kirim'])
    const shippingBorneBySeller = get(row, 'shippingBorneBySeller', ['Ongkir Ditanggung Penjual', 'ongkir ditanggung penjual', 'shipping borne by seller', 'ongkir tanggung penjual'])
    const shippingActualCourier = get(row, 'shippingActualCourier', ['Ongkir Aktual Ekspedisi', 'ongkir aktual ekspedisi', 'actual shipping courier', 'actual shipping fee', 'ongkir aktual'])
    const gratisOngkirShopee = get(row, 'gratisOngkirShopee', ['Gratis Ongkir dari Shopee', 'gratis ongkir dari shopee', 'subsidi ongkir shopee', 'ongkir gratis shopee'])
    const shippingFeeDiscrepancy = get(row, 'shippingFeeDiscrepancy', ['Shipping Fee Discrepancy', 'selisih ongkir pembelian', 'perbedaan ongkir pembelian', 'shipping fee diff'])
    const shippingDifference = get(row, 'shippingDifference', ['Selisih Ongkir', 'selisih Ongkir', 'shipping difference', 'selisih biaya kirim', 'selisih ongkos kirim', 'shipping diff', 'selisih ongkir shopee', 'perbedaan ongkir'])

    // --- Anti-error: pastikan semua nilai angka aman (tidak NaN/Infinity) ---
    const safeSettlement = isFinite(settlement) ? settlement : 0
    const safeShippingFee = isFinite(shippingFee) ? shippingFee : 0
    const safePlatformComm = isFinite(platformComm) ? platformComm : 0
    const safeAffiliateComm = isFinite(affiliateComm) ? affiliateComm : 0
    const safeProductPrice = isFinite(productPrice) ? productPrice : 0
    const safeQty = isFinite(qty) && qty > 0 ? qty : 0
    const safeEstShipping = isFinite(estShipping) ? estShipping : 0
    const safeBuyerShipping = isFinite(buyerShipping) ? buyerShipping : 0

    const safeOrderProcessFee = isFinite(orderProcessFee) ? orderProcessFee : 0
    const safePromoServiceFee = isFinite(promoServiceFee) ? promoServiceFee : 0
    const safeAmsCommission = isFinite(amsCommission) ? amsCommission : 0
    const safeShippingSavingProgram = isFinite(shippingSavingProgram) ? shippingSavingProgram : 0
    const safePremium = isFinite(premium) ? premium : 0
    const safeTax = isFinite(tax) ? tax : 0
    const safeAdditionalServiceFee = isFinite(additionalServiceFee) ? additionalServiceFee : 0
    const safeShippingDeduction = isFinite(shippingDeduction) ? shippingDeduction : 0
    const safeShippingPaidToCourier = isFinite(shippingPaidToCourier) ? shippingPaidToCourier : 0
    const safeShippingRevenue = isFinite(shippingRevenue) ? shippingRevenue : 0
    const safeShippingBorneBySeller = isFinite(shippingBorneBySeller) ? shippingBorneBySeller : 0
    const safeShippingActualCourier = isFinite(shippingActualCourier) ? shippingActualCourier : 0
    const safeGratisOngkirShopee = isFinite(gratisOngkirShopee) ? gratisOngkirShopee : 0
    const safeShippingFeeDiscrepancy = isFinite(shippingFeeDiscrepancy) ? shippingFeeDiscrepancy : 0
    const safeShippingDifference = isFinite(shippingDifference) ? shippingDifference : 0

    let extraCosts = 0
    for (const [key, colName] of Object.entries(mapping)) {
      if (key.startsWith('cost_')) {
        const v = toNumber(row[colName])
        extraCosts += isFinite(v) ? v : 0
      }
    }
    const safeExtraCosts = isFinite(extraCosts) ? extraCosts : 0

    // =========================================================================
    // FILTER STATUS PALING AWAL +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ sebelum perhitungan totalGrossSales dan produk
    // =========================================================================
    // Deteksi status pesanan dari kolom Status / Status Settlement
    const orderStatus = getStr(row, 'status', ['Status Pesanan', 'status', 'status pesanan', 'order status', 'order_status', 'Status Settlement', 'status settlement'])
    const statusClass = classifyOrderStatus(orderStatus)

    // Flag eksklusif per baris: satu baris hanya boleh satu kategori
    const isBatal = statusClass === 'cancelled'
    const isRetur = statusClass === 'returned' || safeRefund > 0
    const isSelesai = !isBatal && !isRetur

    // FALLBACK: Deteksi order dibatalkan jika status kolom tidak ada / unknown,
    // namun settlement amount = 0 (tidak ada dana cair sama sekali) dan qty > 0.
    // Order dibatalkan biasanya memiliki pendapatan 0 dan harus diabaikan dari
    // omzet serta total barang sukses terjual.
    const isBatalFallback = !isBatal &&
      !isRetur &&
      statusClass === 'unknown' &&
      safeSettlement === 0 &&
      safeQty > 0 &&
      productNameRaw &&
      productNameRaw.trim().length > 0

    // BARIS BATAL +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ abaikan 100% dari seluruh perhitungan angka:
    // 0 masuk ke Omzet Kotor, 0 masuk ke Potongan, 0 masuk ke Dana Cair, 0 masuk ke Retur.
    if (isBatal || isBatalFallback) {
      continue
    }

    // BARIS RETUR / PENGEMBALIAN DANA +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ masukkan HANYA ke returnedOrders dan totalReturnLoss.
    // DILARANG menjumlahkan harga produk atau penghasilan ke Total Omzet Kotor,
    // Total Potongan Marketplace, maupun Total Dana Bersih Cair.
    if (isRetur) {
      const usedDeductionCols = new Set()
      let lostFeeAmount = 0
      deductionColumns.forEach((dc) => {
        if (dc.key === 'refund') return
        const actualCol = findActualDeductionColumn(dc.key, ALIASES[dc.key] || [])
        if (!actualCol || usedDeductionCols.has(actualCol)) return
        usedDeductionCols.add(actualCol)
        const val = toNumber(row[actualCol] || 0)
        if (val !== 0) lostFeeAmount += Math.abs(val)
      })
      // Biaya Hangus Akibat Retur: HANYA dari Total settlement amount yang bernilai minus (absolut)
      // Jangan menjumlahkan Return shipping fee, Actual shipping fee, atau Total fees
      // karena nilainya sudah termasuk di dalam Total settlement amount
      const returBeban = safeSettlement < 0 ? Math.abs(safeSettlement) : 0
      totalRefundCosts += returBeban

      // Deteksi biaya retur dari kolom universal (pengembalian barang / retur)
      let universalReturnCost = 0
      for (const col of universalReturnCols) {
        const val = toNumber(row[col] || 0)
        if (val !== 0) universalReturnCost += Math.abs(val)
      }
      if (universalReturnCost > 0) {
        totalRefundCosts += universalReturnCost
        // Catat ke deductionBreakdown untuk transparansi rincian potongan
        if (!deductionBreakdownMap['universal_return_cost']) {
          deductionBreakdownMap['universal_return_cost'] = { label: 'Biaya Pengembalian Barang / Retur', amount: 0 }
        }
        deductionBreakdownMap['universal_return_cost'].amount += universalReturnCost
      }

      totalReturnedSettlement += safeSettlement  // simpan nilai negatif untuk dikurangkan dari Dana Bersih Cair
      returnedOrders.push({
        orderId: orderId || '-',
        productName: productNameRaw,
        sku: sku || '-',
        qty: safeQty,
        productPrice: safeProductPrice,
        refundAmount: safeRefund,
        lostFeeAmount: returBeban,
      })
      continue // Jangan masukkan baris retur ke tabel produk sukses
    }

    // Dari sini ke bawah: HANYA baris berstatus SELESAI yang diproses
    if (!isSelesai) {
      continue
    }

    // Semua biaya potongan Shopee baru dimasukkan ke total deductions
    const totalDeductions = safePlatformComm + safeAffiliateComm + safeExtraCosts
      + safeOrderProcessFee + safePromoServiceFee + safeAmsCommission
      + safeShippingSavingProgram + safePremium + safeTax + safeAdditionalServiceFee

    // Total Penghasilan (settlementAmount) sudah merupakan nilai bersih (net) setelah
    // semua potongan marketplace. Jangan kurangi totalDeductions lagi +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ hanya kurangi refund.
    const netSettlement = safeSettlement - safeRefund
    const units = Math.max(safeQty, 1)
    // --- Tentukan apakah harga produk yang terbaca adalah TOTAL BARIS (sudah untuk seluruh qty)
    // atau HARGA SATUAN (per pcs). Kolom total baris (Total Harga Produk, Subtotal Produk,
    // Total Pembayaran, dll.) SUDAH merupakan jumlah untuk seluruh qty pada baris tersebut +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½
    // JANGAN dikalikan qty lagi. Hanya kalikan qty apabila kolomnya adalah harga satuan
    // (Harga Produk / Harga Satuan) dan file TIDAK memiliki kolom total baris.
    //
    // Prioritaskan kolom total jika tersedia di baris, sehingga meskipun mapping.productPrice
    // menunjuk ke kolom satuan namun ada kolom total terpisah, nilai totallah yang digunakan.
    const rowKeyByLower = {}
    for (const rk of Object.keys(row)) rowKeyByLower[normalizeHeader(rk)] = rk
    const rowGet = (name) => {
      const rk = rowKeyByLower[String(name).toLowerCase()]
      return rk !== undefined ? row[rk] : undefined
    }
    const totalPriceFallbackCols = [
      // Prioritaskan kolom total baris TikTok Shop terlebih dahulu
      'total revenue', 'Total Revenue', 'TOTAL REVENUE',
      'subtotal after seller discounts', 'Subtotal After Seller Discounts',
      // Kolom total baris Shopee
      'Total Harga Produk', 'Subtotal Produk', 'Total Pembayaran', 'Total Tagihan',
      'Total Harga', 'Total Penjualan', 'Total Bayar', 'Grand Total', 'Jumlah Total',
      'Subtotal', 'Total Produk', 'Total Harga Jual', 'Harga Total',
      // Alias bahasa Inggris TikTok Shop (kolom total baris)
      'Gross Product Sales', 'Total Product Sales', 'Gross Sales', 'Total Sales'
    ]
    let priceSourceCol = null
    for (const c of totalPriceFallbackCols) {
      if (rowGet(c) !== undefined && rowGet(c) !== '') { priceSourceCol = c; break }
    }
    // Jika tidak ada kolom total terdeteksi, gunakan kolom yang dipetakan ke productPrice
    if (!priceSourceCol && mapping.productPrice &&
        rowGet(mapping.productPrice) !== undefined && rowGet(mapping.productPrice) !== '') {
      priceSourceCol = mapping.productPrice
    }
    const isTotalPriceCol = priceSourceCol ? isRowTotalPriceColumn(priceSourceCol) : false
    const effectiveProductPrice = priceSourceCol ? toNumber(rowGet(priceSourceCol) || 0) : safeProductPrice
    const safeEffectiveProductPrice = isFinite(effectiveProductPrice) ? effectiveProductPrice : 0

    let rowGrossRevenue
    let pricePerUnit
    if (isTotalPriceCol && safeEffectiveProductPrice > 0) {
      // Kolom total baris: ambil nominal baris langsung (tidak dikalikan qty)
      rowGrossRevenue = safeEffectiveProductPrice
      pricePerUnit = safeQty > 0 ? safeEffectiveProductPrice / safeQty : safeEffectiveProductPrice
    } else if (safeEffectiveProductPrice > 0) {
      // Kolom harga satuan (dan tidak ada kolom total baris): kalikan dengan qty
      rowGrossRevenue = safeEffectiveProductPrice * safeQty
      pricePerUnit = safeEffectiveProductPrice
    } else {
      // Fallback ke settlement jika tidak ada kolom harga produk
      rowGrossRevenue = (safeSettlement / units) * safeQty
      pricePerUnit = safeSettlement / units
    }

    // --- Deteksi baris "Total / Ringkasan / Grand Total" di bawah tabel ---
    // Hanya buang baris yang BENAR-BENAR ringkasan (tidak punya No. Pesanan atau
    // No. Pesanan-nya sendiri mengandung kata total). Jangan buang baris transaksi
    // valid yang memiliki No. Pesanan meski berada di bagian bawah tabel.
    const upperName = productNameRaw.toUpperCase()
    const upperOrderId = String(orderId || '').toUpperCase()
    const isTotalRow = /total|ringkasan|grand total|sub total|jumlah total|keseluruhan/i.test(upperName)
      && (!orderId || /total|ringkasan|grand total|sub total|jumlah total|keseluruhan/i.test(upperOrderId))
    if (isTotalRow) continue // skip baris ringkasan, jangan dihitung sebagai produk

    // Deteksi baris potongan global non-produk (tanpa Nama Produk)
    if (!productNameRaw || productNameRaw.trim() === '') {
      if (safeSettlement > 0 || totalDeductions > 0 || safeRefund > 0) {
        globalDeductions += safeSettlement - totalDeductions - safeRefund
      }
      continue // skip grouping sebagai produk
    }

    // Normalisasi nama produk untuk grouping (case-insensitive, trim, hapus spasi berlebih)
    const productKey = productNameRaw.toLowerCase().replace(/\s+/g, ' ')

    // Deteksi offset ongkir: jika Potongan Ongkos Kirim dari Shopee
    // sudah menutupi Ongkos Kirim yang Dibayarkan ke Jasa Kirim,
    // subtotal ongkir Rp0 +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ tidak dianggap kerugian ongkir penjual.
    const netShippingCost = safeShippingFee + safeShippingPaidToCourier - safeShippingDeduction
    const shippingOffset = Math.abs(netShippingCost) < 1000 // toleransi Rp1.000

    // Klaim selisih ongkir (hanya jika estShipping melebihi buyerShipping secara signifikan
    // DAN tidak ada offset ongkir yang menutup biaya)
    if (!shippingOffset && safeEstShipping > 0 && safeBuyerShipping >= 0 && safeEstShipping > safeBuyerShipping + 5000) {
      claims.push({
        orderId: orderId || `ORD-${Date.now()}`, product: productNameRaw, sku,
        resi: resi || '-', paidShipping: safeBuyerShipping, estimatedShipping: safeEstShipping,
        difference: safeEstShipping - safeBuyerShipping,
      })
    }

    // --- Deteksi Selisih Ongkir Bersih per Baris Pesanan (hanya baris sukses) ---
    // selisihOngkir = Math.max(0, |shippingActual| - (|shippingBuyer| + |gratisOngkirMarketplace| + |gratisOngkirShopee|))
    // gratisOngkirMarketplace = Platform shipping fee discount (TikTok subsidi ongkir)
    // Hanya hitung jika selisihOngkir > 0 (beban penjual nyata, tidak impas)
    const shippingBuyer = safeShippingRevenue || safeBuyerShipping
    const shippingActual = safeShippingBorneBySeller || safeShippingActualCourier || safeShippingPaidToCourier || get(row, 'shippingActual')
    let selisihOngkir = Math.max(0, Math.abs(shippingActual || 0) - (Math.abs(shippingBuyer || 0) + Math.abs(safeGratisOngkirShopee || 0) + Math.abs(safeShippingDeduction || 0)))

    // PRIORITAS: Nilai langsung dari kolom "Selisih Ongkos Kirim" (format Tokopedia)
    // Jika kolom shippingDifference terdeteksi dan nilainya != 0, gunakan nilai langsung
    // tersebut agar Selisih Ongkir = -14.000 (contoh Jaket Parasut) terbaca dengan benar.
    if (safeShippingDifference !== 0) {
      selisihOngkir = Math.abs(safeShippingDifference)
    }

    // Simpan ke properti produk untuk referensi Sheet 2 / detail
    const pForDiff = products[productKey]
    if (pForDiff && selisihOngkir !== 0) {
      pForDiff.shippingDiff = (pForDiff.shippingDiff || 0) + selisihOngkir
    }

    // Simpan ke daftar tabel rincian (semua baris produk dengan selisih ongkir > 0 selalu masuk)
    if (selisihOngkir > 0) {
      const diffItem = {
        orderId: orderId || `ORD-${Date.now()}`,
        product: productNameRaw,
        sku: sku || '-',
        resi: resi || '-',
        difference: selisihOngkir,
        shippingDiffSource: 'Selisih Ongkir Bersih',
        type: 'shipping_burden'
      }
      claims.push(diffItem)
      shippingDifferenceItems.push(diffItem)
    }

    // Deduplikasi TOTAL tingkat order: hitung total sekali per orderId unik (hindari double-count pada ringkasan)
    if (orderId) {
      const prevDiff = shippingDiffByOrderId.get(orderId)
      if (prevDiff === undefined) {
        shippingDiffByOrderId.set(orderId, selisihOngkir)
        if (selisihOngkir > 0) {
          summaryShippingDiffTotal += selisihOngkir
        }
      } else if (prevDiff !== selisihOngkir) {
        // Order yang sama tapi selisih berbeda per item ï¿½ akumulasi selisih tambahan
        shippingDiffByOrderId.set(orderId, selisihOngkir)
        if (selisihOngkir > 0) {
          summaryShippingDiffTotal += selisihOngkir
        }
      }
      // Jika prevDiff === selisihOngkir (produk lain di order yang sama, nilai sama) ? total sudah dihitung, skip
    } else {
      // Tanpa orderId, proses sebagai baris tunggal
      if (selisihOngkir > 0) {
        summaryShippingDiffTotal += selisihOngkir
      }
    }

    // Akumulasi pecahan potongan per kolom asli untuk Langkah 1
    // Hanya untuk baris produk sukses (bukan baris retur, total, atau non-produk)
    // Gunakan Math.abs agar nilai negatif tetap terakumulasi sebagai potongan positif
    // Hindari double-counting: skip kolom yang sudah diproses oleh deduction key lain
    const usedDeductionCols = new Set()
    deductionColumns.forEach((dc) => {
      const actualCol = findActualDeductionColumn(dc.key, ALIASES[dc.key] || [])
      if (!actualCol || usedDeductionCols.has(actualCol)) return
      // Blokir kolom non-finansial (tanggal/waktu/dll) dari rincian potongan
      if (isNonFinancialColumn(actualCol)) return
      // Blokir kolom ringkasan "Total fees" agar tidak ikut ke deductionBreakdown
      // (rinciannya sudah dipecah ke komponen fee individual di atas)
      if (/total\s*fees/i.test(actualCol)) return
      // 'Seller discounts' adalah diskon harga coret sebelum subtotal.
      // Total revenue / Subtotal after seller discounts sudah merupakan harga
      // setelah diskon penjual, jadi Seller discounts TIDAK PERNAH masuk ke
      // deductionBreakdown (hindari double counting).
      if (dc.key === 'sellerDiscount') return
      // 'shippingDifference' (Selisih Ongkos Kirim) ditangani secara terpisah
      // di blok di bawah dengan deduplikasi tingkat orderId agar tidak double-count.
      if (dc.key === 'shippingDifference') return
      // Platform shipping fee discount adalah SUBSIDI ongkir dari platform
      // (TikTok), bukan potongan penjual. Jangan masukkan ke deductionBreakdown.
      if (dc.key === 'shippingDeduction') {
        const actualColLower = String(actualCol || '').toLowerCase()
        if (/platform shipping fee discount|seller shipping fee discount/.test(actualColLower)) {
          return
        }
      }
      usedDeductionCols.add(actualCol)
      const val = toNumber(row[actualCol] || 0)
      if (val !== 0) {
        if (!deductionBreakdownMap[actualCol]) {
          deductionBreakdownMap[actualCol] = { label: actualCol, amount: 0 }
        }
        deductionBreakdownMap[actualCol].amount += Math.abs(val)
      }
    })

    // Akumulasi kolom potongan tambahan dari deteksi otomatis (cost_*)
    deductionCostKeys.forEach((dc) => {
      // Blokir kolom non-finansial (tanggal/waktu/dll) dari rincian potongan
      if (isNonFinancialColumn(dc.label)) return
      const val = get(row, dc.key)
      if (val !== 0) {
        if (!deductionBreakdownMap[dc.label]) {
          deductionBreakdownMap[dc.label] = { label: dc.label, amount: 0 }
        }
        deductionBreakdownMap[dc.label].amount += Math.abs(val)
      }
    })

    // Akumulasi kolom potongan fallback (deteksi otomatis baru dari header yang belum terdaftar)
    fallbackDeductionColumns.forEach((dc) => {
      const actualCol = dc.label // nama header asli
      if (!allRowHeaders.includes(actualCol)) return
      if (isNonFinancialColumn(actualCol)) return
      const val = toNumber(row[actualCol] || 0)
      if (val !== 0) {
        if (!deductionBreakdownMap[dc.key]) {
          deductionBreakdownMap[dc.key] = { label: dc.label, amount: 0 }
        }
        deductionBreakdownMap[dc.key].amount += Math.abs(val)
      }
    })

    // Akumulasi kolom biaya universal yang terdeteksi secara dinamis (pattern matching)
    universalFeeColumns.forEach((dc) => {
      const actualCol = dc.label
      if (!allRowHeaders.includes(actualCol)) return
      if (isNonFinancialColumn(actualCol)) return
      const val = toNumber(row[actualCol] || 0)
      if (val !== 0) {
        if (!deductionBreakdownMap[dc.key]) {
          deductionBreakdownMap[dc.key] = { label: dc.label, amount: 0 }
        }
        deductionBreakdownMap[dc.key].amount += Math.abs(val)
      }
    })

    // === Pemindaian langsung kolom potongan pada setiap baris transaksi (semua marketplace) ===
    // Setiap kolom dengan nilai negatif (< 0) yang belum tercakup di atas dimasukkan langsung
    // ke deductionBreakdownMap menggunakan nama header asli dari file Excel, sehingga
    // "Lainnya / Tidak Teridentifikasi" hanya berisi selisih sisa jika ada.
    const alreadyInMap = new Set(Object.keys(deductionBreakdownMap).map(k => String(k).toLowerCase()))
    const excludedFromDirectScanCalc = new Set([
      mapping.orderId, mapping.productName, mapping.sku, mapping.quantity,
      mapping.productPrice, mapping.settlementAmount, mapping.status, mapping.resi,
      mapping.refund, mapping.shippingFee, mapping.buyerShipping
    ].filter(Boolean))
    const rowHeadersCalc = Object.keys(row)
    for (const h of rowHeadersCalc) {
      if (excludedFromDirectScanCalc.has(h)) continue
      const hLower = String(h || '').toLowerCase()
      if (alreadyInMap.has(hLower)) continue
      // Skip kolom identitas/tanggal/status/non-finansial
      if (isNonFinancialColumn(hLower)) continue
      if (/^(no ?\.? ?pesanan|order ?id|invoice|sku|quantity|qty|status|date|tanggal|resi|tracking|awb|username|nama penerima|telepon|alamat|kota|provinsi|metode pembayaran|referensi|catatan|note|kurir|jasa kirim|no ?resi|nomor resi)$/i.test(hLower)) continue
      const val = toNumber(row[h] || 0)
      if (val >= 0) continue // hanya nilai negatif
      if (!deductionBreakdownMap[hLower]) {
        deductionBreakdownMap[hLower] = { label: h, amount: 0 }
      }
      deductionBreakdownMap[hLower].amount += Math.abs(val)
    }

    // Selisih Ongkir: hanya masukkan ke deductionBreakdown jika selisihOngkir > 0 (beban penjual nyata)
    // Jika ongkir pembeli dan ongkir ekspedisi impas (selisihOngkir === 0), jangan masukkan ke Total Potongan Marketplace
    // Hindari double-count multi-item: jika orderId sudah diproses dengan selisih ongkir identik, skip
    if (selisihOngkir > 0) {
      if (orderId) {
        const prevDiff = shippingDiffByOrderId.get(orderId)
        if (prevDiff !== undefined && prevDiff === selisihOngkir) {
          // Sudah diproses di blok di atas +ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ï¿½ skip
        } else {
          if (!deductionBreakdownMap['shippingDifference']) {
            deductionBreakdownMap['shippingDifference'] = { label: 'Selisih Ongkir', amount: 0 }
          }
          deductionBreakdownMap['shippingDifference'].amount += selisihOngkir
        }
      } else {
        if (!deductionBreakdownMap['shippingDifference']) {
          deductionBreakdownMap['shippingDifference'] = { label: 'Selisih Ongkir', amount: 0 }
        }
        deductionBreakdownMap['shippingDifference'].amount += selisihOngkir
      }
    }

    // Universal shipping difference accumulation dari kolom yang terdeteksi secara dinamis
    if (universalShippingDiffCols.length > 0) {
      let rowShippingDiff = 0
      for (const col of universalShippingDiffCols) {
        const val = toNumber(row[col] || 0)
        if (val !== 0) rowShippingDiff += Math.abs(val)
      }
      if (rowShippingDiff !== 0) {
        shippingDifferenceTotal += rowShippingDiff
        if (orderId) {
          const prevDiff = shippingDiffByOrderId.get(orderId)
          if (prevDiff === undefined) {
            shippingDiffByOrderId.set(orderId, rowShippingDiff)
            if (!deductionBreakdownMap['shippingDifference']) {
              deductionBreakdownMap['shippingDifference'] = { label: 'Selisih Ongkir', amount: 0 }
            }
            deductionBreakdownMap['shippingDifference'].amount += rowShippingDiff
          } else if (prevDiff !== rowShippingDiff) {
            shippingDiffByOrderId.set(orderId, rowShippingDiff)
            if (!deductionBreakdownMap['shippingDifference']) {
              deductionBreakdownMap['shippingDifference'] = { label: 'Selisih Ongkir', amount: 0 }
            }
            deductionBreakdownMap['shippingDifference'].amount += rowShippingDiff
          }
        } else {
          if (!deductionBreakdownMap['shippingDifference']) {
            deductionBreakdownMap['shippingDifference'] = { label: 'Selisih Ongkir', amount: 0 }
          }
          deductionBreakdownMap['shippingDifference'].amount += rowShippingDiff
        }
      }
    }

    if (!products[productKey]) {
      products[productKey] = {
        id: productKey, name: productNameRaw, sku, orders: 0, unitsSold: 0,
        unitsSoldSuccess: 0, unitsSoldReturned: 0,
        grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0,
        marketplaceFees: 0, shippingCost: 0,
        refunds: 0, extraCosts: 0, hpp: hppInputs[productKey] || 0,
        hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal',
        recommendedPrice: 0,
        originalColumns: {},
        uniqueOrders: new Set(),
        packingCostPerUnit: 0,
        originalIndex: originalIndexCounter++,
      }
    }
    // Catat nama kolom asli dari file Excel untuk transparansi audit
    const p0 = products[productKey]
    p0.variation = p0.variation || variation
    if (mapping.orderId && row[mapping.orderId] !== undefined) p0.originalColumns.orderId = mapping.orderId
    if (mapping.productName && row[mapping.productName] !== undefined) p0.originalColumns.productName = mapping.productName
    if (mapping.sku && row[mapping.sku] !== undefined) p0.originalColumns.sku = mapping.sku
    if (mapping.settlementAmount && row[mapping.settlementAmount] !== undefined) p0.originalColumns.settlementAmount = mapping.settlementAmount
    if (mapping.productPrice && row[mapping.productPrice] !== undefined) p0.originalColumns.productPrice = mapping.productPrice
    if (mapping.quantity && row[mapping.quantity] !== undefined) p0.originalColumns.quantity = mapping.quantity
    if (mapping.shippingFee && row[mapping.shippingFee] !== undefined) p0.originalColumns.shippingFee = mapping.shippingFee
    if (mapping.platformCommission && row[mapping.platformCommission] !== undefined) p0.originalColumns.platformCommission = mapping.platformCommission
    if (mapping.refund && row[mapping.refund] !== undefined) p0.originalColumns.refund = mapping.refund
    const p = products[productKey]
    p.orderId = orderId
    p.orders += 1
    if (orderId) p.uniqueOrders.add(orderId)
    p.unitsSold += safeQty
    p.grossRevenue += rowGrossRevenue
    if (safeRefund > 0) {
      p.unitsSoldReturned += safeQty
    } else {
      p.unitsSoldSuccess += safeQty
      p.settlementAmountSuccess += safeSettlement
    }
    p.settlementAmount += netSettlement
    p.marketplaceFees += totalDeductions
    p.shippingCost += shippingFee
    p.refunds += refund
    p.extraCosts += extraCosts
  }

  // Akumulasi total unit sukses dan retur dari semua produk
  totalUnitsSuccess = Object.values(products).reduce((acc, p) => acc + (p.unitsSoldSuccess || 0), 0)
  totalUnitsReturned = Object.values(products).reduce((acc, p) => acc + (p.unitsSoldReturned || 0), 0)

  const totalMarketplaceFees = Object.values(products).reduce((acc, p) => acc + p.marketplaceFees, 0)
    // Hanya hitung settlementAmount sekali per Order ID untuk marketplaceFeeRatio (hindari double-count multi-item)
    let totalSettlement = 0
    const seenOrderIdsForFee = new Set()
    for (const p of Object.values(products)) {
      if (p.orderId) {
        if (seenOrderIdsForFee.has(p.orderId)) continue
        seenOrderIdsForFee.add(p.orderId)
      }
      totalSettlement += p.settlementAmount || 0
    }
    const marketplaceFeeRatio = totalSettlement > 0 ? totalMarketplaceFees / totalSettlement : 0.1
    const productList = Object.values(products).map(p => {
    // HPP selalu 0 sampai pelanggan mengisi sendiri (tidak ada estimasi otomatis)
    p.hppAutoEstimate = 0
    const effectiveHpp = p.hpp || 0
    p.hppTotal = effectiveHpp * p.unitsSoldSuccess
    // Konversi Set uniqueOrders menjadi jumlah pesanan unik
    p.uniqueOrderCount = p.uniqueOrders instanceof Set ? p.uniqueOrders.size : (p.uniqueOrders || 0)
    // Selalu hitung packing per pcs (Biaya Packing / Pcs ï¿½ jumlah produk terjual sukses)
    const packingCostVal = packingCostPerProduct[p.id] || packingCost || 0
    const totalPacking = packingCostVal * p.unitsSoldSuccess
    // packingCostVal sudah per pcs (input user), jangan bagi lagi dengan qty
    const packingCostPerUnit = packingCostVal
    p.packingCostPerUnit = packingCostPerUnit
    p.totalPackingProduk = totalPacking
    const effectiveHppWithPacking = effectiveHpp + packingCostPerUnit

    // --- Proteksi NaN/Infinity di semua operasi aritmatika per-produk ---
    const safeSettlementAmt = isFinite(p.settlementAmountSuccess) ? p.settlementAmountSuccess : 0
    const safeHppTotal = isFinite(p.hppTotal) ? p.hppTotal : 0
    const safePackingTotal = isFinite(p.packingCostPerUnit * p.unitsSoldSuccess) ? p.packingCostPerUnit * p.unitsSoldSuccess : 0
    p.netProfit = safeSettlementAmt - safeHppTotal - safePackingTotal
    if (!isFinite(p.netProfit)) p.netProfit = 0

    p.netMargin = safeSettlementAmt > 0 ? (p.netProfit / safeSettlementAmt) * 100 : 0
    if (!isFinite(p.netMargin)) p.netMargin = 0

    if (p.netProfit < 0) p.category = 'loss'
    else if (p.netMargin < FAKE_STAR_MARGIN_THRESHOLD * 100 && p.unitsSoldSuccess >= 5) p.category = 'fakestar'
    else p.category = 'normal'

    const safeFees = isFinite(p.marketplaceFees) ? p.marketplaceFees : 0
    const safeShip = isFinite(p.shippingCost) ? p.shippingCost : 0
    const safeRefund = isFinite(p.refunds) ? p.refunds : 0
    let perUnitFees = p.unitsSold > 0 ? (safeFees + safeShip + safeRefund) / p.unitsSold : 0
    if (!isFinite(perUnitFees)) perUnitFees = 0

    const calcPrice = calculateRecommendedPrice(effectiveHppWithPacking, marketplaceFeeRatio, targetProfit)
    p.recommendedPrice = calcPrice !== null && isFinite(calcPrice) ? calcPrice : 0
    // Harga Jual & Potongan per pcs (dibagi dengan Quantity agar konsisten untuk semua produk dengan qty > 1)
    p.pricePerUnit = p.unitsSold > 0 ? p.grossRevenue / p.unitsSold : 0
    p.deductionPerUnit = p.unitsSold > 0 ? (p.grossRevenue - p.settlementAmount) / p.unitsSold : 0
    return p
  })

  productList

  // --- FIX: Deduplicate revenue per Order ID ---
  // Jika 1 Order ID berisi multiple produk, hindari perhitungan lipat:
  // - Grup produk per Order ID
  // - Hitung settlementAmount secara proporsional berdasarkan grossRevenue masing-masing produk
  // - Hanya hitung 1 kali per No. Pesanan untuk Total Dana Bersih Cair
  const dedupByOrderId = () => {
    // Hanya lakukan deduplication jika ada orderId di data
    const hasOrderId = productList.some(p => p.orderId)
    if (!hasOrderId) return productList // Jika tidak ada orderId, return asli

    const orderMap = new Map()
    productList.forEach((p) => {
      const oId = p.orderId
      if (!oId) return
      if (!orderMap.has(oId)) {
        // Catat entri pertama per Order ID untuk referensi settlement tingkat order
        orderMap.set(oId, { totalGross: 0, count: 0, firstIndex: -1 })
      }
      const entry = orderMap.get(oId)
      entry.totalGross += p.grossRevenue || 0
      entry.count += 1
      if (entry.firstIndex === -1) entry.firstIndex = productList.findIndex(x => x.orderId === oId)
    })
    // Jika tidak ada orderMap, return productList asli
    if (orderMap.size === 0) return productList

    // Tandai entri pertama per orderId untuk digunakan di summary (hindari double-counting settlement)
    orderMap.forEach(entry => {
      if (entry.firstIndex >= 0) productList[entry.firstIndex].__orderFirstEntry = true
    })

    const dedupInfo = productList.map((p, i) => {
      const oId = p.orderId
      const entry = orderMap.get(oId)
      return {
        ...p,
        // Pertahankan nilai asli per item (jangan menol-kan harga atau potongan item kedua/ketiga)
        // Hanya tandai apakah ini adalah item dalam order multi-item
        _isDeduplicated: !!entry && entry.count > 1,
      }
    })
    return dedupInfo
  }

  const dedupedProductList = dedupByOrderId()

  const lossProducts = dedupedProductList.filter(p => p.category === 'loss')
  const fakeStarProducts = productList.filter(p => p.category === 'fakestar')

  // --- Proteksi NaN di semua agregasi summary ---
  const safeReduce = (arr, key) => arr.reduce((s, p) => {
    const v = isFinite(p[key]) ? p[key] : 0
    return s + v
  }, 0)

  // Ambil semua nilai yang dibutuhkan untuk laba bersih sesungguhnya dengan default 0
  // Hanya hitung settlementAmount sekali per Order ID (dari entri pertama) untuk menghindari double-counting
  const baseSettlementAmount = dedupedProductList.reduce((sum, p) => {
    if (p.orderId && !p.__orderFirstEntry) return sum
    const v = isFinite(p.settlementAmount) ? p.settlementAmount : 0
    return sum + v
  }, 0) + totalReturnedSettlement + totalLogisticsAdjustment
  const totalHppVal = safeReduce(dedupedProductList, 'hppTotal')
  const totalPackingVal = safeReduce(dedupedProductList, 'totalPackingProduk')
  const totalAdCostVal = adCost // diteruskan dari ResultsSection via page.js
  
  const summary = {
    totalOrders: safeReduce(dedupedProductList, 'orders'),
    totalUnits: safeReduce(dedupedProductList, 'unitsSold'),
    totalUnitsSuccess: totalUnitsSuccess,
    totalUnitsReturned: totalUnitsReturned,
    totalAllUnits: totalUnitsSuccess + totalUnitsReturned,
    grossRevenue: safeReduce(dedupedProductList, 'grossRevenue'),
    settlementAmount: baseSettlementAmount,
    totalFees: safeReduce(dedupedProductList, 'marketplaceFees'),
    totalShipping: safeReduce(dedupedProductList, 'shippingCost'),
    totalRefunds: safeReduce(dedupedProductList, 'refunds'),
    totalHpp: safeReduce(dedupedProductList, 'hppTotal'),
    // Langkah 3: Total biaya packing dari semua produk (per pcs)
    totalPacking: safeReduce(dedupedProductList, 'totalPackingProduk'),
    // Langkah 4: Total biaya kemasan luar paket per no. resi unik (opsional)
    totalPackingPerResi: safeReduce(dedupedProductList, 'totalPackingPerResiProduk'),
    // Langkah 1: Total omzet kotor dari harga jual di Excel
    totalGross: safeReduce(dedupedProductList, 'grossRevenue'),
    // Langkah 1: Pecahan potongan marketplace per kolom asli (hanya entri > 0)
    deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0),
    // Langkah 1: Total selisih potongan (Omzet Kotor +ï¿½-ï¿½ï¿½ï¿½ï¿½ Dana Bersih Cair)
    totalGrossDeduction: Math.round(Object.values(deductionBreakdownMap).reduce((acc, d) => acc + Math.abs(d.amount || 0), 0)),
    // Langkah 3: Total biaya iklan/ads periode ini (opsional, diteruskan dari ResultsSection)
    totalAdCost: adCost,
    // Langkah 3: Laba Bersih Sesungguhnya = Dana Bersih Cair - Modal HPP - Packing - Iklan
    labaBersihSesungguhnya: isFinite(baseSettlementAmount) && isFinite(totalHppVal) && isFinite(totalPackingVal) && isFinite(totalAdCostVal)
      ? baseSettlementAmount - totalHppVal - totalPackingVal - totalAdCostVal
      : baseSettlementAmount - totalHppVal - totalPackingVal - totalAdCostVal,
    // globalDeductions dikurangkan dari netProfit agar laba bersih benar-benar akurat
    netProfit: safeReduce(dedupedProductList, 'netProfit') - (isFinite(globalDeductions) ? globalDeductions : 0),
    totalLoss: safeReduce(lossProducts, 'netProfit') < 0 ? Math.abs(safeReduce(lossProducts, 'netProfit')) : 0,
    totalClaims: claims.length,
    claimAmount: (() => {
      let total = 0
      if (claims && Array.isArray(claims)) {
        for (let i = 0; i < claims.length; i++) {
          const v = isFinite(claims[i].difference) ? claims[i].difference : 0
          total += v
        }
      }
      return total
    })(),
    // pastikan claimAmount selalu memiliki nilai (default 0 jika claims kosong atau reduce gagal)
    lossProductCount: lossProducts.length > 0 ? lossProducts.length : 0,
    fakeStarCount: fakeStarProducts.length,
    totalRefundCosts: isFinite(totalRefundCosts) ? totalRefundCosts : 0,
    biayaHangusRetur: isFinite(totalRefundCosts) ? totalRefundCosts : 0,
    // Beban retur (total return loss) ï¿½ï¿½ï¿½ hanya baris isReturned yang terakumulasi di sini,
    // memotong Laba Bersih Toko. Baris isCancelled tidak berkontribusi apa pun.
    totalReturnLoss: isFinite(totalRefundCosts) ? totalRefundCosts : 0,
    shippingDifferenceTotal: summaryShippingDiffTotal,
    shippingDifferenceItems: shippingDifferenceItems,
    globalDeductions: isFinite(globalDeductions) ? globalDeductions : 0,
    returnedOrders: returnedOrders,
    claims: claims,
    hasOrderIdColumn: hasOrderIdColumn,
  }

  // Kumpulkan semua nama kolom asli dari mapping untuk ditampilkan di Langkah 1
  const detectedColumns = Object.entries(mapping)
    .filter(([k]) => !k.startsWith('meta_'))
    .map(([, v]) => v)
    .filter(Boolean)

  // === SAFETY NET: jika total masih 0 padahal ada baris data, scan langsung ===
  // Kolom asli Excel untuk memastikan Gross_Product_Sales dan Net_Settlement_Amount
  // selalu terbaca walaupun semua path pemadat otomatis gagal.
  if (rows.length > 0) {
    const grossCols = ['Gross_Product_Sales', 'Gross Product Sales', 'gross_product_sales', 'gross product sales', 'Total Harga Produk', 'Subtotal Produk', 'Total Penjualan']
    const netCols = ['Net_Settlement_Amount', 'Net Settlement Amount', 'net_settlement_amount', 'net settlement amount', 'Total Penghasilan', 'Total Pendapatan']
    const normGrossCols = grossCols.map(g => normalizeHeader(g))
    const normNetCols = netCols.map(n => normalizeHeader(n))
    let emergencyGross = 0
    let emergencyNet = 0
    for (const row of rows) {
      // Safety net juga harus mengecualikan baris batal dan retur,
      // agar totalGrossSales, totalDeductions, dan totalSettlement
      // hanya mencakup pesanan selesai.
      const _safetyStatus = getStr(row, 'status', ['Status Pesanan', 'status', 'status pesanan', 'order status', 'order_status', 'Status Settlement', 'status settlement'])
      const _safetyStatusClass = classifyOrderStatus(_safetyStatus)
      if (_safetyStatusClass === 'cancelled' || _safetyStatusClass === 'returned') continue

      // Cari kolom gross per baris (normalized match)
      for (const h of Object.keys(row)) {
        const nh = normalizeHeader(h)
        if (normGrossCols.includes(nh) && row[h] !== undefined && row[h] !== '') {
          emergencyGross += toNumber(row[h])
          break
        }
      }
      // Cari kolom net per baris (normalized match)
      for (const h of Object.keys(row)) {
        const nh = normalizeHeader(h)
        if (normNetCols.includes(nh) && row[h] !== undefined && row[h] !== '') {
          emergencyNet += toNumber(row[h])
          break
        }
      }
    }
    // Override summary jika safety net menemukan nilai yang lebih tinggi
    if (emergencyGross > summary.totalGross) {
      summary.totalGross = emergencyGross
      summary.grossRevenue = emergencyGross
    }
    if (emergencyNet > summary.settlementAmount) {
      summary.settlementAmount = emergencyNet
    }
    // Recalculate totalGrossDeduction
    summary.totalGrossDeduction = summary.totalGross - summary.settlementAmount
  }

  // === Rekonsiliasi akhir untuk semua marketplace (termasuk Tokopedia) ===
  // Pastikan setiap kolom potongan yang belum tercatat diuraikan menggunakan nama
  // header asli Excel, dan selisih sisa dialokasikan ke 'Lainnya / Tidak Teridentifikasi'.
  const headersCalc = rows.length > 0 ? Object.keys(rows[0] || {}) : []
  const totalGrossCalc = Number(summary.totalGross || 0)
  const settlementCalc = Number(summary.settlementAmount || 0)
  const totalGrossDeductionCalc = Math.max(0, Math.round(totalGrossCalc - settlementCalc))
  reconcileDeductionBreakdown(
    deductionBreakdownMap,
    totalGrossDeductionCalc,
    rows,
    headersCalc,
    totalGrossCalc,
    settlementCalc,
    []
  )
  // Sinkronkan ulang deductionBreakdown setelah reconcile
  summary.deductionBreakdown = Object.values(deductionBreakdownMap).filter(d => d.amount > 0)
  summary.totalGrossDeduction = Math.round(Object.values(deductionBreakdownMap).reduce((acc, d) => acc + Math.abs(d.amount || 0), 0))

  return { summary, products: productList, lossProducts, fakeStarProducts, claims, returnedOrders, hasOrderIdColumn, detectedColumns }
}

function generateMassUpdateExcel(
  products,
  targetProfit = 0.15,
  packingCost = 0,
  packingCostPerProduct = {},
  feeRatio = 0.1,
  summary = {},
  adCostPeriod = 0,
  fileName = 'Laporan Audit Toko.xlsx',
  marketplace = 'Marketplace',
  returnedOrders = [],
  shippingDifferenceItems = [],
  logisticsClaimItems = []
) {
  const HEADER_FILL = '1E3A8A'
  const HEADER_FONT = { sz: 11, color: { rgb: 'FFFFFF' }, bold: true }
  const HEADER_ALIGNMENT = { horizontal: 'center', vertical: 'center', wrapText: true }
  const HEADER_BORDER = {
    top: { style: 'thin', color: { rgb: '9CA3AF' } },
    bottom: { style: 'thin', color: { rgb: '9CA3AF' } },
    left: { style: 'thin', color: { rgb: '9CA3AF' } },
    right: { style: 'thin', color: { rgb: '9CA3AF' } },
  }
  const DATA_BORDER = {
    top: { style: 'thin', color: { rgb: 'E5E7EB' } },
    bottom: { style: 'thin', color: { rgb: 'E5E7EB' } },
    left: { style: 'thin', color: { rgb: 'E5E7EB' } },
    right: { style: 'thin', color: { rgb: 'E5E7EB' } },
  }
  const headerStyle = {
    font: HEADER_FONT,
    fill: { fgColor: { rgb: HEADER_FILL } },
    alignment: HEADER_ALIGNMENT,
    border: HEADER_BORDER,
  }
  const dataStyle = { border: DATA_BORDER }
  // Pembulatan persentase/margin maksimal 4 desimal untuk menghindari deret desimal panjang
  // seperti 0.059000000000000004 saat ditulis ke sel Excel
  const roundPct = (val) => Number(Number(val || 0).toFixed(4))
  const rows = []

  for (const p of products) {
    const units = Math.max(p.unitsSold || 0, 1)
    const orders = p.orders || 0
    const uniqueOrderCount = Number(p.uniqueOrderCount) || orders || 0
    const hppValue = Number(p.hpp) || 0
    const packingCostVal = Number(packingCostPerProduct[p.id]) || 0
    // Selalu hitung packing per pcs (Biaya Packing / Pcs ï¿½ qty terjual)
    const totalPackingProduk = packingCostVal * units
    // Tampilkan nilai packingPerPcs yang diinput user (bukan total/units)
    const packingPerUnit = packingCostVal || 0

    const grossRevenue = p.grossRevenue || p.totalGross || 0
    const oldPrice =
      p.productPrice > 0
        ? p.productPrice
        : units > 0
          ? grossRevenue / units
          : 0
    const netReceivedPerUnit =
      units > 0 ? (p.settlementAmount || 0) / units : 0

    const computedFeeRate =
      oldPrice > netReceivedPerUnit
        ? Math.min((oldPrice - netReceivedPerUnit) / oldPrice, 0.75)
        : feeRatio

    const totalModalUnit = hppValue + packingPerUnit

    const recommendedPrice = calculateRecommendedPrice(
      totalModalUnit,
      computedFeeRate,
      targetProfit
    )

    let finalRecommendedPrice = recommendedPrice
    const netProfitProduk =
      (p.settlementAmount || 0) - (hppValue * units + totalPackingProduk)

    if (
      netProfitProduk < 0 &&
      finalRecommendedPrice > 0 &&
      finalRecommendedPrice <= oldPrice
    ) {
      finalRecommendedPrice = Math.ceil(oldPrice / 1000) * 1000 - 100
      if (finalRecommendedPrice <= oldPrice) finalRecommendedPrice += 1000
    }

    const realNetRevenue =
      finalRecommendedPrice > 0
        ? finalRecommendedPrice * (1 - computedFeeRate)
        : 0
    let realProfitPerUnit =
      finalRecommendedPrice > 0 ? realNetRevenue - totalModalUnit : 0
    let realMarginPercent =
      finalRecommendedPrice > 0
        ? (realProfitPerUnit / finalRecommendedPrice) * 100
        : 0

    const hasHpp = hppValue > 0 || packingCostVal > 0

    let priceDiff = hasHpp ? (finalRecommendedPrice - oldPrice) : 0

    let statusBaru
    const isMarginAboveTarget = finalRecommendedPrice > 0 && finalRecommendedPrice < oldPrice
    if (realProfitPerUnit <= 0) {
      statusBaru = 'Rugi'
    } else if (isMarginAboveTarget) {
      statusBaru = 'Sehat (Harga Lama Sudah di Atas Target)'
    } else if (realMarginPercent > 0 && realMarginPercent < 10) {
      statusBaru = 'Margin Tipis'
    } else {
      statusBaru = 'Sehat (Untung)'
    }

    const marketplaceDeductionPerUnit = oldPrice * computedFeeRate

    const oldProfitPerUnit =
      oldPrice > 0
        ? oldPrice - marketplaceDeductionPerUnit - totalModalUnit
        : 0

    // === ANTI-TURUN HARGA ===
    // Jika status "Sehat (Harga Lama Sudah di Atas Target)" berarti Harga Jual Lama
    // sudah memberikan margin di atas target. Jangan turunkan harga ke target 15%,
    // pertahankan Harga Jual Lama agar pedagang tidak rugi saat ekspor.
    if (statusBaru === 'Sehat (Harga Lama Sudah di Atas Target)') {
      finalRecommendedPrice = oldPrice
      priceDiff = 0
      realProfitPerUnit = oldProfitPerUnit
      realMarginPercent = oldPrice > 0 ? (oldProfitPerUnit / oldPrice) * 100 : 0
    }

    rows.push({
      no: rows.length + 1,
      sku: p.sku || '-',
      name: p.name,
      unitsSold: units,
      oldPrice: Math.round(oldPrice),
      marketplaceDeduction: Math.round(marketplaceDeductionPerUnit),
      hpp: Math.round(hppValue),
      packingPerUnit: Math.round(packingPerUnit),
      oldProfit: Math.round(oldProfitPerUnit),
      marginLama: oldPrice > 0 ? Number(Math.round((oldProfitPerUnit / oldPrice) * 1000) / 10).toFixed(4) : 0,
      targetProfitPct: Number((targetProfit * 100).toFixed(4)),
      newPrice: hasHpp ? Math.round(finalRecommendedPrice) : 0,
      priceDiff: Math.round(priceDiff),
      estProfit: Math.round(realProfitPerUnit),
      estMargin: Number(Math.round(realMarginPercent * 10) / 10).toFixed(4),
      status: hasHpp ? statusBaru : 'Belum Diisi HPP',
      hasHpp,
    })
  }

  // ================================================================
  // SHEET 1: Rekomendasi_Harga_Baru
  // ================================================================
  const ws1Headers = [
    'No', 'Kode SKU', 'Nama Produk', 'Terjual Sukses (Pcs)',
    'Harga Jual Lama (Rp)', 'Potongan Marketplace / Pcs (Rp)',
    'Modal HPP / Pcs (Rp)', 'Biaya Packing / Pcs (Rp)',
    'Laba/Rugi Lama / Pcs (Rp)', 'Margin Lama (%)',
    'Target Profit (%)', 'Harga Jual Baru (Rp)',
    'Selisih Harga (Rp)', 'Estimasi Untung Baru / Pcs (Rp)',
    'Estimasi Margin Baru (%)', 'Status & Rekomendasi',
  ]

  // Header row dengan gaya profesional
  const ws1HeaderCells = ws1Headers.map(h => ({
    t: 's',
    v: h,
    s: headerStyle,
  }))

  const ws1Data = [ws1HeaderCells]

  for (const r of rows) {
    ws1Data.push([
      { t: 'n', v: r.no, s: dataStyle, z: '0' },
      { t: 's', v: r.sku || r.variation || '-', s: dataStyle },
      { t: 's', v: r.name, s: dataStyle },
      { t: 'n', v: r.unitsSold, s: dataStyle, z: '#,##0' },
      { t: 'n', v: r.oldPrice, s: dataStyle, z: '"Rp"#,##0' },
      { t: 'n', v: r.marketplaceDeduction, s: dataStyle, z: '"Rp"#,##0' },
      { t: 'n', v: r.hpp, s: dataStyle, z: '"Rp"#,##0' },
      { t: 'n', v: r.packingPerUnit, s: dataStyle, z: '"Rp"#,##0' },
      { t: 'n', v: r.oldProfit, s: dataStyle, z: '"Rp"#,##0' },
      { t: 'n', v: roundPct(r.marginLama / 100), s: dataStyle, z: '0.0%' },
      { t: 'n', v: roundPct(r.targetProfitPct / 100), s: dataStyle, z: '0%' },
      { t: r.hasHpp ? 'n' : 's', v: r.hasHpp ? r.newPrice : 'Belum Diisi HPP', s: dataStyle, z: '"Rp"#,##0' },
      { t: 'n', v: r.priceDiff, s: dataStyle, z: '"Rp"#,##0' },
      { t: 'n', v: r.estProfit, s: dataStyle, z: '"Rp"#,##0' },
      { t: 'n', v: roundPct(r.estMargin / 100), s: dataStyle, z: '0.0%' },
      { t: 's', v: r.status, s: dataStyle },
    ])
  }

  const ws1 = XLSX.utils.aoa_to_sheet(ws1Data)

  // Tinggi baris header yang lega
  ws1['!rows'] = [{ hpt: 30 }]

  const widths1 = [
    { wch: 5 },   // No
    { wch: 15 },  // Kode SKU
    { wch: 35 },  // Nama Produk
    { wch: 15 },  // Terjual Sukses (Pcs)
    { wch: 18 },  // Harga Jual Lama (Rp)
    { wch: 22 },  // Potongan Marketplace / Pcs (Rp)
    { wch: 18 },  // Modal HPP / Pcs (Rp)
    { wch: 18 },  // Biaya Packing / Pcs (Rp)
    { wch: 18 },  // Laba/Rugi Lama / Pcs (Rp)
    { wch: 12 },  // Margin Lama (%)
    { wch: 12 },  // Target Profit (%)
    { wch: 18 },  // Harga Jual Baru (Rp)
    { wch: 18 },  // Selisih Harga (Rp)
    { wch: 20 },  // Estimasi Untung Baru / Pcs (Rp)
    { wch: 15 },  // Estimasi Margin Baru (%)
    { wch: 25 },  // Status & Rekomendasi
  ]
  ws1['!cols'] = widths1

  // ================================================================
  // SHEET 2: Ringkasan_Audit_Toko
  // ================================================================
  const fileNameLabel = fileName || 'Laporan Audit Toko.xlsx'
  const MARKETPLACE_DISPLAY_NAMES = {
    auto: 'Terdeteksi Otomatis',
    shopee: 'Shopee',
    tiktok: 'TikTok Shop',
    tokopedia: 'Tokopedia',
    lazada: 'Lazada',
    bukalapak: 'Bukalapak'
  }
  const marketplaceLabel = MARKETPLACE_DISPLAY_NAMES[marketplace] || marketplace || 'Marketplace'

  const totalGross = Number(summary?.totalGross || 0)
  const totalGrossDeduction = Number(summary?.totalGrossDeduction || 0)
  const settlementAmount = Number(summary?.settlementAmount || 0)
  // Hitung Total Modal HPP langsung dari array produk aktif (hpp × unitsSold),
  // agar tidak nol meskipun summary lama belum terisi. Sumber kebenaran adalah
  // state produk yang diedit user di HppInputTable, bukan summary parser.
  let totalHppFromProducts = 0
  for (const p of products) {
    const hppValue = Number(p.hpp) || 0
    const units = Math.max(p.unitsSold || 0, 1)
    totalHppFromProducts += hppValue * units
  }
  const totalHpp = totalHppFromProducts > 0 ? totalHppFromProducts : Number(summary?.totalHpp || 0)
  // Hitung Total Biaya Packing langsung dari products (packingPerUnit ï¿½ unitsSold per produk)
  let totalPackingFromProducts = 0
  for (const p of products) {
    const units = Math.max(p.unitsSold || 0, 1)
    const packingCostVal = Number(packingCostPerProduct[p.id]) || 0
    totalPackingFromProducts += packingCostVal * units
  }
  const totalPackingAll = Number(totalPackingFromProducts || summary?.totalPacking || 0)
  const totalAdCost = Number(adCostPeriod || 0)
  const totalRefundCosts = Number(summary?.totalRefundCosts || summary?.biayaHangusRetur || 0)
  const totalSelisihOngkir = Number(summary?.shippingDifferenceTotal || summary?.claimAmount || 0)
  const returnedOrdersCount = Array.isArray(returnedOrders) ? returnedOrders.length : 0
  const totalUnitsSuccess = Number(summary?.totalUnitsSuccess || 0)
  const totalOrders = Number(summary?.totalOrders || 0)
  const targetProfitPct = Number(targetProfit || 0) * 100

  const totalPengeluaranInternal = totalHpp + totalPackingAll + totalAdCost
  const labaBersih = settlementAmount - totalPengeluaranInternal
  const marginLabaBersih = totalGross > 0 ? labaBersih / totalGross : 0

  // Proyeksi baru berdasarkan rekomendasi harga .900 (Sheet 1)
  // Estimasi Total Laba Bersih Baru = Laba Bersih Toko Sesungguhnya + total kenaikan profit
  // hanya dari produk yang Harga Jual Baru > Harga Jual Lama (naik harga).
  // Jika Harga Jual Baru <= Harga Jual Lama, pertahankan Laba/Rugi Lama (tidak diturunkan).
  // Jika Belum Diisi HPP, gunakan Laba/Rugi Lama.
  let totalProfitIncrease = 0
  let hasAnyHppUpdated = false
  for (const r of rows) {
    const units = r.unitsSold || 0
    if (r.hasHpp && r.newPrice && r.newPrice > 0 && r.newPrice > r.oldPrice) {
      // Harga jual baru lebih tinggi dari lama - gunakan estimasi baru, hitung kenaikan profit
      hasAnyHppUpdated = true
      const oldProfitUnit = r.oldProfit || 0
      const newProfitUnit = r.estProfit || 0
      const increase = Math.max(0, newProfitUnit - oldProfitUnit) * units
      totalProfitIncrease += increase
    }
    // Jika newPrice <= oldPrice: pertahankan Laba/Rugi Lama (tidak diturunkan)
    // Jika Belum Diisi HPP: gunakan Laba/Rugi Lama
  }

  let estimasiTotalLabaBaru
  let potensiKenaikanProfit
  if (!hasAnyHppUpdated || totalProfitIncrease === 0) {
    estimasiTotalLabaBaru = labaBersih
    potensiKenaikanProfit = 0
  } else {
    estimasiTotalLabaBaru = labaBersih + totalProfitIncrease
    potensiKenaikanProfit = totalProfitIncrease
  }

  // Pecahan potongan per kolom asli Excel (dari deductionBreakdown)
  const deductionBreakdown = Array.isArray(summary?.deductionBreakdown) ? summary.deductionBreakdown : []

  // --- Gaya tambahan untuk Sheet 2 ---
  const SECTION_FONT = { sz: 11, color: { rgb: 'FFFFFF' }, bold: true }
  const sectionStyle = {
    font: SECTION_FONT,
    fill: { fgColor: { rgb: HEADER_FILL } },
    alignment: { horizontal: 'left', vertical: 'center' },
    border: HEADER_BORDER,
  }
  const LABEL_FONT = { sz: 10, color: { rgb: '374151' } }
  const LABEL_BOLD_FONT = { sz: 10, color: { rgb: '374151' }, bold: true }
  const VALUE_FONT = { sz: 10, color: { rgb: '111827' } }
  const VALUE_BOLD_FONT = { sz: 10, color: { rgb: '111827' }, bold: true }
  const PROFIT_FILL = { fgColor: { rgb: 'D1FAE5' } } // hijau lembut
  const LOSS_FILL = { fgColor: { rgb: 'FEE2E2' } }   // merah lembut

  const addSection = (title) => {
    ws2Data.push([
      { t: 's', v: title, s: sectionStyle },
      { t: 's', v: '', s: sectionStyle },
    ])
  }

  const addRow = (label, value, numFormat, labelStyle = LABEL_FONT, valueStyle = VALUE_FONT, cellFill = null) => {
    ws2Data.push([
      { t: 's', v: label, s: { ...dataStyle, font: labelStyle, fill: cellFill } },
      {
        t: typeof value === 'number' ? 'n' : 's',
        v: value,
        s: { ...dataStyle, font: valueStyle, fill: cellFill, z: numFormat },
      },
    ])
  }

  const ws2Headers = ['Ringkasan Audit Toko', 'Nilai']
  const ws2HeaderCells = ws2Headers.map(h => ({
    t: 's',
    v: h,
    s: headerStyle,
  }))

  const ws2Data = [ws2HeaderCells]

  // --- 1. IDENTITAS & PARAMETER AUDIT ---
  addSection('1. IDENTITAS & PARAMETER AUDIT')
  addRow('Nama File Laporan', fileNameLabel)
  addRow('Platform Marketplace', marketplaceLabel)
  addRow('Total Pesanan Selesai', totalOrders, '0')
  addRow('Total Unit Terjual', totalUnitsSuccess, '#,##0')
  addRow('Target Profit Bersih Dipilih (%)', targetProfitPct / 100, '0%')

  // --- 2. REKAPITULASI DANA MARKETPLACE ---
  addSection('2. REKAPITULASI DANA MARKETPLACE')
  addRow('Total Omzet Kotor', totalGross, '"Rp"#,##0')
  addRow('Total Potongan Marketplace', totalGrossDeduction, '"Rp"#,##0')
  addRow('Total Dana Bersih Cair', settlementAmount, '"Rp"#,##0')

  // --- 3. RINCIAN KOMPONEN POTONGAN & KEBOCORAN DANA ---
  addSection('3. RINCIAN KOMPONEN POTONGAN & KEBOCORAN DANA')
  if (deductionBreakdown.length > 0) {
    let breakdownTotal = 0
    // Gabungkan item dengan label yang sama (case-insensitive) dan jumlahkan nominal
    const groupedDeduction = {}
    for (const item of deductionBreakdown) {
      const amt = Number(item.amount || 0)
      if (amt > 0) {
        const key = String(item.label || 'Potongan Lainnya').toLowerCase().trim()
        if (!groupedDeduction[key]) {
          groupedDeduction[key] = { label: String(item.label || 'Potongan Lainnya'), amount: 0 }
        }
        groupedDeduction[key].amount += amt
      }
    }
    for (const key of Object.keys(groupedDeduction)) {
      const item = groupedDeduction[key]
      addRow(item.label, item.amount, '"Rp"#,##0')
      breakdownTotal += item.amount
    }
    // Cetak baris Info Audit: Selisih Ongkir (Beban Penjual) jika nilainya > 0
    if (totalSelisihOngkir > 0) {
      addRow('Info Audit: Selisih Ongkir (Beban Penjual)', totalSelisihOngkir, '"Rp"#,##0')
      breakdownTotal += totalSelisihOngkir
    }
    // totalRefundCosts tidak ada di deductionBreakdown (dc.key === 'refund' diabaikan saat build map)
    // Cetak sebagai baris terpisah
    if (totalRefundCosts > 0) {
      addRow('Total Biaya Hangus Akibat Retur / Batal', totalRefundCosts, '"Rp"#,##0', LABEL_BOLD_FONT, VALUE_BOLD_FONT)
      breakdownTotal += totalRefundCosts
    }
    // Pastikan penjumlahan rincian cocok 100% dengan Total Potongan Marketplace (Bagian 2)
    const selisihPenyesuaian = totalGrossDeduction - breakdownTotal
    if (selisihPenyesuaian > 0) {
      addRow('Rincian Lainnya (Penyesuaian)', selisihPenyesuaian, '"Rp"#,##0')
    }
  } else {
    addRow('Tidak ada data pecahan potongan yang terbaca dari file', 0, '"Rp"#,##0')
    if (totalSelisihOngkir > 0) {
      addRow('Info Audit: Selisih Ongkir (Beban Penjual)', totalSelisihOngkir, '"Rp"#,##0')
    }
    if (totalRefundCosts > 0) {
      addRow('Total Biaya Hangus Akibat Retur / Batal', totalRefundCosts, '"Rp"#,##0', LABEL_BOLD_FONT, VALUE_BOLD_FONT)
    }
    const selisihPenyesuaian = totalGrossDeduction - totalSelisihOngkir - totalRefundCosts
    if (selisihPenyesuaian > 0) {
      addRow('Rincian Lainnya (Penyesuaian)', selisihPenyesuaian, '"Rp"#,##0')
    }
  }
  addRow('Jumlah Pesanan Retur / Batal', returnedOrdersCount, '0')

  // --- 4. PENGELUARAN INTERNAL & LABA BERSIH TOKO ---
  addSection('4. PENGELUARAN INTERNAL & LABA BERSIH TOKO')
  addRow('Total Modal Produk (HPP)', totalHpp, '"Rp"#,##0')
  addRow('Total Biaya Packing', totalPackingAll, '"Rp"#,##0')
  addRow('Total Biaya Iklan / Ads', totalAdCost, '"Rp"#,##0')
  addRow('Total Pengeluaran Internal Toko (HPP + Packing + Iklan)', totalPengeluaranInternal, '"Rp"#,##0', LABEL_BOLD_FONT, VALUE_BOLD_FONT)

  const isProfit = labaBersih >= 0
  const labaFill = isProfit ? PROFIT_FILL : LOSS_FILL
  const labaValueColor = isProfit ? { rgb: '065F46' } : { rgb: '991B1B' }
  addRow(
    'Laba Bersih Toko Sesungguhnya (Rp)',
    labaBersih,
    '"Rp"#,##0',
    LABEL_BOLD_FONT,
    { ...VALUE_BOLD_FONT, color: labaValueColor },
    labaFill
  )
  addRow('Margin Laba Bersih Toko (%)', roundPct(marginLabaBersih), '0.00%')

  // --- 5. PROYEKSI HASIL SETELAH UPDATE HARGA JUAL BARU ---
  addSection('5. PROYEKSI HASIL SETELAH UPDATE HARGA JUAL BARU')
  addRow('Estimasi Total Laba Bersih Baru (Jika Harga Diperbarui)', estimasiTotalLabaBaru, '"Rp"#,##0', LABEL_BOLD_FONT, VALUE_BOLD_FONT)
  addRow('Potensi Kenaikan Profit Tambahan (+Rp)', potensiKenaikanProfit, '"Rp"#,##0', LABEL_BOLD_FONT, VALUE_BOLD_FONT)

  // --- 6. RINCIAN PESANAN SELISIH ONGKIR & BIAYA RETUR ---
  const claimsList = Array.isArray(shippingDifferenceItems) ? shippingDifferenceItems : []
  const returnedList = Array.isArray(returnedOrders) ? returnedOrders : []
  const hasShippingOrReturnDetail = claimsList.length > 0 || returnedList.length > 0

  if (hasShippingOrReturnDetail) {
    addSection('6. RINCIAN PESANAN SELISIH ONGKIR & BIAYA RETUR')

    // Header tabel detail (5 kolom) dengan gaya header biru tua (#1E3A8A) teks putih tebal
    ws2Data.push([
      { t: 's', v: 'No. Pesanan', s: headerStyle },
      { t: 's', v: 'Nama Produk', s: headerStyle },
      { t: 's', v: 'SKU', s: headerStyle },
      { t: 's', v: 'Keterangan / Status', s: headerStyle },
      { t: 's', v: 'Nominal Beban (Rp)', s: headerStyle },
    ])

    let grandTotalDiff = 0

    // Data dari claims (selisih ongkir)
    for (const c of claimsList) {
      const nominal = Number(c.difference || 0)
      grandTotalDiff += nominal
      ws2Data.push([
        { t: 's', v: String(c.orderId || '-'), s: dataStyle },
        { t: 's', v: String(c.product || '-'), s: dataStyle },
        { t: 's', v: String(c.sku || '-'), s: dataStyle },
        { t: 's', v: String(c.shippingDiffSource || 'Selisih Ongkir'), s: dataStyle },
        { t: 'n', v: nominal, s: { ...dataStyle, z: '"Rp"#,##0' } },
      ])
    }

    // Data dari returnedOrders (biaya retur / pengembalian dana)
    for (const r of returnedList) {
      const nominal = Math.abs(Number(r.burnCost || r.adminShippingLoss || r.refundLoss || r.lossAmount || r.settlementAmount || r.nominal || r.lostFeeAmount || r.returnCost || r.refundAmount || 0))
      grandTotalDiff += nominal
      ws2Data.push([
        { t: 's', v: String(r.orderId || '-'), s: dataStyle },
        { t: 's', v: String(r.productName || r.product || '-'), s: dataStyle },
        { t: 's', v: String(r.sku || '-'), s: dataStyle },
        { t: 's', v: 'Retur / Pengembalian Dana', s: dataStyle },
        { t: 'n', v: nominal, s: { ...dataStyle, z: '"Rp"#,##0' } },
      ])
    }

    // Baris Total
    ws2Data.push([
      { t: 's', v: '', s: dataStyle },
      { t: 's', v: '', s: dataStyle },
      { t: 's', v: '', s: dataStyle },
      { t: 's', v: 'TOTAL', s: { ...dataStyle, font: { ...LABEL_BOLD_FONT } } },
      { t: 'n', v: grandTotalDiff, s: { ...dataStyle, font: VALUE_BOLD_FONT, z: '"Rp"#,##0' } },
    ])
  }

  // --- 7. RINCIAN KLAIM GANTI RUGI LOGISTIK (DANA MASUK) ---
  const logisticsClaimsList = Array.isArray(logisticsClaimItems) ? logisticsClaimItems : []
  if (logisticsClaimsList.length > 0) {
    addSection('7. RINCIAN KLAIM GANTI RUGI LOGISTIK (DANA MASUK)')

    ws2Data.push([
      { t: 's', v: 'No. Pesanan', s: headerStyle },
      { t: 's', v: 'Nama Produk', s: headerStyle },
      { t: 's', v: 'SKU', s: headerStyle },
      { t: 's', v: 'Status / Keterangan', s: headerStyle },
      { t: 's', v: 'Nominal Klaim (Rp)', s: headerStyle },
    ])

    let grandTotalClaim = 0
    for (const c of logisticsClaimsList) {
      const nominal = Number(c.amount || 0)
      grandTotalClaim += nominal
      ws2Data.push([
        { t: 's', v: String(c.orderId || '-'), s: dataStyle },
        { t: 's', v: String(c.product || '-'), s: dataStyle },
        { t: 's', v: String(c.sku || '-'), s: dataStyle },
        { t: 's', v: String(c.status || '-'), s: dataStyle },
        { t: 'n', v: nominal, s: { ...dataStyle, z: '"Rp"#,##0' } },
      ])
    }

    // Baris Total
    ws2Data.push([
      { t: 's', v: '', s: dataStyle },
      { t: 's', v: '', s: dataStyle },
      { t: 's', v: '', s: dataStyle },
      { t: 's', v: 'TOTAL', s: { ...dataStyle, font: { ...LABEL_BOLD_FONT } } },
      { t: 'n', v: grandTotalClaim, s: { ...dataStyle, font: VALUE_BOLD_FONT, z: '"Rp"#,##0' } },
    ])
  }

  const ws2 = XLSX.utils.aoa_to_sheet(ws2Data)

  // Tinggi baris header sheet 2
  ws2['!rows'] = [{ hpt: 30 }]

  const widths2 = [
    { wch: 55 }, // Label / No. Pesanan
    { wch: 35 }, // Nama Produk / Nilai
    { wch: 15 }, // SKU
    { wch: 30 }, // Keterangan / Status
    { wch: 20 }, // Nominal Beban (Rp)
  ]
  ws2['!cols'] = widths2

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws1, 'Rekomendasi_Harga_Baru')
  XLSX.utils.book_append_sheet(wb, ws2, 'Ringkasan_Audit_Toko')

  return XLSX.write(wb, { bookType: 'xlsx', type: 'array', cellStyles: true })
}

function formatRupiah(amount) {
  const n = Math.round(amount || 0)
  return 'Rp ' + n.toLocaleString('id-ID')
}

function formatPercent(val) {
  const n = isFinite(val) ? val : 0
  return `${n.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`
}

/* ============================================================================
   FIXED PRODUCTS DATA - 5 produk tetap untuk semua marketplace
   ============================================================================ */

const FIXED_PRODUCTS = [
  {
    name: 'Kemeja Katun Premium',
    sku: 'KM001',
    hpp: 65000,
    discount: 10,
    qty: 1,
  },
  {
    name: 'Botol Minum Sport 1L',
    sku: 'BS001',
    hpp: 25000,
    discount: 0,
    qty: 1,
  },
  {
    name: 'Kaos Polos Combed 30s',
    sku: 'CP001',
    hpp: 20000,
    discount: 15,
    qty: 50,
  },
  {
    name: 'Tas Ransel Laptop Waterproof',
    sku: 'TR001',
    hpp: 80000,
    discount: 5,
    qty: 10,
  },
  {
    name: 'Headset Bluetooth TWS',
    sku: 'HB001',
    hpp: 30000,
    discount: 10,
    qty: 20,
  },
]

/* ============================================================================
   Generate 100 transaksi simulasi untuk setiap marketplace
   ============================================================================ */

function generateExampleData(marketplace = 'shopee') {
  const data = []
  const baseOrderId = marketplace === 'shopee' ? 1000001 :
    marketplace === 'tiktok' ? 2000001 :
    marketplace === 'tokopedia' ? 3000001 :
    marketplace === 'lazada' ? 4000001 : 5000001

  const distribution = [20, 20, 20, 20, 20]

  for (let prodIdx = 0; prodIdx < FIXED_PRODUCTS.length; prodIdx++) {
    const product = { ...FIXED_PRODUCTS[prodIdx] }
    const count = distribution[prodIdx] || 20
    const idOffset = prodIdx * 20

    for (let i = 0; i < count; i++) {
      const orderId = baseOrderId + idOffset + i

      // === Hitung nilai-nilai dasar per baris ===
      const salePrice = prodIdx === 0 ? 145000 :
        prodIdx === 1 ? 38000 :
        prodIdx === 2 ? 60000 :
        prodIdx === 3 ? 105000 : 50000

      const discPct = product.discount
      const discAmount = Math.round(salePrice * discPct / 100)
      const adminFee = Math.round(salePrice * 0.10)
      const transFee = Math.round(salePrice * 0.03)
      const buyerOngkir = Math.round(salePrice * 0.05)

      // === Tas Ransel (prodIdx 3): 10 baris pertama dengan selisih ongkir Rp30.000 ===
      let estOngkir, ongkirDibayar
      if (prodIdx === 3 && i < 10) {
        ongkirDibayar = 0
        estOngkir = 30000
      } else {
        ongkirDibayar = buyerOngkir
        estOngkir = buyerOngkir
      }

      // === Headset (prodIdx 4): 5 baris pertama dengan Pengembalian Dana ===
      let refund = 0
      if (prodIdx === 4 && i < 5) {
        refund = Math.round(salePrice * 0.10)
      }

      const totalSettlement = salePrice - discAmount - adminFee - transFee - ongkirDibayar - estOngkir - refund

      // === Buat objek baris dengan SEMUA kemungkinan nama kolom ===
      const item = {
        // No. Pesanan / No Invoice / Order ID (semua marketplace)
        'No. Pesanan': `PESANAN${orderId}`,
        'No Invoice': `INV${orderId}`,
        'Order ID': `ORD${orderId}`,

        // Nama Produk / Product Name
        'Nama Produk': product.name,
        'Product Name': product.name,

        // SKU
        SKU: product.sku,

        // Jumlah Terjual / Quantity / Quantity Sold (selalu 1)
        'Jumlah Terjual': 1,
        Quantity: 1,
        'Quantity Sold': 1,

        // Harga Produk / Harga Jual Kotor
        'Harga Asli Produk': salePrice,
        'Harga Produk': salePrice,
        'Product Price': salePrice,

        // Diskon
        'Diskon Penjual': `${discPct}%`,
        Diskon: `${discPct}%`,
        'Seller Discount': `${discPct}%`,

        // Biaya Administrasi / Platform Commission / Platform Fee
        'Biaya Administrasi': adminFee,
        'Platform Commission': adminFee,
        'Platform Fee': adminFee,

        // Biaya Transaksi
        'Biaya Transaksi': transFee,

        // Biaya Layanan Gratis Ongkir XTRA (khusus Shopee)
        'Biaya Layanan Gratis Ongkir XTRA': 0,

        // Ongkir Dibayar Pembeli / Buyer Shipping / Ongkir
        'Ongkir Dibayar Pembeli': ongkirDibayar,
        'Buyer Shipping': ongkirDibayar,
        Ongkir: ongkirDibayar,

        // Estimasi Ongkir Jasa Kirim / Shipping Fee (Ongkir Kurir)
        'Estimasi Ongkir Jasa Kirim': estOngkir,
        'Shipping Fee': estOngkir,

        // Pengembalian Dana / Pengembalian / Refund
        'Pengembalian Dana': refund,
        Pengembalian: refund,
        Refund: refund,

        // Total Penghasilan / Settlement Amount / Total Income
        'Total Penghasilan': totalSettlement,
        'Settlement Amount': totalSettlement,
        'Total Income': totalSettlement,

        // Resi / No Resi / Tracking Number
        Resi: `RESI${orderId}`,
        'No Resi': `RESI${orderId}`,
        'Tracking Number': `RESI${orderId}`,
      }

      data.push(item)
    }
  }

  return data
}

function downloadExampleFile(marketplace = 'shopee') {
  const data = generateExampleData(marketplace)
  const columns = MARKETPLACE_COLUMNS[marketplace] || MARKETPLACE_COLUMNS.shopee
  // Convert each data object to array matching column order for aoa_to_sheet
  const wsData = [columns, ...data.map(row => columns.map(col => row[col] ?? ''))]

  const ws = XLSX.utils.aoa_to_sheet(wsData)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, `Example Data - ${marketplace}`)
  const excelBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
  const blob = new Blob([excelBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `contoh-data-${marketplace}-${new Date().getDate()}.xlsx`
  a.click()
  URL.revokeObjectURL(url)
}

/* ============================================================================
   HELPER FUNCTIONS
   ============================================================================ */

function getMarketplaceColumnNames(marketplace = 'shopee') {
  return MARKETPLACE_COLUMNS[marketplace] || MARKETPLACE_COLUMNS.shopee
}

function getMarketplaceNames() {
  return ['Shopee', 'TikTok Shop', 'Tokopedia', 'Lazada', 'Bukalapak', 'Blibli', 'Zalora']
}

/* ============================================================================
   DETECT MARKETPLACE - Deteksi otomatis marketplace dari header file
   ============================================================================ */

/**
 * Deteksi marketplace berdasarkan header file yang diunggah.
 * Mengembalikan kode marketplace: 'shopee', 'tiktok', 'tokopedia', 'lazada',
 * 'bukalapak', 'blibli', 'zalora', atau 'generic' (fallback).
 *
 * Deteksi dilakukan dengan mencocokkan nama kolom khas masing-masing marketplace
 * terhadap header yang ditemukan, tanpa memerlukan langkah manual dari pengguna.
 */
function detectMarketplace(headers) {
  if (!headers || !Array.isArray(headers) || headers.length === 0) return 'generic'

  const normHeaders = headers.map(h => normalizeHeader(String(h)))

  const scores = {
    shopee: 0,
    tiktok: 0,
    tokopedia: 0,
    lazada: 0,
    bukalapak: 0,
    blibli: 0,
    zalora: 0,
  }

  const shopeeKeys = ['biaya gratis ongkir xtra', 'free shipping xtra', 'biaya layanan gratis ongkir xtra', 'ongkir dibayar pembeli', 'total penghasilan', 'no. pesanan', 'harga asli produk']
  const tiktokKeys = ['order status', 'type', 'total revenue', 'total settlement amount', 'logistics adjustment', 'order adjustment id', 'seller discounts', 'platform shipping fee discount']
  const tokopediaKeys = ['biaya layanan', 'bebas ongkir', 'pendapatan bersih', 'harga jual', 'no invoice', 'total dana diterima']
  const lazadaKeys = ['item price credit', 'payment fee', 'shipping fee', 'order number', 'payout amount', 'seller sku lazada', 'fee name', 'orderitemid', 'lazadasku', 'lazadaid', 'transaction type']
  const bukalapakKeys = ['nilai transaksi', 'potongan komisi', 'dana diteruskan', 'kode transaksi', 'dana remit', 'id tagihan']
  const blibliKeys = ['dana diterima', 'net settlement', 'potongan komisi', 'merchant sku', 'blibli sku', 'harga jual', 'subsidi ongkir', 'blibli', 'merchant code', 'blibli sku', 'no. paket', 'biaya komisi kategori']
  const zaloraKeys = ['payout amount', 'net payout', 'commission', 'seller sku', 'zalora sku', 'unit price', 'paid price', 'item price']

  const allKeyGroups = [
    { marketplace: 'shopee', keys: shopeeKeys },
    { marketplace: 'tiktok', keys: tiktokKeys },
    { marketplace: 'tokopedia', keys: tokopediaKeys },
    { marketplace: 'lazada', keys: lazadaKeys },
    { marketplace: 'bukalapak', keys: bukalapakKeys },
    { marketplace: 'blibli', keys: blibliKeys },
    { marketplace: 'zalora', keys: zaloraKeys },
  ]

  for (const { marketplace, keys } of allKeyGroups) {
    for (const key of keys) {
      for (const nh of normHeaders) {
        if (nh.includes(key) || key.includes(nh)) {
          scores[marketplace]++
        }
      }
    }
  }

  let bestMarketplace = 'generic'
  let bestScore = 0
  for (const [mp, score] of Object.entries(scores)) {
    if (score > bestScore) {
      bestScore = score
      bestMarketplace = mp
    }
  }

  return bestScore >= 2 ? bestMarketplace : 'generic'
}

/* ============================================================================
   PARSE FUNCTIONS PER MARKETPLACE (7 jalur terisolasi + 1 fallback)
   ============================================================================ */

/**
 * Jalur Shopee Seller Center - Pertahankan 100% logika Shopee yang sudah akurat
 * termasuk Harga Produk, Total Penghasilan, Status Pesanan, pemisahan retur
 * Ongkos Kirim Pengembalian Barang, dan blacklist kolom tanggal/waktu/ID.
 */
function parseShopeeReport(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, orderProductMap = {}) {
  return nativeParseShopee(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, orderProductMap)
}

/**
 * Jalur TikTok Shop Settlement Report dengan aturan terisolasi:
 * ï¿½ Prioritaskan kolom Order status (Completed, Returned/Refunded, Cancelled)
 *   secara mutlak di atas Type, dan buang 100% baris Cancelled.
 * ï¿½ Alihkan baris Type === 'Logistics adjustment' atau Quantity <= 0 ke komponen
 *   penyesuaian/selisih ongkir (bukan tabel produk).
 * ï¿½ Gunakan Total revenue pesanan Completed sebagai Total Omzet Kotor dan keluarkan
 *   'seller discounts' serta 'platform shipping fee discount' dari deductionBreakdown.
 * ï¿½ Gunakan Total settlement amount pesanan Completed (dikurangi Logistics adjustment)
 *   sebagai Total Dana Bersih Cair dan dasar pembagian potongan per produk agar
 *   Quantity > 1 terhitung presisi.
 * ï¿½ Cegah perhitungan ganda pada baris retur: hitung beban retur hanya dari satu
 *   kolom pasti (Return shipping fee jika ada, atau nilai minus Total settlement
 *   amount jika kolom ongkir retur kosong).
 */
function parseTikTokReport(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost) {
  return nativeParseTikTok(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
}

function nativeParseTikTok(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, adjustmentRows = [], orderProductMap = {}) {
  if (!rows || rows.length === 0) {
    return { headers: [], records: [], mapping: {} }
  }
  console.log(`[TIKTOK DEBUG] nativeParseTikTok: rows=${rows.length}, adjustmentRows=${adjustmentRows.length}, mapping.orderId=${mapping.orderId}, mapping.productName=${mapping.productName}, mapping.settlementAmount=${mapping.settlementAmount}, mapping.transactionType=${mapping.transactionType}, mapping.status=${mapping.status}`)
  const products = {}, claims = [], shippingDifferenceItems = [], returnedOrders = []
  let deductionBreakdownMap = {}
  let totalGross = 0, totalSettlement = 0, totalRefundCosts = new Decimal(0), totalUnitsSuccess = 0, totalUnitsReturned = 0, totalOrders = 0, totalLogisticsAdjustment = new Decimal(0), totalShippingDifference = new Decimal(0), totalReturnedSettlement = new Decimal(0)
  // === Gunakan Decimal.js untuk seluruh kalkulasi (wajib) ===
  const D = (v) => (v === null || v === undefined || v === '') ? new Decimal(0) : new Decimal(v)
  const D_ADD = (a, b) => a.plus(b)
  const D_SUB = (a, b) => a.minus(b)
  const D_MUL = (a, b) => a.times(b)
  const D_DIV = (a, b) => b.equals(0) ? new Decimal(0) : a.dividedBy(b)
  const D_ABS = (a) => a.abs()
  const D_TO_NUM = (a) => a.toNumber()
  const orderProductMapInst = (orderProductMap && typeof orderProductMap === 'object' && !Array.isArray(orderProductMap) && !(orderProductMap instanceof Map)) ? orderProductMap : null
  const getOrderItems = (oid) => {
    if (!oid || !orderProductMapInst) return []
    const norm = normalizeOrderId(oid)
    if (orderProductMapInst[norm]) return orderProductMapInst[norm]
    if (orderProductMapInst[oid]) return orderProductMapInst[oid]
    return []
  }
  const getOrderItemPrice = (oid, sku) => {
    const items = getOrderItems(oid)
    if (!items || items.length === 0) return new Decimal(0)
    if (sku && sku !== '-') {
      const match = items.find(oi => oi.sku && oi.sku === sku && oi.orderAmount > 0)
      if (match) return D(match.orderAmount).dividedBy(match.qty || 1)
    }
    if (items.length === 1 && items[0].orderAmount > 0) {
      return D(items[0].orderAmount).dividedBy(items[0].qty || 1)
    }
    return new Decimal(0)
  }
  if (typeof deductionBreakdownMap === 'undefined') {
    deductionBreakdownMap = {}
  }
  // Inisialisasi deductionBreakdownMap dengan label yang ramah untuk semua kolom biaya TikTok Shop
  const tikTokDeductionCols = {
    commission: 'Komisi Platform',
    paymentFee: 'Biaya Pembayaran',
    logisticsAdjustment: 'Penyesuaian Logistik',
    shippingDifference: 'Selisih Ongkir',
    affiliateCommission: 'Komisi Afiliasi',
    sellerDiscount: 'Diskon Penjual / Seller Discounts',
    platformFee: 'Biaya Platform',
    transactionFee: 'Biaya Transaksi',
    tax: 'Pajak',
    biayaRetur: 'Biaya Retur',
    returnShippingFee: 'Biaya Pengiriman Retur',
    tiktokCommissionFee: 'Komisi Platform TikTok',
    tiktokPaymentFee: 'Biaya Pembayaran TikTok',
    tiktokAffiliateCommission: 'Komisi Afiliasi TikTok',
    tiktokSFPServiceFee: 'Biaya Layanan SFP',
    tiktokCashbackServiceFee: 'Biaya Cashback',
    tiktokVoucherXtraServiceFee: 'Biaya Voucher Xtra',
    tiktokDynamicCommission: 'Komisi Dinamis',
    tiktokLiveSpecialsServiceFee: 'Biaya Live Specials',
    tiktokEAMSProgramServiceFee: 'Biaya Program EAMS',
  }
  Object.entries(tikTokDeductionCols).forEach(([k, label]) => {
    if (!deductionBreakdownMap[k]) deductionBreakdownMap[k] = { label, amount: 0 }
  })
  // ============================================================================
  // FALLBACK deteksi kolom utama untuk TikTok Shop (tanpa mapping dari
  // smartMapHeaders). Jika pemetaan otomatis melewatkan kolom wajib,
  // gunakan deteksi berbasis kata kunci agar hasil tidak Rp 0.
  // ============================================================================
  let fbOrderIdCol, fbProductPriceCol, fbSettlementCol, fbProductNameCol, fbQuantityCol, fbStatusCol, fbTypeCol, fbRefundCol, fbReturnShippingFeeCol, fbSellerDiscountCol
  if (rows.length > 0) {
    for (const h of Object.keys(rows[0])) {
      const hl = String(h).toLowerCase()
      if (!fbOrderIdCol && (hl.includes('order id') || hl.includes('order details id') || hl.includes('no order') || hl.includes('nomor pesanan') || hl.includes('adjustment id'))) fbOrderIdCol = h
      if (!fbProductNameCol && (hl.includes('product name') || hl.includes('nama produk') || hl.includes('item name') || hl.includes('nama barang') || hl.includes('sku name') || hl.includes('variation') || hl.includes('seller sku') || hl.includes('goods name'))) fbProductNameCol = h
      if (!fbSettlementCol && (hl.includes('settlement amount') || hl.includes('total settlement') || hl.includes('total pendapatan') || hl.includes('dana cair') || hl.includes('dana diterima'))) fbSettlementCol = h
      if (!fbProductPriceCol && (hl.includes('total revenue') || hl.includes('product price') || hl.includes('harga jual') || hl.includes('subtotal before discounts') || hl.includes('subtotal before seller discounts') || hl.includes('subtotal after seller discounts') || hl.includes('gross product sales') || hl.includes('total product sales') || hl.includes('sku subtotal before discount'))) fbProductPriceCol = h
      if (!fbQuantityCol && (hl.includes('quantity') || hl.includes('qty') || hl.includes('jumlah') || hl.includes('terjual'))) fbQuantityCol = h
      if (!fbStatusCol && (hl.includes('order status') || hl.includes('status pesanan') || hl.includes('status order') || hl.includes('transaction type')) && !hl.includes('time') && !hl.includes('waktu') && !hl.includes('tanggal') && !hl.includes('date')) fbStatusCol = h
      if (!fbTypeCol && (hl.includes('type') || hl.includes('transaction type') || hl.includes('jenis transaksi'))) fbTypeCol = h
      if (!fbRefundCol && (hl.includes('refund') || hl.includes('pengembalian dana') || hl.includes('return') || hl.includes('retur'))) fbRefundCol = h
      if (!fbReturnShippingFeeCol && (hl.includes('return shipping fee') || hl.includes('biaya pengiriman retur') || hl.includes('ongkir retur'))) fbReturnShippingFeeCol = h
      if (!fbSellerDiscountCol && hl === 'seller discounts' && !hl.includes('subtotal') && !hl.includes('refund')) fbSellerDiscountCol = h
    }
  }
  // Terapkan fallback mapping jika mapping utama tidak tersedia
  if (!mapping.orderId && fbOrderIdCol) mapping.orderId = fbOrderIdCol
  if (!mapping.productName && fbProductNameCol) mapping.productName = fbProductNameCol
  if (!mapping.settlementAmount && fbSettlementCol) mapping.settlementAmount = fbSettlementCol
  if (!mapping.productPrice && fbProductPriceCol) mapping.productPrice = fbProductPriceCol
  if (!mapping.quantity && fbQuantityCol) mapping.quantity = fbQuantityCol
  if (!mapping.status && fbStatusCol) mapping.status = fbStatusCol
  if (!mapping.transactionType && fbTypeCol) mapping.transactionType = fbTypeCol
  if (!mapping.refund && fbRefundCol) mapping.refund = fbRefundCol
  if (!mapping.returnShippingFee && fbReturnShippingFeeCol) mapping.returnShippingFee = fbReturnShippingFeeCol
  if (!mapping.sellerDiscount && fbSellerDiscountCol) mapping.sellerDiscount = fbSellerDiscountCol
  const detectedColumns = [], hasOrderIdColumn = !!mapping.orderId
  const orderProductCounts = {}
  let originalIndexCounter = 0
  const usedColsSet = new Set()
  // Variabel untuk pelacakan sub-tabel Adjustment / Withdrawal dalam sheet Settlement
  let adjSubTableCols = { adjId: null, relatedOrderId: null, adjType: null, adjAmount: null }
  let inAdjustmentSubTable = false
  for (const row of rows) {
    const oid = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    if (oid && hasOrderIdColumn) { if (!orderProductCounts[oid]) orderProductCounts[oid] = new Set(); const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''; if (pn) orderProductCounts[oid].add(pn.toLowerCase()) }
  }
  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri]
    const fc = String(Object.values(row).find(v => String(v || '').trim() !== '') || '').trim().toUpperCase()
    // Jangan berhenti pada baris TOTAL/Grand Total saat masih dalam mode
    // sub-tabel Adjustment, agar baris adjustment di bawahnya tetap terbaca.
    if (!inAdjustmentSubTable && /^TOTAL|^GRAND TOTAL|^SETTLEMENT REPORT SUMMARY|^RINGKASAN/i.test(fc)) break
    let os = 'valid'
    if (mapping.status && row[mapping.status] !== undefined) os = classifyOrderStatusNative(String(row[mapping.status]))
    let typeValue = ''
    if (mapping.transactionType && row[mapping.transactionType] !== undefined) typeValue = String(row[mapping.transactionType]).trim()
    const isLogisticsAdjustment = /adjustment|logistics|penyesuaian/i.test(typeValue)
    const isOrderType = typeValue === '' || /order/i.test(typeValue)
    const qty = parseNumberUniversal(mapping.quantity && row[mapping.quantity] !== undefined ? row[mapping.quantity] : 0)
    let ss = 0
    if (mapping.settlementAmount && row[mapping.settlementAmount] !== undefined) ss = parseNumberUniversal(row[mapping.settlementAmount])
    let refund = 0
    if (mapping.refund && row[mapping.refund] !== undefined) refund = parseNumberUniversal(row[mapping.refund])
    const statusText = String(row[mapping.status] || '').toLowerCase()
    const isReturnStatus = /return|refund|retur|pengembalian/.test(statusText)

    // === Identifier baris & harga satuan (per pcs) dibaca di sini (SEBELUM blok
    //    adjustment di bawah) agar tidak terjadi TDZ (Referensi-belum-diinisialisasi)
    //    pada variabel const orderId/pn/sku saat fallback Quantity=0 dieksekusi. ===
    const orderId = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''
    const sku = mapping.sku && row[mapping.sku] !== undefined ? String(row[mapping.sku]).trim() : ''
    // Fallback ke kolom variasi/variasi jika SKU kosong (TikTok Shop sering menggunakan 'Variation' / 'Variasi')
    let skuFinal = sku
    if (!skuFinal) {
      for (const h of Object.keys(row)) {
        const nh = normalizeHeader(h)
        if (nh === 'variation' || nh === 'variasi' || nh === 'nama variasi' || nh === 'variant name' || nh === 'varian' || nh === 'variasinya') {
          const v = String(row[h] || '').trim()
          if (v && v !== '-') { skuFinal = v; break }
        }
      }
    }

    // Harga satuan produk per pcs dari kolom productPrice (TikTok: 'product price' / 'price' /
    // 'unit retail price' / 'retail price' / dst). Jika kolom ini adalah total baris,
    // nilai akan dipakai langsung; jika harga satuan, dikalikan qty di baris rowRevenue.
    let gr = 0
    if (mapping.productPrice && row[mapping.productPrice] !== undefined && String(row[mapping.productPrice]).trim() !== '') {
      gr = parseNumberUniversal(row[mapping.productPrice])
      if (gr <= 0) gr = 0
    }
    const isProductPriceTotalCol = /total|revenue|gross|subtotal|order amount|subtotal before|subtotal after/i.test(String(mapping.productPrice || ''))

    // === Deteksi sub-tabel Adjustment / Withdrawal dalam sheet Settlement ====
    // (Dipindahkan sebelum isLogisticsAdjustment agar baris ADJ- di sub-tabel
    //  tidak tertangkap oleh isLogisticsAdjustment dengan ss = 0)
    const normOrderId = normalizeOrderId(orderId)
    // Scan semua nilai baris (bukan hanya orderId/pn) untuk mendeteksi header
    // sub-tabel "Adjustment ID" / "Withdrawal ID" yang kolomnya berbeda dari
    // kolom order utama. Header sub-tabel Adjustment harus memiliki BOTH
    // "Adjustment ID" dan "Related Order ID" dalam baris yang sama agar tidak
    // terpicu oleh data cell yang hanya sekadar mengandung teks "Adjustment ID".
    const rowValuesScan = Object.values(row).map(v => String(v || '').trim())
    const hasAdjustmentId = rowValuesScan.includes('Adjustment ID') || rowValuesScan.includes('ID Penyesuaian')
    const hasRelatedOrderId = rowValuesScan.includes('Related Order ID') || rowValuesScan.includes('ID Pesanan Terkait')
    const isAdjustmentSubHeader = hasAdjustmentId && hasRelatedOrderId
    const isWithdrawalSubHeader = rowValuesScan.includes('Withdrawal ID') || rowValuesScan.includes('ID Penarikan')

    if (isAdjustmentSubHeader) {
      // Map kolom sub-tabel berdasarkan NILAI sel (bukan nama kunci), karena
      // kunci record adalah nama kolom header UTAMA (Order ID, Product Name, dst.),
      // sedangkan sub-tabel memiliki header yang berbeda (Adjustment ID, Related Order ID, dst.).
      // Cari kunci mana yang berisi nilai header sub-tabel tersebut.
      for (const h of Object.keys(row)) {
        const cellVal = String(row[h] || '').trim()
        const nh = normalizeHeader(cellVal)
        if (!adjSubTableCols.adjId && (cellVal === 'Adjustment ID' || cellVal === 'ID Penyesuaian' || nh.includes('adjustment id') || nh.includes('id penyesuaian'))) adjSubTableCols.adjId = h
        if (!adjSubTableCols.relatedOrderId && (cellVal === 'Related Order ID' || cellVal === 'ID Pesanan Terkait' || nh.includes('related order id') || nh.includes('id pesanan terkait'))) adjSubTableCols.relatedOrderId = h
        if (!adjSubTableCols.adjType && (cellVal === 'Adjustment Type' || cellVal === 'Tipe Penyesuaian' || nh.includes('adjustment type') || nh.includes('tipe penyesuaian') || nh === 'type' || nh === 'transaction type')) adjSubTableCols.adjType = h
        if (!adjSubTableCols.adjAmount && (cellVal === 'Adjustment Amount' || cellVal === 'Jumlah Penyesuaian' || nh.includes('adjustment amount') || nh.includes('jumlah penyesuaian') || nh.includes('logistics adjustment') || nh.includes('penyesuaian logistik') || nh === 'adjustment' || nh === 'penyesuaian')) adjSubTableCols.adjAmount = h
      }
      inAdjustmentSubTable = true
      continue
    }
    if (isWithdrawalSubHeader) {
      inAdjustmentSubTable = false
      continue
    }

    // Baris dalam sub-tabel Adjustment — proses menggunakan kolom yang sudah disimpan
    if (inAdjustmentSubTable) {
      const adjAmountVal = adjSubTableCols.adjAmount ? parseNumberUniversal(row[adjSubTableCols.adjAmount]) : 0
      if (adjAmountVal !== 0) {
        totalLogisticsAdjustment = D_ADD(totalLogisticsAdjustment, D(adjAmountVal))
        deductionBreakdownMap['shippingDifference'].amount += Math.abs(adjAmountVal)
        totalShippingDifference = D_ADD(totalShippingDifference, D(Math.abs(adjAmountVal)))
        const relatedOrderId = adjSubTableCols.relatedOrderId ? String(row[adjSubTableCols.relatedOrderId] || '').trim() : ''
        const adjId = adjSubTableCols.adjId ? String(row[adjSubTableCols.adjId] || '').trim() : ''
        const orderItems = getOrderItems(relatedOrderId || adjId || orderId)
        let adjProductName = 'Penyesuaian Logistik'
        let adjSku = '-'
        if (orderItems && orderItems.length > 0) {
          adjProductName = orderItems[0].name || 'Penyesuaian Logistik'
          adjSku = orderItems[0].sku || '-'
        }
        const diffItem = {
          orderId: adjId,
          relatedOrderId: relatedOrderId,
          product: adjProductName,
          sku: adjSku,
          difference: Math.abs(adjAmountVal),
          shippingDiffSource: 'Adjustment Sub-Tabel Settlement',
          type: 'logistics_adjustment_subtable'
        }
        claims.push(diffItem)
        shippingDifferenceItems.push(diffItem)
      }
      continue
    }

    // Deteksi baris data Withdrawal - abaikan sepenuhnya
    const isWithdrawalDataRow = /^(WD|WDL|WITHDRAWAL)/i.test(normOrderId) && orderId !== ''
    if (isWithdrawalDataRow) {
      continue
    }

    if (isLogisticsAdjustment) {
      const adjSettlement = ss
      if (adjSettlement !== 0) {
        totalLogisticsAdjustment = D_ADD(totalLogisticsAdjustment, D(adjSettlement))
        deductionBreakdownMap['logisticsAdjustment'].amount += Math.abs(adjSettlement)
        totalShippingDifference = D_ADD(totalShippingDifference, D(Math.abs(adjSettlement)))
        // JANGAN tambahkan adjustment ke claims/shippingDifferenceItems sebagai
        // product-like object. Adjustment hanya mempengaruhi deductionBreakdown
        // dan totalLogisticsAdjustment, tidak menjadi entri produk di tabel utama.
      }
      continue
    }

    // === Deteksi baris retur (Return/Refund) ===
    // Baris dengan settlement amount negatif (misal -Rp 11.500) adalah retur,
    // bukan logistik adjustment. Masukkan ke returnedOrders agar muncul di
    // blok merah "Rincian Barang Retur & Pengembalian Dana" dan JANGAN di
    // blok biru "Rincian Selisih Ongkir (Beban Penjual)".
    if (ss < 0 && !isLogisticsAdjustment) {
      const returDecimal = D(Math.abs(ss))
      totalRefundCosts = D_ADD(totalRefundCosts, returDecimal)
      totalReturnedSettlement = D_SUB(totalReturnedSettlement, returDecimal)

      // Jangan masukkan refund harga produk / customer refund ke deductionBreakdownMap.
      // Hanya catat Return shipping fee (Biaya Hangus Retur) sebagai potongan.
      const retShippingFee = Math.abs(parseNumberUniversal(row[mapping.returnShippingFee] || 0))
      if (retShippingFee > 0 && deductionBreakdownMap['returnShippingFee']) {
        deductionBreakdownMap['returnShippingFee'].amount += retShippingFee
      }

      let refundNominal = 0
      if (mapping.refund && row[mapping.refund] !== undefined && parseNumberUniversal(row[mapping.refund]) !== 0) {
        refundNominal = Math.abs(parseNumberUniversal(row[mapping.refund]))
      }

      // Ambil harga asli produk dari orderProductMap (file Order) untuk ditampilkan
      // di tabel Rincian Barang Retur. Fallback ke grossRevenue jika tidak ada di map.
      let returnProductPrice = D_TO_NUM(getOrderItemPrice(orderId, skuFinal || sku || '-'))
      if (returnProductPrice === 0) returnProductPrice = Math.abs(gr || 0)
      // Ambil shipping fee after discount dari orderProductMap untuk rincian retur
      let returnShippingFeeMap = 0
      if (orderProductMapInst && orderId) {
        const items = orderProductMapInst[normalizeOrderId(orderId)] || orderProductMapInst[orderId] || []
        const shipItem = items.find(oi => oi.shippingFeeAfterDiscount > 0)
        if (shipItem) returnShippingFeeMap = shipItem.shippingFeeAfterDiscount || 0
      }

      const returnSq = qty > 0 ? qty : 1
      totalUnitsReturned += returnSq

      if (orderId) returnedOrders.push({
        orderId,
        productName: pn,
        sku: skuFinal || sku || '-',
        quantity: returnSq,
        refundAmount: refundNominal,
        returnCost: retShippingFee,
        returnShippingFee: returnShippingFeeMap,
        status: 'returned',
        productPrice: returnProductPrice
      })
      continue
    }

    // Fallback deteksi baris penyesuaian (qty <= 0 dan settlement negatif, bukan retur)
    if (!isLogisticsAdjustment && qty <= 0 && ss < 0) {
      totalLogisticsAdjustment = D_ADD(totalLogisticsAdjustment, D(ss))
      deductionBreakdownMap['logisticsAdjustment'].amount += Math.abs(ss)
      totalShippingDifference = D_ADD(totalShippingDifference, D(Math.abs(ss)))
      const diffItem = {
        orderId: orderId || 'Logistics adjustment',
        product: pn || 'Penyesuaian Ongkir',
        sku: skuFinal || '-',
        difference: Math.abs(ss),
        shippingDiffSource: 'Logistics Adjustment (fallback)',
        type: 'logistics_adjustment_fallback'
      }
      claims.push(diffItem)
      shippingDifferenceItems.push(diffItem)
      continue
    }

    const sq = qty > 0 ? qty : 1

    // Nilai total baris (omzet kotor) untuk baris ini: prioritas kolom 'Total Revenue' /
    // 'Subtotal before discounts' (sudah total untuk seluruh qty). Jika tidak ada, gunakan
    // harga satuan (gr) ï¿½ qty. Jika productPrice adalah kolom total, gunakan gr langsung,
    // agar p.grossRevenue selalu berupa TOTAL baris dan UI bisa tampilkan per-pcs lewat
    // totalRevenue / units (Harga Jual Lama) dan (totalRevenue - totalSettlement) / units (Potongan).
    // Prioritaskan 'subtotal before seller discounts' (omzet kotor sebelum diskon penjual)
    // agar Total Omzet Kotor selaras dengan kolom potongan 'Seller discounts'.
    let totalRevenueCol = ''
    for (const h of Object.keys(row)) {
      const nh = normalizeHeader(h)
      if (nh === 'subtotal before seller discounts' || nh === 'subtotal before discounts') { totalRevenueCol = h; break }
    }
    if (!totalRevenueCol) {
      for (const h of Object.keys(row)) {
        const nh = normalizeHeader(h)
        if (nh === 'total revenue' || nh === 'subtotal after seller discounts') { totalRevenueCol = h; break }
      }
    }
    let rowTotalRevenue = 0
    if (totalRevenueCol && row[totalRevenueCol] !== undefined) rowTotalRevenue = parseNumberUniversal(row[totalRevenueCol])

    // Pastikan rowRevenue selalu TOTAL baris (omzet kotor untuk seluruh qty),
    // JANGAN dikalikan qty dua kali jika kolom sumbernya sudah merupakan total baris.
    // 1. Jika ada kolom 'Total Revenue' / 'Subtotal before discounts' (sudah total baris): gunakan langsung
    // 2. Jika productPrice adalah kolom total (nama mengandung total/revenue/gross/subtotal): gunakan gr langsung
    // 3. Jika productPrice adalah harga satuan: kalikan dengan qty untuk mendapatkan total baris
    let rowRevenue
    if (rowTotalRevenue > 0) {
      rowRevenue = rowTotalRevenue // Sudah total baris, tidak dikalikan qty
    } else if (isProductPriceTotalCol) {
      rowRevenue = gr // Sudah total baris (kolom subtotal/total), tidak dikalikan qty
    } else {
      rowRevenue = gr * sq // Harga satuan ï¿½ qty = total baris
    }

    if (mapping.status && os !== 'completed' && ss < 0 && !isLogisticsAdjustment) {
      totalUnitsReturned += sq
      const returBeban = Math.abs(ss)
      totalRefundCosts += returBeban
      totalReturnedSettlement += ss
      deductionBreakdownMap['biayaRetur'].amount += returBeban
      // Ambil Return Shipping Fee dari orderProductMap untuk kolom Potongan Saldo / Ongkir Hangus
      let returnShippingFee = 0
      if (orderProductMapInst && orderId) {
        const orderItems = orderProductMapInst[normalizeOrderId(orderId)] || orderProductMapInst[orderId] || []
        const shipItem = orderItems.find(oi => oi.shippingFeeAfterDiscount > 0)
        if (shipItem) returnShippingFee = shipItem.shippingFeeAfterDiscount || 0
      }
      if (orderId) returnedOrders.push({
        orderId,
        productName: pn,
        sku,
        quantity: sq,
        refundAmount: Math.abs(ss),
        returnCost: Math.abs(parseNumberUniversal(row[mapping.returnShippingFee] || 0)),
        status: 'returned',
        productPrice: Math.abs(gr || 0)
      })
      continue
    }

    // Hapus filter isOrderType yang terlalu ketat: adjustment rows sudah dipisahkan
    // oleh scanAllSheets ke adjustmentRows. Baris Order Details valid harus tetap
    // diproses meski kolom Type tidak ada atau bernilai non-Order.
    // if (!isOrderType) continue

    let customerShippingFee = 0
    let platformShippingFeeDiscount = 0
    let sellerShippingFeeDiscount = 0
    let actualShippingFee = 0
    let orderCreatedTime = ''
    for (const h of Object.keys(row)) {
      const nh = normalizeHeader(h)
      const val = parseNumberUniversal(row[h])
      if (nh === 'order created time' || nh === 'waktu pesanan dibuat' || nh === 'order creation date' || nh === 'tanggal pesanan dibuat') orderCreatedTime = row[h]
      else if (nh === 'customer shipping fee' || nh === 'shipping fee paid by customer' || nh === 'ongkir dibayar pembeli' || nh === 'ongkir pembeli' || nh === 'biaya kirim dibayar pembeli' || nh === 'ongkos kirim pembeli' || nh === 'shipping paid by customer' || nh === 'pendapatan ongkir') customerShippingFee = val
      else if (nh === 'platform shipping fee discount' || nh === 'diskon ongkir platform' || nh === 'potongan ongkir platform' || nh === 'platform shipping discount' || nh === 'ongkir platform diskon' || nh === 'platform fee shipping discount' || nh === 'shipping fee discount platform') platformShippingFeeDiscount = val
      else if (nh === 'seller shipping fee discount' || nh === 'diskon ongkir penjual' || nh === 'potongan ongkir penjual' || nh === 'seller shipping discount' || nh === 'ongkir penjual diskon' || nh === 'seller fee shipping discount' || nh === 'shipping fee discount seller') sellerShippingFeeDiscount = val
      else if (nh === 'actual shipping fee' || nh === 'actual shipping cost' || nh === 'ongkir aktual' || nh === 'ongkir aktual ekspedisi' || nh === 'ongkir ekspedisi' || nh === 'ongkir kurir' || nh === 'ongkir sesungguhnya' || nh === 'biaya kirim aktual' || nh === 'ongkos kirim dibebankan ke penjual' || nh === 'ongkir ditanggung penjual' || nh === 'seller shipping fee' || nh === 'shipping fee paid by seller' || nh === 'courier shipping fee' || nh === 'est shipping fee') actualShippingFee = val
    }

    // Ambil Shipping Fee After Discount dari orderProductMap (file Order) untuk
    // perhitungan selisih ongkir bersih per pesanan.
    let shippingFeeAfterDiscountFromOrder = 0
    if (orderProductMapInst && orderId) {
      const orderItems = orderProductMapInst[normalizeOrderId(orderId)] || orderProductMapInst[orderId] || []
      const shipItem = orderItems.find(oi => oi.shippingFeeAfterDiscount > 0)
      if (shipItem) shippingFeeAfterDiscountFromOrder = shipItem.shippingFeeAfterDiscount || 0
    }

    // Universal rule: net shipping burden per order line.
    // Rumus: Shipping Fee + Platform Shipping Fee Discount + Shipping Fee After Discount (dari file Order).
    // Platform Shipping Fee Discount bernilai positif (subsidi platform), jangan dibalik menjadi negatif.
    // Hanya jika hasilnya negatif (beban penjual), masukkan ke Selisih Ongkir / Total Potongan.
    const netShipping = customerShippingFee + platformShippingFeeDiscount + shippingFeeAfterDiscountFromOrder
    const shippingBurden = netShipping < 0 ? Math.abs(netShipping) : 0
    if (shippingBurden > 0) {
      totalShippingDifference += shippingBurden
      deductionBreakdownMap['shippingDifference'].amount += shippingBurden
      const diffItem = {
        orderId: orderId || '-',
        product: pn || '-',
        sku: skuFinal || '-',
        difference: shippingBurden,
        shippingDiffSource: 'Shipping Burden',
        type: 'shipping_burden'
      }
      claims.push(diffItem)
      shippingDifferenceItems.push(diffItem)
    }

    // totalRevenueCol & rowTotalRevenue sudah dibaca di atas; rowRevenue juga sudah dihitung.
    let commission = 0
    if (mapping.platformCommission && row[mapping.platformCommission] !== undefined) commission = parseNumberUniversal(row[mapping.platformCommission])

    if (os === 'returned' || refund > 0 || isReturnStatus) {
      let returnProductPrice = 0
      if (rowTotalRevenue > 0) returnProductPrice = rowTotalRevenue
      else if (row['Subtotal after seller discounts'] !== undefined) returnProductPrice = Math.abs(parseNumberUniversal(row['Subtotal after seller discounts']))
      else if (row['subtotal after seller discounts'] !== undefined) returnProductPrice = Math.abs(parseNumberUniversal(row['subtotal after seller discounts']))
      else if (row['Refund subtotal after seller discounts'] !== undefined) returnProductPrice = Math.abs(parseNumberUniversal(row['Refund subtotal after seller discounts']))
      else if (row['refund subtotal after seller discounts'] !== undefined) returnProductPrice = Math.abs(parseNumberUniversal(row['refund subtotal after seller discounts']))
      else returnProductPrice = Math.abs(gr || 0)

      let refundNominal = 0
      if (mapping.refund && row[mapping.refund] !== undefined && parseNumberUniversal(row[mapping.refund]) !== 0) {
        refundNominal = Math.abs(parseNumberUniversal(row[mapping.refund]))
      }

      const returBeban = ss < 0 ? Math.abs(ss) : 0
      totalRefundCosts += returBeban
      totalReturnedSettlement += ss
      deductionBreakdownMap['biayaRetur'].amount += returBeban
      // Ambil Return Shipping Fee dari orderProductMap untuk kolom Potongan Saldo / Ongkir Hangus
      let returnShippingFee = 0
      if (orderProductMapInst && orderId) {
        const orderItems = orderProductMapInst[normalizeOrderId(orderId)] || orderProductMapInst[orderId] || []
        const shipItem = orderItems.find(oi => oi.shippingFeeAfterDiscount > 0)
        if (shipItem) returnShippingFee = shipItem.shippingFeeAfterDiscount || 0
      }

      if (orderId) returnedOrders.push({
        orderId,
        productName: pn,
        sku,
        quantity: sq,
        refundAmount: refundNominal,
        returnCost: Math.abs(parseNumberUniversal(row[mapping.returnShippingFee] || 0)),
        status: 'returned',
        productPrice: returnProductPrice
      })
      continue
    }

    if (mapping.status) {
      const os2 = classifyOrderStatusNative(row[mapping.status])
      // Hanya lewati baris yang statusnya eksplisit menunjukkan batal/retur.
      // Jika kolom status salah terdeteksi (misal berisi angka atau teks biaya),
      // classifyOrderStatusNative akan mengembalikan 'valid' dan baris tidak dilewati.
      if (os2 === 'cancelled' || os2 === 'canceled' || os2 === 'returned' || os2 === 'refunded') continue
    }

    // === DETEKSI BARIS RETUR YANG LEWAT FILTER DI ATAS ===
    // Baris pesanan retur dengan Total Settlement Amount negatif (misal -Rp 11.500),
    // Customer Refund > 0, atau status return/refund. Tidak tertangkap oleh filter
    // status di atas karena kolom status mungkin kosong atau tidak terdeteksi
    // sebagai 'returned'. Baris ini JANGAN masuk ke Total Omzet Kotor, hanya ke
    // returnedOrders dan Total Potongan Marketplace (biaya hangus/ongkir retur).
    //
    // CATATAN: Jangan gunakan perbandingan rowTotalRevenue > ss sebagai indikator
    // retur, karena untuk SEMUA order sukses settlement selalu lebih kecil dari
    // revenue (biaya marketplace selalu dipotong), sehingga akan false-positive
    // dan menandai semua produk sebagai retur.
    if ((ss < 0 || refund > 0 || isReturnStatus) && !isLogisticsAdjustment) {
      const returDecimal = D(Math.abs(ss))
      totalUnitsReturned += sq
      totalRefundCosts = D_ADD(totalRefundCosts, returDecimal)
      totalReturnedSettlement = D_SUB(totalReturnedSettlement, returDecimal)
      deductionBreakdownMap['biayaRetur'].amount += D_TO_NUM(returDecimal)

      let refundNominal = 0
      if (mapping.refund && row[mapping.refund] !== undefined && parseNumberUniversal(row[mapping.refund]) !== 0) {
        refundNominal = Math.abs(parseNumberUniversal(row[mapping.refund]))
      }

      // Ambil harga asli produk dari orderProductMap (file Order) untuk ditampilkan
      // di tabel Rincian Barang Retur. Fallback ke grossRevenue jika tidak ada di map.
      let returnProductPrice = D_TO_NUM(getOrderItemPrice(orderId, skuFinal || sku || '-'))
      if (returnProductPrice === 0) {
        if (rowTotalRevenue > 0) returnProductPrice = rowTotalRevenue
        else returnProductPrice = Math.abs(gr || 0)
      }
      // Ambil shipping fee after discount dari orderProductMap untuk rincian retur
      let returnShippingFee = 0
      if (orderProductMapInst && orderId) {
        const items = orderProductMapInst[normalizeOrderId(orderId)] || orderProductMapInst[orderId] || []
        const shipItem = items.find(oi => oi.shippingFeeAfterDiscount > 0)
        if (shipItem) returnShippingFee = shipItem.shippingFeeAfterDiscount || 0
      }

      if (orderId) returnedOrders.push({
        orderId,
        productName: pn,
        sku: skuFinal || sku || '-',
        quantity: sq,
        refundAmount: refundNominal,
        returnCost: Math.abs(parseNumberUniversal(row[mapping.returnShippingFee] || 0)),
        returnShippingFee,
        status: 'returned',
        productPrice: returnProductPrice
      })
      continue
    }




    // Deteksi baris data Adjustment (fallback: ID diawali ADJ- di luar sub-tabel)
    const isAdjustmentDataRow = /^ADJ/i.test(normOrderId) && orderId !== ''
    if (isAdjustmentDataRow) {
      if (ss !== 0 && !isLogisticsAdjustment) {
        totalLogisticsAdjustment = D_ADD(totalLogisticsAdjustment, D(ss))
        deductionBreakdownMap['shippingDifference'].amount += Math.abs(ss)
        totalShippingDifference = D_ADD(totalShippingDifference, D(Math.abs(ss)))
        let relatedOrderId = ''
        for (const h of Object.keys(row)) {
          const nh = normalizeHeader(h)
          if (nh.includes('related order id') || nh.includes('id pesanan terkait')) {
            relatedOrderId = String(row[h] || '').trim()
            break
          }
        }
        const orderItems = getOrderItems(relatedOrderId || orderId)
        let adjProductName = 'Penyesuaian Logistik'
        let adjSku = '-'
        if (orderItems && orderItems.length > 0) {
          adjProductName = orderItems[0].name || 'Penyesuaian Logistik'
          adjSku = orderItems[0].sku || '-'
        }
        const diffItem = {
          orderId: orderId,
          relatedOrderId: relatedOrderId,
          product: adjProductName,
          sku: adjSku,
          difference: Math.abs(ss),
          shippingDiffSource: 'Adjustment Sub-Tabel Settlement',
          type: 'logistics_adjustment_subtable'
        }
        claims.push(diffItem)
        shippingDifferenceItems.push(diffItem)
      }
      continue // Jangan pernah masukkan baris ADJ- ke daftar produk/transaksi utama
    }

    totalUnitsSuccess += sq; totalOrders += 1
    const fallbackPn = pn || (orderId ? `Pesanan #${orderId}` : 'produk-tanpa-nama')
    const pk = (fallbackPn).toLowerCase().replace(/\\s+/g, ' ').trim()
    if (!products[pk]) products[pk] = { id: pk, name: fallbackPn, sku, orders: 0, unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0, grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0, marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0, hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal', recommendedPrice: 0, originalColumns: {}, uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: originalIndexCounter++ }
    const p = products[pk]
    p.orderId = orderId; p.orders += 1
    p.orderCreatedTime = orderCreatedTime
    p.quantity = sq; p.sold = sq // Nilai Quantity baris ini (per-1-pcs basis untuk UI)
    if (orderId) p.uniqueOrders.add(orderId)

    // rowRevenue sudah dihitung di atas (total baris 'Total Revenue' / subtotal, atau harga satuan ï¿½ qty),
    // sehingga p.grossRevenue selalu TOTAL baris. UI menampilkan per-pcs via grossRevenue / units
    // (Harga Jual Lama) dan (grossRevenue - settlementAmount) / units (Potongan).
    const deductionPerUnit = sq > 0 ? (rowRevenue - ss) / sq : 0

    p.unitsSold += sq; p.grossRevenue += rowRevenue; p.unitsSoldSuccess += sq
    p.settlementAmountSuccess += ss; p.settlementAmount += ss
    p.marketplaceFees += commission; p.shippingCost += 0; p.refunds += refund
    p.deductionPerUnit = deductionPerUnit
    totalGross += rowRevenue; totalSettlement += ss

    // Akumulasi semua kolom potongan TikTok Shop dari mapping ke deductionBreakdownMap
    // Komisi Platform, Biaya Pembayaran, Komisi Afiliasi pakai kunci utama agar tidak double-count
    // ketika kolum sumber sama (platformCommission / paymentFee / affiliateCommission).
    const tikTokFeeCols = [
      { key: 'commission', mappingKey: 'platformCommission' },
      { key: 'tiktokCommissionFee', mappingKey: 'tiktokCommissionFee' },
      { key: 'paymentFee', mappingKey: 'paymentFee' },
      { key: 'tiktokPaymentFee', mappingKey: 'tiktokPaymentFee' },
      { key: 'affiliateCommission', mappingKey: 'affiliateCommission' },
      { key: 'sellerDiscount', mappingKey: 'sellerDiscount' },
      { key: 'platformFee', mappingKey: 'platformFee' },
      { key: 'transactionFee', mappingKey: 'transactionFee' },
      { key: 'tax', mappingKey: 'tax' },
      { key: 'sellerShippingFeeDiscount', mappingKey: 'sellerShippingFeeDiscount' },
      { key: 'returnShippingFee', mappingKey: 'returnShippingFee' },
      { key: 'logisticsAdjustment', mappingKey: 'logisticsAdjustment' },
      { key: 'tiktokSFPServiceFee', mappingKey: 'tiktokSFPServiceFee' },
      { key: 'tiktokCashbackServiceFee', mappingKey: 'tiktokCashbackServiceFee' },
      { key: 'tiktokVoucherXtraServiceFee', mappingKey: 'tiktokVoucherXtraServiceFee' },
      { key: 'tiktokDynamicCommission', mappingKey: 'tiktokDynamicCommission' },
      { key: 'tiktokLiveSpecialsServiceFee', mappingKey: 'tiktokLiveSpecialsServiceFee' },
      { key: 'tiktokEAMSProgramServiceFee', mappingKey: 'tiktokEAMSProgramServiceFee' },
    ]
    tikTokFeeCols.forEach(({ key, mappingKey }) => {
      if (mapping[mappingKey] && row[mapping[mappingKey]] !== undefined) {
        usedColsSet.add(mapping[mappingKey])
        const val = parseNumberUniversal(row[mapping[mappingKey]])
        if (val !== 0 && deductionBreakdownMap[key]) {
          // Gunakan nilai asli (tanpa Math.abs) agar subsidi (nilai negatif)
          // mengurangi total potongan, bukan menambahkannya.
          deductionBreakdownMap[key].amount += Math.abs(val)
        }
      }
    })
    // Pemindaian dinamis semua kolom biaya di baris ini (universal)
    scanRowForDynamicCosts(row, Object.keys(row), deductionBreakdownMap, usedColsSet)

    // Unifikasi label bahasa Inggris duplikat ke label bahasa Indonesia agar
    // tabel Pecahan Potongan tidak menampilkan label bahasa Inggris yang
    // duplikat dengan entri yang sudah ada dari tikTokFeeCols.
    for (const dk of Object.keys(deductionBreakdownMap)) {
      const de = deductionBreakdownMap[dk]
      if (!de) continue
      const labelLower = String(de.label || '').toLowerCase()
      if (labelLower.includes('tiktok shop commission fee') || labelLower === 'commission fee') {
        if (deductionBreakdownMap['tiktokCommissionFee']) {
          deductionBreakdownMap['tiktokCommissionFee'].amount += de.amount
          delete deductionBreakdownMap[dk]
        } else {
          de.label = 'Komisi Platform TikTok'
        }
      } else if (labelLower === 'transaction fee') {
        if (deductionBreakdownMap['tiktokPaymentFee']) {
          deductionBreakdownMap['tiktokPaymentFee'].amount += de.amount
          delete deductionBreakdownMap[dk]
        } else {
          de.label = 'Biaya Pembayaran TikTok'
        }
      } else if (labelLower === 'dynamic commission') {
        if (deductionBreakdownMap['tiktokDynamicCommission']) {
          deductionBreakdownMap['tiktokDynamicCommission'].amount += de.amount
          delete deductionBreakdownMap[dk]
        } else {
          de.label = 'Komisi Dinamis'
        }
      } else if (labelLower === 'seller discounts' || labelLower === 'seller discount') {
        if (deductionBreakdownMap['sellerDiscount']) {
          deductionBreakdownMap['sellerDiscount'].amount += de.amount
          delete deductionBreakdownMap[dk]
        } else {
          de.label = 'Diskon Penjual / Seller Discounts'
        }
      }
    }
  }

  // ============================================================================
  // Pemrosesan Adjustment Sheet (Order Details + Adjustment multi-sheet)
  // Nilai 'Adjustment Amount' / 'Jumlah Penyesuaian' / 'Logistics Adjustment' /
  // 'Penyesuaian Logistik' dari sheet penyesuaian dijumlahkan sebagai komponen
  // penyesuaian yang mengurangi Total Dana Bersih Cair, tanpa menimpa data
  // transaksi pesanan utama dari sheet Order Details.
  // Deteksi header kolom secara dinamis: 'Adjustment ID' & 'Related Order ID'
  // ============================================================================
  if (adjustmentRows && adjustmentRows.length > 0) {
    // Deteksi kolom secara dinamis di sheet adjustment
    let adjIdCol = null        // Adjustment ID
    let relatedOrderIdCol = null // Related Order ID
    let adjTypeCol = null      // Type (Order / Adjustment / Withdrawal)
    let adjAmountCol = null    // Adjustment Amount
    // Pindai seluruh baris adjustment (bukan hanya baris pertama) untuk menemukan
    // seluruh kolom header di setiap sub-tabel (Adjustment & Withdrawal) hingga akhir sheet.
    const adjAllKeys = new Set()
    for (const r of adjustmentRows) { for (const h of Object.keys(r)) adjAllKeys.add(h) }
    for (const h of adjAllKeys) {
      const nh = normalizeHeader(h)
      if (!adjIdCol && (nh.includes('adjustment id') || nh.includes('id penyesuaian'))) adjIdCol = h
      if (!relatedOrderIdCol && (nh.includes('related order id') || nh.includes('order id') ||
          nh.includes('order details id') || nh.includes('id pesanan terkait') ||
          nh === 'order/adjustment id' || nh === 'no. pesanan' || nh === 'no pesanan')) {
        relatedOrderIdCol = h
      }
      if (!adjTypeCol && (nh.includes('type') || nh.includes('transaction type') ||
          nh.includes('jenis transaksi') || nh.includes('tipe transaksi'))) adjTypeCol = h
      if (!adjAmountCol && (nh.includes('adjustment amount') || nh.includes('jumlah penyesuaian') ||
          nh.includes('logistics adjustment') || nh.includes('penyesuaian logistik') ||
          nh === 'adjustment' || nh === 'penyesuaian')) adjAmountCol = h
    }

    // Deteksi apakah ada header Withdrawal (untuk diabaikan)
    const hasWithdrawalHeader = adjustmentRows.some(r => {
      for (const h of Object.keys(r)) {
        const nh = normalizeHeader(h)
        if (nh.includes('withdrawal id') || nh.includes('id penarikan')) return true
      }
      return false
    })

    for (const adjRow of adjustmentRows) {
      // Skip baris Withdrawal (penarikan dana) - bukan transaksi penjualan
      if (adjTypeCol) {
        const typeVal = String(adjRow[adjTypeCol] || '').toLowerCase()
        if (typeVal.includes('withdrawal') || typeVal.includes('penarikan dana') ||
            typeVal.includes('penarikan saldo')) continue
      }
      // Jika header Withdrawal terdeteksi dan baris ini adalah baris withdrawal, skip
      if (hasWithdrawalHeader) {
        for (const h of Object.keys(adjRow)) {
          const nh = normalizeHeader(h)
          if ((nh.includes('withdrawal id') || nh.includes('id penarikan')) &&
              adjRow[h] !== undefined && String(adjRow[h]).trim() !== '') {
            // Baris ini memiliki Withdrawal ID, abaikan
            continue
          }
        }
      }

      let adjAmount = 0
      if (adjAmountCol) {
        adjAmount = parseNumberUniversal(adjRow[adjAmountCol])
      } else {
        // Fallback: scan semua kolom untuk mencari adjustment amount
        for (const h of Object.keys(adjRow)) {
          const nh = normalizeHeader(h)
          const val = parseNumberUniversal(adjRow[h])
          if (val === 0) continue
          if (nh.includes('adjustment amount') || nh.includes('jumlah penyesuaian') ||
              nh.includes('logistics adjustment') || nh.includes('penyesuaian logistik') ||
              nh === 'adjustment' || nh === 'penyesuaian') {
            adjAmount += val
            usedColsSet.add(h)
          }
        }
      }

      if (adjAmount !== 0) {
        const adjDecimal = D(adjAmount)
        totalLogisticsAdjustment = D_ADD(totalLogisticsAdjustment, adjDecimal)
        deductionBreakdownMap['logisticsAdjustment'].amount += D_TO_NUM(D_ABS(adjDecimal))
        totalShippingDifference = D_ADD(totalShippingDifference, D_ABS(adjDecimal))

        // Ambil Related Order ID dan link ke orderProductMap untuk Nama Produk & SKU asli
        const relatedOrderId = relatedOrderIdCol ? String(adjRow[relatedOrderIdCol] || '').trim() : ''
        const adjOrderId = adjIdCol ? String(adjRow[adjIdCol] || '').trim() : ''
        const orderItems = getOrderItems(relatedOrderId || adjOrderId)
        let adjProductName = 'Penyesuaian Logistik'
        let adjSku = '-'
        if (orderItems && orderItems.length > 0) {
          adjProductName = orderItems[0].name || 'Penyesuaian Logistik'
          adjSku = orderItems[0].sku || '-'
        }

        const diffItem = {
          orderId: adjOrderId,
          relatedOrderId: relatedOrderId,
          product: adjProductName,
          sku: adjSku,
          difference: D_TO_NUM(D_ABS(adjDecimal)),
          shippingDiffSource: 'Adjustment Sheet',
          type: 'logistics_adjustment_sheet',
          adjustmentAmount: D_TO_NUM(adjDecimal)
        }
        claims.push(diffItem)
        shippingDifferenceItems.push(diffItem)
      }
    }
  }

  let tsd = new Decimal(0); const soids = new Set()
  for (const p of Object.values(products)) { if (p.orderId && !soids.has(p.orderId)) { soids.add(p.orderId); tsd = tsd.plus(D(p.settlementAmount)) } else if (!p.orderId) tsd = tsd.plus(D(p.settlementAmount)) }
  tsd = tsd.plus(D(totalReturnedSettlement))
  // totalLogisticsAdjustment sudah Decimal, tsd juga Decimal
  const netSettlementAfterAdjustment = D_ADD(tsd, totalLogisticsAdjustment).greaterThan(0) ? D_ADD(tsd, totalLogisticsAdjustment) : new Decimal(0)
  const productList = Object.values(products).map(p => normalizeProduct(p, hppInputs, p.originalIndex, packingCostPerProduct))
  // totalGrossDeduction = selisih Total Omzet Kotor - Total Dana Bersih Cair
  // (jaminan bahwa kartu "- Total Potongan Marketplace" selalu cocok dengan
  //  selisih omzet dan dana cair, tidak tergantung pada apakah semua kolom
  //  potongan tercapture di deductionBreakdownMap)
  // Total potongan harus sama persis dengan selisih Omzet Kotor - Dana Bersih Cair
  // agar (Total Omzet Kotor - Total Potongan Marketplace === Total Dana Bersih Cair) seimbang 100%
  const totalGrossDeductionVal = Math.round(Math.max(0, totalGross - netSettlementAfterAdjustment))
  // Rekonsiliasi akhir: alokasikan sisa selisih ke 'Lainnya / Tidak Teridentifikasi' jika ada
  reconcileDeductionBreakdown(deductionBreakdownMap, totalGrossDeductionVal, rows, undefined, totalGross, netSettlementAfterAdjustment, ['shipping fee', 'platform shipping fee discount'])
  const netSettlementNum = D_TO_NUM(netSettlementAfterAdjustment)
  const summary = { totalGross, rawFileSettlementTotal: totalSettlement, totalGrossDeduction: totalGrossDeductionVal, settlementAmount: netSettlementNum, totalHpp: productList.reduce((a, p) => a + p.hppTotal, 0), totalPacking: productList.reduce((a, p) => a + p.totalPackingProduk, 0), totalAdCost: adCost || 0, totalRefundCosts: D_TO_NUM(totalRefundCosts), shippingDifferenceTotal: D_TO_NUM(totalShippingDifference), shippingDifferenceItems: shippingDifferenceItems, claimAmount: 0, totalUnitsSuccess, totalUnitsReturned, totalOrders, returnedOrders: returnedOrders || [], deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0) }
  console.log(`[TIKTOK DEBUG] nativeParseTikTok end: products=${Object.keys(products).length}, totalGross=${totalGross}, totalSettlement=${totalSettlement}, totalLogisticsAdjustment=${D_TO_NUM(totalLogisticsAdjustment)}, netSettlementAfterAdjustment=${netSettlementNum}`)
  return nativeOutput(summary, productList, returnedOrders, claims, summary.deductionBreakdown, detectedColumns, hasOrderIdColumn)
}
function parseTokopediaReport(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost) {
  return nativeParseTokopedia(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
}

/**
 * Jalur Bukalapak (Nilai Transaksi, Potongan Komisi, Dana Diteruskan).
 */
function parseBukalapakReport(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost) {
  return nativeParseBukalapak(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
}

/**
 * Jalur Lazada (Item Price Credit, Payment Fee, Shipping Fee, pengelompokan
 * baris per Order Number).
 */
function parseLazadaReport(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost) {
  return nativeParseLazada(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
}

/**
 * Jalur Blibli (Harga Jual / Gross Sales, Potongan Komisi, Dana Diterima /
 * Net Settlement).
 */
function parseBlibliReport(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost) {
  return nativeParseBlibli(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
}

/**
 * Jalur Zalora (Unit Price / Paid Price, Commission, Payout Amount).
 */
function parseZaloraReport(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost) {
  return nativeParseZalora(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
}

/**
 * Jalur fallback universal untuk file Excel/CSV custom lainnya.
 */
function parseGenericMarketplaceReport(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost) {
  return nativeParseGeneric(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
}

/**
 * Router utama: deteksi marketplace dari header lalu dispatch ke jalur terisolasi.
 */
function nativeOutput(summary, products, returnedOrders, claims, deductionBreakdown, detectedColumns, hasOrderIdColumn) {
  return { summary, products, lossProducts: products.filter(p => p.category === 'loss'), fakeStarProducts: products.filter(p => p.category === 'fakestar'), claims: claims || [], returnedOrders: returnedOrders || [], detectedColumns: detectedColumns || [], hasOrderIdColumn: hasOrderIdColumn ?? true }
}
function normalizeProduct(p, hppInputs, originalIndex, packingCostPerProduct = {}) {
  const us = p.unitsSold || 0, uss = p.unitsSoldSuccess || 0, usr = p.unitsSoldReturned || 0
  const gr = p.grossRevenue || 0, sa = p.settlementAmount || 0, sas = p.settlementAmountSuccess || 0
  const mf = p.marketplaceFees || 0, sc = p.shippingCost || 0, rf = p.refunds || 0, ec = p.extraCosts || 0
  const hpp = p.hpp || 0, hppT = hpp * uss, pcv = Number(packingCostPerProduct[p.id] || p.packingCostPerUnit || 0), tp = pcv * uss
  const np = sas - hppT - tp, nm = sa > 0 ? (np / sa) * 100 : 0
  const cat = np < 0 ? 'loss' : (nm < 15 && uss >= 5 ? 'fakestar' : 'normal')
  return { id: p.id, name: p.name, sku: p.sku, variation: p.variation || '', orders: p.orders || 0, unitsSold: us, unitsSoldSuccess: uss, unitsSoldReturned: usr, grossRevenue: gr, settlementAmount: sa, settlementAmountSuccess: sas, marketplaceFees: mf, shippingCost: sc, refunds: rf, extraCosts: ec, hpp, hppTotal: hppT, hppAutoEstimate: 0, netProfit: isFinite(np) ? np : 0, netMargin: isFinite(nm) ? nm : 0, category: cat, recommendedPrice: 0, packingCostPerUnit: pcv, totalPackingProduk: tp, uniqueOrderCount: p.uniqueOrderCount || 0, originalColumns: p.originalColumns || {} }
}

function nativeParseShopee(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, orderProductMap = {}) {
  const products = {}, claims = [], returnedOrders = [], shippingDifferenceItems = [], deductionBreakdownMap = {}
  const orderProductMapObj = (orderProductMap && typeof orderProductMap === 'object' && !Array.isArray(orderProductMap) && !(orderProductMap instanceof Map)) ? orderProductMap : {}
  const orderProductMapInst = (orderProductMap instanceof Map) ? orderProductMap : null
  const getOrderItems = (oid) => {
    if (!oid) return []
    const norm = normalizeOrderId(oid)
    if (orderProductMapInst) return orderProductMapInst.get(norm) || []
    if (orderProductMapObj[norm]) return orderProductMapObj[norm]
    if (orderProductMapObj[oid]) return orderProductMapObj[oid]
    return []
  }
  const getOrderItemPrice = (oid, sku) => {
    const items = getOrderItems(oid)
    if (!items || items.length === 0) return 0
    if (sku && sku !== '-') {
      const match = items.find(oi => oi.sku && oi.sku === sku && oi.orderAmount > 0)
      if (match) return match.orderAmount / (match.qty || 1)
    }
    // Jika hanya 1 item, gunakan orderAmount / qty
    if (items.length === 1 && items[0].orderAmount > 0) {
      return items[0].orderAmount / (items[0].qty || 1)
    }
    return 0
  }
  let totalGross = 0, totalSettlement = 0, totalRefundCosts = 0, totalUnitsSuccess = 0, totalUnitsReturned = 0, totalOrders = 0, totalLogisticsAdjustment = 0, totalShippingDifference = 0, totalReturnedSettlement = 0
  const cols = ['platformCommission','commission','platformFee','shippingFee','freeShippingXtra','serviceFee','promoFee','otherFee','tax','adminFee','transactionFee','shippingDifference']
  const labels = {'platformCommission':'Komisi Platform','commission':'Komisi Platform','shippingDifference':'Selisih Ongkir','shippingFee':'Ongkir','freeShippingXtra':'Biaya Gratis Ongkir XTRA','serviceFee':'Biaya Layanan','promoFee':'Biaya Promosi','otherFee':'Biaya Lainnya','tax':'Pajak','adminFee':'Biaya Administrasi','transactionFee':'Biaya Transaksi','platformFee':'Biaya Platform'}
  cols.forEach(k => { deductionBreakdownMap[k] = { label: labels[k] || k, amount: 0 } })
  const detectedColumns = [], hasOrderIdColumn = !!mapping.orderId
  const orderProductCounts = {}, settledOrderIds = new Set()
  let originalIndexCounter = 0

  // Fallback deteksi kolom utama untuk file Shopee Income.released (tanpa mapping dari smartMapHeaders)
  let fbOrderIdCol, fbProductPriceCol, fbSettlementCol, fbProductNameCol, fbRefundCol, fbPengajuanCol
  let hasProductNameColumn = false
  if (rows.length > 0) {
    for (const h of Object.keys(rows[0])) {
      const hl = String(h).toLowerCase()
      if (!fbOrderIdCol && (hl.includes('no. pesanan') || hl.includes('no pesanan') || hl.includes('order no') || hl.includes('order id') || hl.includes('nomor pesanan'))) fbOrderIdCol = h
      if (!fbProductNameCol && (hl.includes('nama produk') || hl.includes('product name') || hl.includes('item name') || hl.includes('nama barang') || hl.includes('judul produk'))) { fbProductNameCol = h; hasProductNameColumn = true }
      if (!fbProductPriceCol && (hl.includes('harga asli produk') || hl.includes('harga produk') || hl.includes('product price'))) fbProductPriceCol = h
      if (!fbSettlementCol && (hl.includes('total penghasilan') || hl.includes('total income') || hl.includes('settlement amount') || hl.includes('dana diterima'))) fbSettlementCol = h
      if (!fbRefundCol && (hl.includes('refund') || hl.includes('pengembalian dana') || hl.includes('retur dana') || hl.includes('refund amount'))) fbRefundCol = h
      if (!fbPengajuanCol && (hl.includes('no. pengajuan') || hl.includes('no pengajuan') || hl.includes('nomor pengajuan'))) fbPengajuanCol = h
    }
  }
  // Terapkan fallback mapping jika mapping utama tidak tersedia
  if (!mapping.orderId && fbOrderIdCol) mapping.orderId = fbOrderIdCol
  if (!mapping.productName && fbProductNameCol) mapping.productName = fbProductNameCol
  if (!mapping.productPrice && fbProductPriceCol) mapping.productPrice = fbProductPriceCol
  if (!mapping.settlementAmount && fbSettlementCol) mapping.settlementAmount = fbSettlementCol
  if (!mapping.refund && fbRefundCol) mapping.refund = fbRefundCol
  if (!mapping.pengajuan && fbPengajuanCol) mapping.pengajuan = fbPengajuanCol

  // ============================================================================
  // Filter kolom yang boleh masuk ke deductionBreakdown pada jalur Shopee
  // Hanya kolom biaya/potongan penjual yang sah. Blokir kolom harga & subsidi ongkir.
  // ============================================================================
  function isShopeeDeductionColumnLabel(colName) {
    const c = String(colName || '').toLowerCase()
    const blocked = [
      'harga setelah diskon', 'harga awal', 'harga produk',
      'ongkir dibayar pembeli', 'gratis ongkir dari shopee', 'ongkir yang diteruskan',
      'total penghasilan'
    ]
    if (blocked.some(kw => c.includes(kw))) return false
    const allowed = [
      'biaya administrasi', 'biaya layanan', 'biaya transaksi',
      'voucher ditanggung penjual', 'cashback koin', 'biaya program hemat',
      'komisi ams', 'komisi afiliasi', 'ongkos kirim pengembalian', 'selisih ongkir',
      'diskon produk dari shopee', 'komisi platform', 'biaya platform',
      'biaya promosi', 'biaya lainnya', 'pajak', 'biaya proses pesanan',
      'biaya layanan promo xtra', 'program hemat ongkir', 'biaya premi',
      'biaya layanan tambahan', 'potongan ongkos kirim', 'potongan voucher',
      'subsidi ongkir', 'biaya iklan', 'biaya penyesuaian pesanan',
      'diskon penjual', 'biaya pembayaran', 'penyesuaian logistik',
      'beban pengiriman penjual'
    ]
    return allowed.some(kw => c.includes(kw))
  }

  for (const row of rows) {
    const oid = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    if (oid && hasOrderIdColumn) { if (!orderProductCounts[oid]) orderProductCounts[oid] = new Set(); const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''; if (pn) orderProductCounts[oid].add(pn.toLowerCase()) }
  }
  const orderProductCountMap = {}
  for (const [oid, set] of Object.entries(orderProductCounts)) orderProductCountMap[oid] = set.size
  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri]
    const usedColsSet = new Set()
    // Label Bahasa Indonesia untuk semua kunci mapping yang mungkin muncul
    const deductionLabels = {
      'platformCommission': 'Komisi Platform',
      'commission': 'Komisi Platform',
      'platformFee': 'Biaya Platform',
      'shippingFee': 'Ongkir Pembeli',
      'shippingDifference': 'Selisih Ongkir',
      'freeShippingXtra': 'Biaya Gratis Ongkir XTRA',
      'serviceFee': 'Biaya Layanan',
      'promoFee': 'Biaya Promosi',
      'otherFee': 'Biaya Lainnya',
      'tax': 'Pajak',
      'adminFee': 'Biaya Administrasi',
      'transactionFee': 'Biaya Transaksi',
      'affiliateCommission': 'Komisi Afiliasi',
      'paymentFee': 'Biaya Pembayaran',
      'sellerDiscount': 'Diskon Penjual',
      'orderProcessFee': 'Biaya Proses Pesanan',
      'promoServiceFee': 'Biaya Layanan Promo XTRA',
      'amsCommission': 'Komisi AMS',
      'shippingSavingProgram': 'Program Hemat Ongkir',
      'premium': 'Biaya Premi',
      'additionalServiceFee': 'Biaya Layanan Tambahan',
      'shippingDeduction': 'Potongan Ongkos Kirim',
      'discount': 'Diskon Penjual',
      'voucher': 'Potongan Voucher',
      'subsidi': 'Subsidi Ongkir',
      'adsFee': 'Biaya Iklan / Ads',
      'adjustmentFee': 'Biaya Penyesuaian Pesanan',
      'salesDiscount': 'Diskon Penjual (Tambahan)',
      'logisticsAdjustment': 'Penyesuaian Logistik',
      'shippingBurden': 'Beban Pengiriman Penjual'
    }
    const skipDeductionKeys = ['orderId','productName','sku','quantity','productPrice','settlementAmount','refund','status','transactionType']
    const skipDeductionColNames = ['ongkir','shipping','biaya kirim','ongkos kirim','biaya pengiriman','shipping fee','ongkir pembeli','ongkos kirim pembeli']
    const processedRowKeys = new Set()
    const fc = String(Object.values(row).find(v => String(v || '').trim() !== '') || '').trim().toUpperCase()
    if (/^TOTAL|^GRAND TOTAL|^SETTLEMENT REPORT SUMMARY|^RINGKASAN/i.test(fc)) break
    const orderId = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''
    // File Income.released Shopee tanpa kolom Nama Produk: paksa pn kosong agar
    // fallback "Pesanan #<orderId>" dipakai (meski smartMapHeaders salah map ke kolom harga).
    if (!hasProductNameColumn) {
      const pnStr = String(pn || '')
      if (/^\d[\d.,]*$/.test(pnStr)) {
        // smartMapHeaders salah memetakan productName ke kolom harga (angka) -> abaikan
      }
    }
    // Fallback nama produk untuk file Income.released Shopee (tidak ada kolom Nama Produk)
    const effectivePn = (!hasProductNameColumn) ? '' : pn
    const fallbackPn = effectivePn || (orderId ? `Pesanan #${orderId}` : 'produk-tanpa-nama')
    const sku = mapping.sku && row[mapping.sku] !== undefined ? String(row[mapping.sku]).trim() : ''
    const sq = parseNumberUniversal(mapping.quantity && row[mapping.quantity] !== undefined ? row[mapping.quantity] : 1) || 1
    let os = 'valid'
    if (mapping.status && row[mapping.status] !== undefined) os = classifyOrderStatusNative(String(row[mapping.status]))
    let commission = 0
    if (mapping.platformCommission && row[mapping.platformCommission] !== undefined) commission = parseNumberUniversal(row[mapping.platformCommission])

    // Deteksi baris penyesuaian ongkir (logistics adjustment)
    let typeValue = ''
    if (mapping.transactionType && row[mapping.transactionType] !== undefined) typeValue = String(row[mapping.transactionType]).trim()
    const isLogisticsAdjustment = /adjustment|logistics|penyesuaian/i.test(typeValue)

    // Kuantitas baris ini
    const qty = parseNumberUniversal(mapping.quantity && row[mapping.quantity] !== undefined ? row[mapping.quantity] : 1) || 1

    // Nilai settlement amount (dana cair) baris ini
    let ss = 0
    if (mapping.settlementAmount && row[mapping.settlementAmount] !== undefined) ss = parseNumberUniversal(row[mapping.settlementAmount])
    // Fallback: scan kolom Total Penghasilan jika mapping tidak menemukannya atau nilainya 0
    if ((!mapping.settlementAmount || ss === 0)) {
      for (const [colName, val] of Object.entries(row)) {
        const cn = String(colName).toLowerCase()
        if (cn.includes('total penghasilan') || cn.includes('total income')) {
          const v = parseNumberUniversal(val)
          if (v !== 0) { ss = v; break }
        }
      }
    }

    // Guard: lewati baris tanpa nomor pesanan valid dan tanpa settlement positif
    // (kop metadata atas, baris penutup sub-tabel "Tanggal Penyesuaian", baris total, dll.)
    // agar tidak melempar TypeError / DecimalError di alur parser Shopee.
    if (!orderId && ss <= 0) continue

    // Baca nilai refund dan status untuk deteksi retur
    let refund = 0
    if (mapping.refund && row[mapping.refund] !== undefined) refund = parseNumberUniversal(row[mapping.refund])
    const statusText = String(row[mapping.status] || '').toLowerCase()
    const isReturnStatus = /return|refund|retur|pengembalian/.test(statusText)

    // Deteksi kolom "Jumlah Pengembalian Dana ke Pembeli" untuk return detection penuh
    let refundBuyerCol = ''
    for (const h of Object.keys(row)) {
      const hl = String(h).toLowerCase()
      if (hl.includes('jumlah pengembalian dana ke pembeli') || hl.includes('pengembalian dana ke pembeli')) {
        refundBuyerCol = h
        break
      }
    }
    const pengajuanVal = mapping.pengajuan && row[mapping.pengajuan] !== undefined ? String(row[mapping.pengajuan]).trim() : ''
    const isPengajuanFilled = pengajuanVal !== ''

    // Baca harga satuan produk (gr) dan total revenue baris (rowTotalRevenue)
    let gr = 0
    if (mapping.productPrice && row[mapping.productPrice] !== undefined && String(row[mapping.productPrice]).trim() !== '') {
      gr = parseNumberUniversal(row[mapping.productPrice])
      if (gr <= 0) gr = 0
    }
    // Fallback: scan kolom Harga Asli Produk jika mapping tidak menemukannya atau nilainya 0
    if ((!mapping.productPrice || gr === 0)) {
      for (const [colName, val] of Object.entries(row)) {
        const cn = String(colName).toLowerCase()
        if (cn.includes('harga asli produk') || cn.includes('harga produk')) {
          const v = parseNumberUniversal(val)
          if (v > 0) { gr = v; break }
        }
      }
    }
    // Deteksi pengembalian dana penuh: jika "Jumlah Pengembalian Dana ke Pembeli" >= harga produk, treat sebagai retur penuh
    let refundBuyerAmount = 0
    if (refundBuyerCol && row[refundBuyerCol] !== undefined) {
      refundBuyerAmount = Math.abs(parseNumberUniversal(row[refundBuyerCol]))
    }
    const isFullRefundBuyer = refundBuyerAmount > 0 && gr > 0 && refundBuyerAmount >= gr
    let rowTotalRevenue = 0
    for (const h of Object.keys(row)) {
      const nh = normalizeHeader(h)
      if (nh === 'total revenue' || nh === 'subtotal before discounts') { rowTotalRevenue = parseNumberUniversal(row[h]); break }
    }

    // Deteksi retur: status mengandung kata "return", "refund", "retur", atau "pengembalian"
    // Catatan: refund > 0 DIAMBIL DARI kolom mapping, bukan sebagai indikator status pesanan.
    // Pesanan dengan status Completed tapi memiliki refund parsial tetap dianggap Completed
    // agar Omzet Kotor tetap mencerminkan nilai bruto produk sebelum potongan.
    // Nilai refund akan dimasukkan ke deductionBreakdown (Pecahan Potongan) terpisah.
    if (os === 'returned' || isReturnStatus || isPengajuanFilled || isFullRefundBuyer) {
      // Harga Produk retur: coba berbagai kolom agar tidak Rp 0
      let returnProductPrice = 0
      if (rowTotalRevenue > 0) returnProductPrice = rowTotalRevenue
      else if (row['Subtotal after seller discounts'] !== undefined) returnProductPrice = Math.abs(parseNumberUniversal(row['Subtotal after seller discounts']))
      else if (row['subtotal after seller discounts'] !== undefined) returnProductPrice = Math.abs(parseNumberUniversal(row['subtotal after seller discounts']))
      else if (row['Refund subtotal after seller discounts'] !== undefined) returnProductPrice = Math.abs(parseNumberUniversal(row['Refund subtotal after seller discounts']))
      else if (row['refund subtotal after seller discounts'] !== undefined) returnProductPrice = Math.abs(parseNumberUniversal(row['refund subtotal after seller discounts']))
      else returnProductPrice = Math.abs(gr || 0)
      // Fallback: ambil harga produk dari orderProductMap jika harga di Laporan Penghasilan <= 0
      if (returnProductPrice <= 0 && orderId) {
        const priceFromOrder = getOrderItemPrice(orderId, sku)
        if (priceFromOrder > 0) returnProductPrice = priceFromOrder
      }

      // Nominal Refund: dari kolom refund mapping jika ada, selalu positif
      let refundNominal = 0
      if (mapping.refund && row[mapping.refund] !== undefined && parseNumberUniversal(row[mapping.refund]) !== 0) {
        refundNominal = Math.abs(parseNumberUniversal(row[mapping.refund]))
      }
      // Fallback: gunakan "Jumlah Pengembalian Dana ke Pembeli" jika mapping.refund tidak tersedia
      if (refundNominal === 0 && refundBuyerCol && row[refundBuyerCol] !== undefined) {
        refundNominal = Math.abs(parseNumberUniversal(row[refundBuyerCol]))
      }

      // Biaya Hangus Akibat Retur: HANYA dari Total settlement amount yang bernilai minus (absolut)
      // Jangan menggunakan Return shipping fee atau Actual shipping fee (nilainya sudah menyatu di Total settlement amount)
      const returBeban = ss < 0 ? Math.abs(ss) : 0
      totalRefundCosts += returBeban
      totalUnitsReturned += sq   // hitung unit retur agar tabel Input Modal & Packing akurat
      totalReturnedSettlement += ss  // sertakan settlement negatif dari retur ke total Dana Cair
      // Masukkan Biaya Hangus Akibat Retur ke tabel Pecahan Potongan jika bernilai > 0
      if (returBeban > 0) {
        if (!deductionBreakdownMap['Biaya Hangus Akibat Retur']) {
          deductionBreakdownMap['Biaya Hangus Akibat Retur'] = { label: 'Biaya Hangus Akibat Retur', amount: 0 }
        }
        deductionBreakdownMap['Biaya Hangus Akibat Retur'].amount += returBeban
      }

      if (orderId) returnedOrders.push({
        orderId,
        productName: fallbackPn,
        sku,
        quantity: sq,
        refundAmount: refundNominal,
        returnCost: returBeban,
        status: 'returned',
        productPrice: returnProductPrice
      })
      continue
    }
    
    // Hanya Order dengan status Completed yang masuk ke Total Omzet Kotor dan Total Dana Bersih Cair
    // ========================================================================
    // FALLBACK DETEKSI BARIS PENYESUAIAN (ADJUSTMENT)
    // Jika Type/Tipe tidak terdeteksi oleh mapping kolom namun Quantity = 0
    // dan settlement amount negatif, treat sebagai adjustment ongkir/berat.
    // Ini memastikan baris seperti "Logistics adjustment" (Qty=0, -Rp 5.000)
    // tidak terlewat sebelum mencapai perhitungan Total Dana Bersih Cair.
    // ========================================================================
    if (!isLogisticsAdjustment && qty <= 0 && ss < 0) {
      totalLogisticsAdjustment += ss
      deductionBreakdownMap['logisticsAdjustment'].amount += Math.abs(ss)
      totalShippingDifference += Math.abs(ss)
      claims.push({
        orderId: orderId || 'Logistics adjustment',
        product: fallbackPn || 'Penyesuaian Ongkir',
        sku: sku || '-',
        difference: Math.abs(ss),
        type: 'logistics_adjustment_fallback'
      })
      shippingDifferenceItems.push({
        orderId: orderId || 'Logistics adjustment',
        product: fallbackPn || 'Penyesuaian Ongkir',
        sku: sku || '-',
        difference: Math.abs(ss),
        shippingDiffSource: 'Logistics Adjustment',
        type: 'logistics_adjustment_fallback'
      })
      continue
    }

    // ========================================================================
    // FALLBACK DETEKSI BARIS RETUR (RETURNED/REFUNDED)
    // Jika Order status tidak terdeteksi oleh mapping kolom namun settlement
    // amount negatif, treat sebagai pesanan retur. Nominal negatif akan
    // mengurangi Total Dana Bersih Cair (sudah termasuk di tsd di baris 3372).
    // ========================================================================
    if ((os !== 'completed' || gr === 0) && ss < 0 && !isLogisticsAdjustment) {
      totalUnitsReturned += sq
      const returBeban = Math.abs(ss)
      totalRefundCosts += returBeban
      totalReturnedSettlement += ss
      // Masukkan Biaya Hangus Akibat Retur ke tabel Pecahan Potongan jika bernilai > 0
      if (returBeban > 0) {
        if (!deductionBreakdownMap['Biaya Hangus Akibat Retur']) {
          deductionBreakdownMap['Biaya Hangus Akibat Retur'] = { label: 'Biaya Hangus Akibat Retur', amount: 0 }
        }
        deductionBreakdownMap['Biaya Hangus Akibat Retur'].amount += returBeban
      }
      if (orderId) returnedOrders.push({
        orderId,
        productName: fallbackPn,
        sku,
        quantity: sq,
        refundAmount: Math.abs(ss),
        returnCost: returBeban,
        status: 'returned',
        productPrice: (() => {
          const p = Math.abs(gr || 0)
          if (p > 0) return p
          const priceFromOrder = getOrderItemPrice(orderId, sku)
          return priceFromOrder > 0 ? priceFromOrder : 0
        })()
      })
      continue
    }

    if (mapping.status && os !== 'completed') {
      // File Income.released Shopee: kolom Status Pesanan mungkin ada tetapi kosong
      // pada baris pesanan sukses. Jika ada No. Pesanan valid dan Total Penghasilan > 0,
      // treat sebagai Pesanan Selesai / Sukses (jangan skip).
      if (!(orderId !== '' && ss > 0)) continue
    }

    // Deteksi selisih ongkir (beban penjual) untuk jalur Shopee
    // netShipping = Ongkir Dibayar Pembeli + Gratis Ongkir dari Shopee + Diskon Ongkir Ditanggung Jasa Kirim + Ongkir yang Diteruskan oleh Shopee ke Jasa Kirim
    // (ongkir yang diteruskan ke jasa kirim bernilai negatif, misal 18000 + 0 + 0 + (-22000) = -4000)
    let buyerShipping = 0
    let gratisOngkirShopee = 0
    let shippingDiscountCourier = 0
    let shippingPassedToCourier = 0
    for (const h of Object.keys(row)) {
      const nh = normalizeHeader(h)
      const val = parseNumberUniversal(row[h])
      if (nh === 'customer shipping fee' || nh === 'shipping fee paid by customer' || nh === 'ongkir dibayar pembeli' || nh === 'ongkir pembeli' || nh === 'biaya kirim dibayar pembeli' || nh === 'ongkos kirim pembeli' || nh === 'shipping paid by customer' || nh === 'pendapatan ongkir') buyerShipping = val
      else if (nh === 'gratis ongkir dari shopee' || nh === 'free shipping from shopee' || nh === 'subsidi ongkir shopee' || nh === 'ongkir gratis shopee' || nh === 'gratis ongkir shopee') gratisOngkirShopee = val
      else if (nh === 'diskon ongkir ditanggung jasa kirim' || nh === 'shipping discount borne by courier' || nh === 'potongan ongkir ditanggung jasa kirim' || nh === 'diskon ongkir jasa kirim') shippingDiscountCourier = val
      else if (nh === 'ongkir yang diteruskan oleh shopee ke jasa kirim' || nh === 'ongkir diteruskan ke jasa kirim' || nh === 'shipping passed to courier' || nh === 'ongkir shopee ke jasa kirim' || nh === 'ongkir yang diteruskan') shippingPassedToCourier = val
    }
    const netShipping = buyerShipping + gratisOngkirShopee + shippingDiscountCourier + shippingPassedToCourier
    if (netShipping < 0) {
      const diffAbs = Math.abs(netShipping)
      totalShippingDifference += diffAbs
      if (deductionBreakdownMap['shippingDifference']) {
        deductionBreakdownMap['shippingDifference'].amount += diffAbs
      }
      claims.push({
        orderId: orderId || '-',
        product: fallbackPn || '-',
        sku: sku || '-',
        difference: diffAbs,
        shippingDiffSource: 'Selisih Ongkir (Beban Penjual)',
        type: 'shipping_difference'
      })
      shippingDifferenceItems.push({
        orderId: orderId || '-',
        product: fallbackPn || '-',
        sku: sku || '-',
        difference: diffAbs,
        shippingDiffSource: 'Selisih Ongkir (Beban Penjual)',
        type: 'shipping_difference'
      })
    }

    // === Multi-SKU Split: pecah pesanan sukses dengan > 1 item dari orderProductMap ===
    // Jika Settlement file memiliki 1 baris per Order (konsolidasi) namun orderProductMap
    // memiliki > 1 item untuk Order ID tersebut, pecah menjadi produk terpisah dengan
    // harga masing-masing item dan bagikan potongan proporsional via Decimal.js
    if (orderId) {
      const orderItems = getOrderItems(orderId)
      if (orderItems && orderItems.length > 1) {
        // Hanya pecah jika baris ini belum dikhususkan untuk satu SKU tertentu
        // (hindari double-count jika Settlement sudah memiliki baris per SKU)
        const skuMatchesOrderItem = sku && sku !== '-' && orderItems.some(oi => oi.sku && oi.sku === sku)
        if (!skuMatchesOrderItem) {
          // Hitung rowRevenue di sini (diambil dari logika di bawah agar tersedia sebelum split)
          const isShopeePriceTotal = rowTotalRevenue > 0 || (mapping.productPrice ? isRowTotalPriceColumn(mapping.productPrice) : false)
          const rowRevenueLocal = rowTotalRevenue > 0 ? rowTotalRevenue : (isShopeePriceTotal ? gr : gr * sq)
          const totalOrderAmount = orderItems.reduce((sum, it) => sum + (it.orderAmount || 0), 0)
          const itemCount = orderItems.length
          let grossRemaining = rowRevenueLocal
          let settlementRemaining = ss
          orderItems.forEach((item, idx) => {
            const isLast = idx === itemCount - 1
            let itemGross, itemSettlement
            if (isLast) {
              // Sisakan sisa ke item terakhir agar total 100% sinkron
              itemGross = grossRemaining
              itemSettlement = settlementRemaining
            } else {
              const ratio = totalOrderAmount > 0
                ? new Decimal(item.orderAmount || 0).div(totalOrderAmount)
                : new Decimal(1).div(itemCount)
              itemGross = new Decimal(rowRevenueLocal).mul(ratio).toNumber()
              itemSettlement = new Decimal(ss).mul(ratio).toNumber()
              grossRemaining -= itemGross
              settlementRemaining -= itemSettlement
            }
            const itemUnitPrice = item.orderAmount > 0 ? item.orderAmount / (item.qty || 1) : 0
            const itemPk = `order::${normalizeOrderId(orderId)}::SKU::${String(item.sku || '-')}`
            if (!products[itemPk]) {
              products[itemPk] = { id: itemPk, name: item.name || fallbackPn, sku: item.sku || '-', orders: 0, unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0, grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0, marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0, hpp: hppInputs[itemPk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal', recommendedPrice: 0, originalColumns: {}, uniqueOrders: new Set(), packingCostPerUnit: itemUnitPrice, originalIndex: originalIndexCounter++, _fromSplit: true }
            }
            const ip = products[itemPk]
            ip.orderId = orderId
            ip.orders += 1
            if (orderId) ip.uniqueOrders.add(orderId)
            const itemQty = item.qty || 1
            ip.unitsSold += itemQty
            ip.unitsSoldSuccess += itemQty
            ip.grossRevenue += itemGross
            ip.settlementAmountSuccess += itemSettlement
            ip.settlementAmount += itemSettlement
          })
          totalUnitsSuccess += orderItems.reduce((sum, it) => sum + (it.qty || 0), 0)
          totalOrders += 1
          totalGross += rowRevenueLocal
          totalSettlement += ss
          // Catat kolom biaya tingkat pesanan sekali per pesanan untuk baris multi-SKU yang diekspansi
          if (orderId && !settledOrderIds.has(orderId)) {
            for (const [mapKey, colName] of Object.entries(mapping)) {
              if (skipDeductionKeys.includes(mapKey)) continue
              if (/^meta_/i.test(mapKey)) continue
              const cn = String(colName || '').toLowerCase()
              if (skipDeductionColNames.some(kw => cn.includes(kw))) continue
              if (!isShopeeDeductionColumnLabel(colName)) continue
              processedRowKeys.add(cn)
              usedColsSet.add(colName)
              const displayLabel = colName ? String(colName) : (deductionLabels[mapKey] || mapKey.replace(/([A-Z])/g, ' $1').replace(/([a-z])([A-Z])/g, '$1 $2').trim())
              if (!deductionBreakdownMap[mapKey]) {
                deductionBreakdownMap[mapKey] = { label: displayLabel, amount: 0 }
              }
              if (row[colName] !== undefined && String(row[colName]).trim() !== '') {
                const val = parseNumberUniversal(row[colName])
                if (val !== 0) {
                  if (cn.includes('diskon produk dari shopee') && val > 0) continue
                  deductionBreakdownMap[mapKey].amount += Math.abs(val)
                }
              }
            }
            // Pemetaan Pengembalian Dana ke Pecahan Potongan (hanya biaya retur/ongkir, bukan harga barang produk)
            if (mapping.refund && row[mapping.refund] !== undefined && !(os === 'returned' || isReturnStatus)) {
              const refundVal = parseNumberUniversal(row[mapping.refund])
              if (refundVal !== 0) {
                const refundLabel = String(mapping.refund)
                if (!deductionBreakdownMap['refund']) {
                  deductionBreakdownMap['refund'] = { label: refundLabel, amount: 0 }
                }
                deductionBreakdownMap['refund'].amount += Math.abs(refundVal)
                usedColsSet.add(mapping.refund)
              }
            }
            // Pemindaian dinamis semua kolom biaya di baris ini (universal)
            scanRowForDynamicCosts(row, Object.keys(row), deductionBreakdownMap, usedColsSet)
            settledOrderIds.add(orderId)
          }
          continue // lewati pembuatan produk tunggal di bawah
        }
      }
    }

    totalUnitsSuccess += sq; totalOrders += 1
    const pk = orderId ? `order::${normalizeOrderId(orderId)}::ROW::${ri}::${sku ? `SKU::${sku}` : 'NOSKU'}` : `row::${ri}`

    if (!products[pk]) products[pk] = { id: pk, name: fallbackPn, sku, orders: 0, unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0, grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0, marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0, hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal', recommendedPrice: 0, originalColumns: {}, uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: originalIndexCounter++ }
    const p = products[pk]
    p.orderId = orderId; p.orders += 1
    if (orderId) p.uniqueOrders.add(orderId)
    
    // Gunakan Total Revenue / Subtotal before discounts sebagai Omzet Kotor (Completed orders only)
    // Omzet Kotor baris = Total Revenue (kolom subtotal) jika ada, jika tidak = harga satuan ï¿½ qty
    const isShopeePriceTotal = rowTotalRevenue > 0 || (mapping.productPrice ? isRowTotalPriceColumn(mapping.productPrice) : false)
    const rowRevenue = rowTotalRevenue > 0 ? rowTotalRevenue : (isShopeePriceTotal ? gr : gr * sq)

    // Potongan per unit: (rowRevenue - rowSettlement) / quantity agar Harga Jual - Potongan = Dana Cair/pcs konsisten untuk Quantity > 1
    const deductionPerUnit = sq > 0 ? (rowRevenue - ss) / sq : 0
    
    p.unitsSold += sq; p.grossRevenue += rowRevenue; p.unitsSoldSuccess += sq
    p.settlementAmountSuccess += ss; p.settlementAmount += ss
    p.marketplaceFees += commission; p.shippingCost += 0; p.refunds += refund
    p.deductionPerUnit = deductionPerUnit
    totalGross += rowRevenue; totalSettlement += ss
    // Akumulasi semua kolom fee dari baris data secara dinamis (semua marketplace)
    // Iterasi semua kunci baris dan deteksi kolom biaya/potongan berdasarkan COST_KEYWORDS
    const skipDeductionRowKeys = ['orderid','productname','sku','quantity','productprice','settlementamount','refund','status','transactiontype','ordernam','productnam','sku','qty']
    
    // Proses kunci mapping yang diketahui (platformCommission, commission, dll.)
    for (const [mapKey, colName] of Object.entries(mapping)) {
      if (skipDeductionKeys.includes(mapKey)) continue
      if (/^meta_/i.test(mapKey)) continue
      const cn = String(colName || '').toLowerCase()
      if (skipDeductionColNames.some(kw => cn.includes(kw))) continue
      if (!isShopeeDeductionColumnLabel(colName)) continue
      processedRowKeys.add(cn)
      usedColsSet.add(colName)
      const displayLabel = colName ? String(colName) : (deductionLabels[mapKey] || mapKey.replace(/([A-Z])/g, ' $1').replace(/([a-z])([A-Z])/g, '$1 $2').trim())
      if (!deductionBreakdownMap[mapKey]) {
        deductionBreakdownMap[mapKey] = { label: displayLabel, amount: 0 }
      }
      if (row[colName] !== undefined && String(row[colName]).trim() !== '') {
        const val = parseNumberUniversal(row[colName])
        if (val !== 0) {
          if (cn.includes('diskon produk dari shopee') && val > 0) continue
          deductionBreakdownMap[mapKey].amount += Math.abs(val)
        }
      }
    }
    
    // Blokir kolom non-potongan Shopee agar tidak masuk ke scan dinamis
    // Kolom seperti Harga Setelah Diskon, Ongkir Dibayar Pembeli, Ongkir yang Diteruskan,
    // dan Total Penghasilan tidak boleh muncul di tabel Pecahan Potongan.
    const shopeeBlockedPatterns = [
      'harga setelah diskon', 'harga awal', 'harga produk',
      'ongkir dibayar pembeli', 'gratis ongkir dari shopee', 'ongkir yang diteruskan',
      'total penghasilan'
    ]
    for (const colName of Object.keys(row)) {
      const cn = String(colName).toLowerCase()
      if (shopeeBlockedPatterns.some(kw => cn.includes(kw))) {
        usedColsSet.add(colName)
      }
    }

    // === Pemetaan Pengembalian Dana ke Pecahan Potongan (Shopee) ===
    // Kolom pengembalian dana pembeli dipetakan sebagai baris item tersendiri
    // di dalam tabel "Pecahan Potongan per Kolom Asli Excel" dengan nilai yang
    // mengurangi saldo, dan ikut dijumlahkan ke "Total Potongan Marketplace".
    if (mapping.refund && row[mapping.refund] !== undefined && !(os === 'returned' || isReturnStatus)) {
      const refundVal = parseNumberUniversal(row[mapping.refund])
      if (refundVal !== 0) {
        const refundLabel = String(mapping.refund)
        if (!deductionBreakdownMap['refund']) {
          deductionBreakdownMap['refund'] = { label: refundLabel, amount: 0 }
        }
        deductionBreakdownMap['refund'].amount += Math.abs(refundVal)
        usedColsSet.add(mapping.refund)
      }
    }

    // Pemindaian dinamis semua kolom biaya di baris ini (universal)
    scanRowForDynamicCosts(row, Object.keys(row), deductionBreakdownMap, usedColsSet)
  }
  let tsd = 0; const soids = new Set()
  for (const p of Object.values(products)) {
    if (p._fromSplit) {
      // Produk hasil split multi-SKU: jumlahkan semua (tidak dedup karena masing-masing
      // merupakan sebagian proporsional dari satu baris settlement yang sama)
      tsd += p.settlementAmount
    } else if (p.orderId && !soids.has(p.orderId)) {
      soids.add(p.orderId)
      tsd += p.settlementAmount
    } else if (!p.orderId) {
      tsd += p.settlementAmount
    }
  }
  tsd += totalReturnedSettlement  // tambahkan settlement negatif dari pesanan Returned (sudah mengurangi dana cair)
  // Total Dana Bersih Cair = settlement dari pesanan Completed + Logistics adjustment + Returned (nilai negatif mengurangi)
  // totalRefundCosts sudah dihitung dari |ss| saat retur, JANGAN dikurangi lagi di labaBersih
  const netSettlementAfterAdjustment = Math.max(0, tsd + totalLogisticsAdjustment)
  const productList = Object.values(products).map(p => normalizeProduct(p, hppInputs, p.originalIndex, packingCostPerProduct))
  // Total Potongan Marketplace = selisih aktual Omzet Kotor - Dana Bersih Cair
  const totalGrossDeductionVal = Math.round(Math.max(0, totalGross - netSettlementAfterAdjustment))
  // Rekonsiliasi akhir: alokasikan sisa selisih ke 'Lainnya / Tidak Teridentifikasi' jika ada
  reconcileDeductionBreakdown(deductionBreakdownMap, totalGrossDeductionVal, rows, Object.keys(rows[0] || {}), totalGross, netSettlementAfterAdjustment)

  // Filter akhir: buang entri non-potongan dari tabel Pecahan Potongan (Shopee)
  const nonPotonganKeywords = [
    'harga setelah diskon', 'harga awal', 'harga produk',
    'ongkir dibayar pembeli', 'gratis ongkir dari shopee', 'ongkir yang diteruskan',
    'total penghasilan'
  ]
  for (const key of Object.keys(deductionBreakdownMap)) {
    const label = String(deductionBreakdownMap[key].label || key).toLowerCase()
    if (nonPotonganKeywords.some(kw => label.includes(kw))) {
      delete deductionBreakdownMap[key]
    }
  }

  const summary = { totalGross, rawFileSettlementTotal: totalSettlement, totalGrossDeduction: totalGrossDeductionVal, settlementAmount: netSettlementAfterAdjustment, totalHpp: productList.reduce((a, p) => a + p.hppTotal, 0), totalPacking: productList.reduce((a, p) => a + p.totalPackingProduk, 0), totalAdCost: adCost || 0, totalRefundCosts: totalRefundCosts, shippingDifferenceTotal: totalShippingDifference, shippingDifferenceItems: shippingDifferenceItems, claimAmount: 0, totalUnitsSuccess, totalUnitsReturned, totalOrders, returnedOrders: returnedOrders || [], deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0) }
  return nativeOutput(summary, productList, returnedOrders, claims, summary.deductionBreakdown, detectedColumns, hasOrderIdColumn)
}
function nativeParseTokopedia(rows, mapping, headers = [], hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, orderProductMap = {}) {
  // Guard: baris kosong / undefined tidak boleh merusak jalur Tokopedia (uji coba file).
  if (!Array.isArray(rows) || rows.length === 0) {
    return nativeOutput(
      { totalGross: 0, totalGrossDeduction: 0, settlementAmount: 0, totalHpp: 0, totalPacking: 0, totalAdCost: adCost || 0, totalRefundCosts: 0, shippingDifferenceTotal: 0, claimAmount: 0, totalUnitsSuccess: 0, totalUnitsReturned: 0, totalOrders: 0, returnedOrders: [], deductionBreakdown: [] },
      [], [], [], [], [], true
    )
  }
  const D = (v) => (v === null || v === undefined || v === '') ? new Decimal(0) : new Decimal(v)
  const D_ADD = (a, b) => a.plus(b)
  const D_SUB = (a, b) => a.minus(b)
  const D_MUL = (a, b) => a.times(b)
  const D_DIV = (a, b) => b.equals(0) ? new Decimal(0) : a.dividedBy(b)
  const D_ABS = (a) => a.abs()
  const D_TO_NUM = (a) => a.toNumber()
  const products = {}, claims = [], returnedOrders = [], deductionBreakdownMap = {}, shippingDifferenceItems = []
  let totalGross = new Decimal(0), totalSettlement = new Decimal(0), totalRefundCosts = new Decimal(0), totalUnitsSuccess = 0, totalUnitsReturned = 0, totalOrders = 0, shippingDifferenceTotal = new Decimal(0)
  const usedColsSet = new Set()
  const orderProductMapObj = (orderProductMap && typeof orderProductMap === 'object' && !Array.isArray(orderProductMap) && !(orderProductMap instanceof Map)) ? orderProductMap : {}
  const orderProductMapInst = (orderProductMap instanceof Map) ? orderProductMap : null
  const getOrderItems = (oid) => {
    if (!oid) return []
    const norm = normalizeOrderId(oid)
    if (orderProductMapInst) return orderProductMapInst.get(norm) || []
    if (orderProductMapObj[norm]) return orderProductMapObj[norm]
    if (orderProductMapObj[oid]) return orderProductMapObj[oid]
    return []
  }
  const detectedColumns = [], hasOrderIdColumn = !!mapping.orderId
  let originalIndexCounter = 0

  // === Deteksi Format Hybrid Tokopedia (Jenis Transaksi + Nominal (IDR) + Kolom Biaya Menyamping) ===
  // File Laporan Keuangan Tokopedia hybrid memiliki kolom "Jenis Transaksi" dan "Nominal (IDR)"
  // sekaligus kolom rincian biaya menyamping (Biaya Layanan, Biaya Bebas Ongkir, dll.).
  const allRowHeadersNT = rows.length > 0 ? Object.keys(rows[0] || {}) : []
  const hasJenisTransaksi = allRowHeadersNT.some(h => String(h || '').toLowerCase().includes('jenis transaksi'))
  const hasNominalIDR = allRowHeadersNT.some(h => { const hl = String(h || '').toLowerCase(); return hl.includes('nominal') && hl.includes('idr') })
  const hasSideCostCols = allRowHeadersNT.some(h => {
    const hl = String(h || '').toLowerCase()
    if (hl.includes('jenis transaksi') || hl.includes('nomor invoice') || hl.includes('nominal') || hl.includes('no invoice')) return false
    return /biaya|potongan|komisi|selisih|ongkir|kupon|voucher|layanan|afiliasi/.test(hl)
  })
  if (hasJenisTransaksi && hasNominalIDR && hasSideCostCols) {
    return nativeParseTokopediaHybrid(rows, mapping, headers, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, orderProductMap)
  }

  // === Bangun kolom lookup dinamis dari kamus alias Tokopedia ===
  // Semua deteksi kolom baca nama header secara dinamis dari kamus penamaan kolom dan aliasnya.
  const tokopediaAlias = getTokopediaColumnAliases()
  const colLookup = {}
  const firstRowKeys = rows.length > 0 ? Object.keys(rows[0] || {}) : []
  for (const [field, aliases] of Object.entries(tokopediaAlias)) {
    for (const alias of aliases) {
      const matchedKey = firstRowKeys.find(k => String(k || '').toLowerCase() === String(alias).toLowerCase())
      if (matchedKey) {
        colLookup[field] = matchedKey
        break
      }
      // Fallback: partial match (case-insensitive includes)
      const partialKey = firstRowKeys.find(k => String(k || '').toLowerCase().includes(String(alias).toLowerCase()))
      if (partialKey && !colLookup[field]) {
        colLookup[field] = partialKey
      }
    }
  }

  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri]
    const fc = String(Object.values(row).find(v => String(v || '').trim() !== '') || '').trim().toUpperCase()
    if (/^TOTAL|^GRAND TOTAL|^SETTLEMENT REPORT SUMMARY|^RINGKASAN/i.test(fc)) break
    let os = 'valid'
    if (mapping.status && row[mapping.status] !== undefined) os = classifyOrderStatusNative(String(row[mapping.status]))
    if (os === 'cancelled') continue

    // === Pemindaian langsung kolom potongan pada setiap baris transaksi Tokopedia ===
    // Setiap kolom dengan nilai negatif dimasukkan langsung ke deductionBreakdownMap
    // menggunakan nama header asli dari file Excel, sehingga "Lainnya / Tidak
    // Teridentifikasi" hanya berisi selisih sisa jika ada (atau hilang sepenuhnya).
    const excludedFromDirectScan = new Set([
      colLookup.orderId, colLookup.productName, colLookup.sku, colLookup.quantity,
      colLookup.productPrice, colLookup.settlementAmount, colLookup.buyerShipping,
      colLookup.shippingFee, colLookup.status, colLookup.resi,
      colLookup.refund, colLookup.biayaOngkirRetur
    ].filter(Boolean))
    // Pemindaian langsung kolom potongan pada setiap baris transaksi Tokopedia.
    // Iterasi Object.keys(row) (nama header asli dari file Excel, kunci objek baris)
    // bukan parameter `headers` yang bisa berisi baris kop judul, sehingga setiap
    // kolom biaya/diskon/voucher/ongkir retur terurai dengan nama aslinya.
    const rowHeaders = Object.keys(row)
    for (const header of rowHeaders) {
      if (excludedFromDirectScan.has(header)) {
        // Tandai sudah diproses agar scanRowForDynamicCosts tidak ambil kembali
        // kolom ongkir kotor / total dana / refund / biaya ongkir retur yang
        // sudah ditangani secara terpisah (tidak muncul sebagai baris potongan).
        usedColsSet.add(header)
        continue
      }
      // Skip kolom non-biaya seperti tanggal/waktu (contoh: "Tanggal Transaksi")
      // yang tidak seharusnya muncul sebagai rincian potongan di UI.
      const hLower = String(header || '').toLowerCase()
      if (/tanggal|date|waktu|time/.test(hLower)) continue
      if (!shouldIncludeAsDeduction(header)) continue // blokir kolom non-biaya (tanggal, id, status, ongkir kotor, dll)
      const val = parseNumberUniversal(row[header])
      if (!val || val == 0) continue // lewati nol / non-nomor; ambil semua nilai potongan (positif atau negatif)
      const labelKey = String(header || '').toLowerCase()
      if (!deductionBreakdownMap[labelKey]) {
        deductionBreakdownMap[labelKey] = { label: header, amount: 0 }
      }
      deductionBreakdownMap[labelKey].amount += Math.abs(val)
      usedColsSet.add(header) // tandai sudah diproses agar scanRowForDynamicCosts tidak hitung ganda
    }

    const orderId = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    const normOid = normalizeOrderId(orderId)

    // === Kolom dari file Income/Settlement Tokopedia (bukan dari file Order) ===
    // 'Harga Awal Produk (IDR)' = gross amount per baris (sudah total, bukan satuan)
    // FALLBACK 1: coba colLookup.productPrice (alias standar Tokopedia)
    let grCol = colLookup.productPrice
    let grD = grCol !== undefined ? parseNumberUniversal(row[grCol]) : 0

    // FALLBACK 2: jika masih 0, scan semua kolom dengan kata kunci omzet/pengajuan
    if (!grD || grD <= 0) {
      for (const h of Object.keys(row)) {
        if (excludedFromDirectScan.has(h)) continue
        if (h === grCol) continue
        const hl = String(h || '').toLowerCase()
        if (
          /harga|price|jual|total|omzet|omset|gross|penjualan|sales|revenue|nilai|grand|subtotal|bayar|pembayaran|transaksi|amount|tagihan|nilai jual|harga jual|pendapatan/.test(hl)
        ) {
          const val = parseNumberUniversal(row[h]) || 0
          if (val > 0) {
            grD = val
            break
          }
        }
      }
    }

    // FALLBACK 3: jika masih 0, ambil kolom numerik pertama yang bukan metadata
    // dan bukan kolom potongan yang sudah di-excluded. Ini menangkap nama header
    // yang sangat tidak standar dari file Excel pelanggan.
    if (!grD || grD <= 0) {
      for (const h of Object.keys(row)) {
        if (excludedFromDirectScan.has(h)) continue
        if (h === grCol) continue
        const hl = String(h || '').toLowerCase()
        // Lewati kolom metadata identitas transaksi (bukan biaya/omzet)
        if (/^(order ?id|orderid|no ?pesanan|nomor pesanan|sku|product ?name|nama produk|quantity|qty|status|date|tanggal|time|waktu|tracking|resi|awb|invoice|no ?invoice|nomor invoice|transaction ?id|id transaksi|order ?number|no ?order)$/i.test(hl)) continue
        // Lewati kolom tanggal/waktu
        if (/tanggal|date|waktu|time/.test(hl)) continue
        const val = parseNumberUniversal(row[h]) || 0
        if (val > 0) {
          grD = val
          break
        }
      }
    }
    if (!grD || grD <= 0) grD = 0

    // 'Total Dana Diterima Penjual (IDR)' = settlement amount per baris
    // FALLBACK: gunakan parseNumberUniversal dan scan kolom alternatif jika colLookup.settlementAmount
    // belum cocok atau nilainya 0, agar settlement tidak jadi Rp 0 saat nama header file pelanggan
    // berbeda dari alias standar.
    let ssCol = colLookup.settlementAmount
    let ssD = ssCol !== undefined ? parseNumberUniversal(row[ssCol]) : 0

    // FALLBACK: jika settlementAmount belum cocok atau nilainya 0, coba scan kolom
    // dengan kata kunci dana/settlement/cair/penerimaan yang belum digunakan
    if (!ssD || ssD <= 0) {
      for (const h of Object.keys(row)) {
        if (excludedFromDirectScan.has(h)) continue
        if (h === ssCol) continue
        const hl = String(h || '').toLowerCase()
        if (
          /dana|cair|settlement|payout|terima|penerimaan|pendapatan|income|release|remit|saldo/.test(hl)
        ) {
          const val = parseNumberUniversal(row[h]) || 0
          if (val > 0) {
            ssD = val
            break
          }
        }
      }
    }

    // FALLBACK 3: jika masih 0, ambil kolom numerik terbesar yang bukan metadata
    // (untuk menangkap settlement yang nilainya besar)
    if (!ssD || ssD <= 0) {
      let maxVal = 0
      let maxCol = null
      for (const h of Object.keys(row)) {
        if (excludedFromDirectScan.has(h)) continue
        if (h === ssCol || h === grCol) continue
        const hl = String(h || '').toLowerCase()
        if (/^(order ?id|orderid|no ?pesanan|nomor pesanan|sku|product ?name|nama produk|quantity|qty|status|date|tanggal|time|waktu|tracking|resi|awb|invoice|no ?invoice|nomor invoice|transaction ?id|id transaksi|order ?number|no ?order)$/i.test(hl)) continue
        if (/tanggal|date|waktu|time/.test(hl)) continue
        const val = parseNumberUniversal(row[h]) || 0
        if (val > maxVal) {
          maxVal = val
          maxCol = h
        }
      }
      if (maxVal > 0) {
        ssD = maxVal
      }
    }
    if (!ssD || ssD <= 0) ssD = 0

    // === Ambil Nama Produk, SKU, Qty dari orderProductMap via Nomor Invoice ===
    // File Income/Settlement Tokopedia TIDAK memiliki kolom Nama Produk.
    // Semua diambil dari file Order (orderProductMap) berdasarkan kecocokan Nomor Invoice.
    let pn = '', sku = '', sq = 1
    const orderItems = getOrderItems(orderId)
    if (orderItems.length > 0) {
      const item = orderItems[0]
      pn = item.name || ''
      sku = item.sku || '-'
      sq = item.qty || 1
    }






    
    // === Selisih Ongkir: Ongkir Dibayar Pembeli (+) + Ongkir Diteruskan ke Kurir (-) ===
    // Gunakan nilai mentah bertanda (signed): ongkir dibayar pembeli positif, ongkir ke kurir negatif.
    // Jangan Math.abs() pada masing-masing kolom sebelum jumlah — hanya ambil abs dari hasil netto.
    const colOngkirPembeli = colLookup.buyerShipping
    const colOngkirKurir = colLookup.shippingFee
    let rawOngkirDibayarPembeli = 0, rawOngkirDiteruskanKeKurir = 0
    if (colOngkirPembeli !== undefined) rawOngkirDibayarPembeli = parseNumberUniversal(row[colOngkirPembeli])
    if (colOngkirKurir !== undefined) rawOngkirDiteruskanKeKurir = parseNumberUniversal(row[colOngkirKurir])
    const netShipping = rawOngkirDibayarPembeli + rawOngkirDiteruskanKeKurir
    const colReturVal = colLookup.biayaOngkirRetur !== undefined ? parseNumberUniversal(row[colLookup.biayaOngkirRetur]) : 0

    // === Baris Retur / Pengembalian Dana ===
    if (os === 'returned' || colReturVal !== 0) {
      // Total Dana Bersih Cair menyertakan baris retur (nilai bisa negatif)
      totalSettlement = D_ADD(totalSettlement, ssD)
      totalUnitsReturned += sq

      // Tarik Nama Produk, SKU, dan Harga Awal Produk asli dari orderProductMap via Nomor Invoice
      let returPn = pn, returSku = sku, returPrice = 0
      if (orderItems.length > 0) {
        const match = sku && sku !== '-' ? orderItems.find(i => i.sku && i.sku === sku) : orderItems[0]
        if (match) {
          returPn = match.name || pn
          if (!returSku || returSku === '-') returSku = match.sku
          // Harga Awal Produk asli = orderAmount / qty dari file Order
          if (match.orderAmount && match.qty) returPrice = match.orderAmount / match.qty
        }
      }

      const returBiayaOngkir = Math.abs(colReturVal)
      totalRefundCosts = D_ADD(totalRefundCosts, new Decimal(returBiayaOngkir))
      // Catat Biaya Hangus Akibat Retur ke deductionBreakdownMap agar Total Potongan Marketplace
      // tetap 100% cocok dengan kartu Saldo Terverifikasi
      if (returBiayaOngkir > 0) {
        const key = 'biaya hangus akibat retur'
        if (!deductionBreakdownMap[key]) {
          deductionBreakdownMap[key] = { label: 'Biaya Hangus Akibat Retur', amount: 0 }
        }
        deductionBreakdownMap[key].amount += returBiayaOngkir
      }

      returnedOrders.push({
        orderId,
        productName: returPn,
        sku: returSku,
        quantity: sq,
        refundAmount: returBiayaOngkir,
        returnCost: returBiayaOngkir,
        status: 'returned',
        productPrice: returPrice,
        originalProductPrice: returPrice
      })




      continue
    }
    // === Baris Order Selesai (valid) ===
    totalUnitsSuccess += sq; totalOrders += 1

    // Total Omzet Kotor dari 'Harga Awal Produk (IDR)' (sudah total per baris)
    totalGross = D_ADD(totalGross, grD)
    // Total Dana Bersih Cair dari 'Total Dana Diterima Penjual (IDR)'
    totalSettlement = D_ADD(totalSettlement, ssD)

    const pk = orderId ? `order::${normOid}::ROW::${ri}::${sku ? `SKU::${sku}` : 'NOSKU'}` : `row::${ri}`
    if (!products[pk]) products[pk] = { id: pk, name: pn, sku, orders: 0, unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0, grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0, marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0, hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal', recommendedPrice: 0, originalColumns: {}, uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: originalIndexCounter++ }
    const p = products[pk]
    p.orderId = orderId; p.orders += 1
    if (orderId) p.uniqueOrders.add(orderId)

    p.unitsSold += sq; p.grossRevenue = D_TO_NUM(D_ADD(new Decimal(p.grossRevenue || 0), grD)); p.unitsSoldSuccess += sq
    p.settlementAmountSuccess = D_TO_NUM(D_ADD(new Decimal(p.settlementAmountSuccess || 0), ssD)); p.settlementAmount = D_TO_NUM(D_ADD(new Decimal(p.settlementAmount || 0), ssD))



    // Selisih Ongkir: hanya jika netShipping < 0 (ongkir kurir lebih mahal dari ongkir pembeli) maka beban penjual
    if (netShipping < 0) {
      const diffAbs = Math.abs(netShipping)
      shippingDifferenceTotal = D_ADD(shippingDifferenceTotal, new Decimal(diffAbs))

      // Tarik Nama Produk & SKU dari orderProductMap via Nomor Invoice
      let diffPn = pn, diffSku = sku
      if (orderItems.length > 0) {
        const match = sku && sku !== '-' ? orderItems.find(i => i.sku && i.sku === sku) : orderItems[0]
        if (match) { diffPn = match.name || pn; if (!diffSku || diffSku === '-') diffSku = match.sku }
      }

      const diffItem = {
        orderId: orderId || '-',
        product: diffPn || '-',
        sku: diffSku || '-',
        resi: '-',
        difference: diffAbs,
        shippingDiffSource: 'Selisih Ongkir',
        type: 'shipping_difference'
      }
      const existingIdx = shippingDifferenceItems.findIndex(
        (i) => i.orderId === orderId && i.product === diffPn && i.difference === diffAbs
      )
      if (existingIdx === -1) {
        shippingDifferenceItems.push(diffItem)
        claims.push(diffItem)
      }

      const key = 'selisih ongkir'
      if (!deductionBreakdownMap[key]) deductionBreakdownMap[key] = { label: 'Selisih Ongkir', amount: 0 }
      deductionBreakdownMap[key].amount += diffAbs
    }

    scanRowForDynamicCosts(row, Object.keys(row), deductionBreakdownMap, usedColsSet)
  }
  let tsd = new Decimal(0); const soids = new Set()
  for (const p of Object.values(products)) { if (p.orderId && !soids.has(p.orderId)) { soids.add(p.orderId); tsd = D_ADD(tsd, new Decimal(p.settlementAmount || 0)) } else if (!p.orderId) tsd = D_ADD(tsd, new Decimal(p.settlementAmount || 0)) }
  const productList = Object.values(products).map(p => normalizeProduct(p, hppInputs, p.originalIndex, packingCostPerProduct))
  const totalGrossNum = D_TO_NUM(totalGross), totalSettlementNum = D_TO_NUM(totalSettlement)
  const totalRefundCostsNum = D_TO_NUM(totalRefundCosts)
  const shippingDifferenceTotalNum = D_TO_NUM(shippingDifferenceTotal)
  const totalGrossDeductionVal = Math.max(0, Math.round(totalGrossNum - totalSettlementNum))
  // Rekonsiliasi akhir: alokasikan sisa selisih ke 'Lainnya / Tidak Teridentifikasi' jika ada
  const excludedHeaders = []
  if (colLookup.buyerShipping) excludedHeaders.push(colLookup.buyerShipping)
  if (colLookup.shippingFee) excludedHeaders.push(colLookup.shippingFee)
  if (colLookup.settlementAmount) excludedHeaders.push(colLookup.settlementAmount)
  reconcileDeductionBreakdown(deductionBreakdownMap, totalGrossDeductionVal, rows, headers && headers.length > 0 ? headers : Object.keys(rows[0] || {}), totalGrossNum, totalSettlementNum, excludedHeaders)
  const summary = { totalGross: totalGrossNum, rawFileSettlementTotal: totalSettlementNum, totalGrossDeduction: totalGrossDeductionVal, settlementAmount: totalSettlementNum, totalHpp: productList.reduce((a, p) => a + p.hppTotal, 0), totalPacking: productList.reduce((a, p) => a + p.totalPackingProduk, 0), totalAdCost: adCost || 0, totalRefundCosts: totalRefundCostsNum, shippingDifferenceTotal: shippingDifferenceTotalNum, shippingDifferenceItems: shippingDifferenceItems, claimAmount: 0, totalUnitsSuccess, totalUnitsReturned, totalOrders, returnedOrders: returnedOrders || [], deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0) }
  return nativeOutput(summary, productList, returnedOrders, claims, summary.deductionBreakdown, detectedColumns, hasOrderIdColumn)
}

/**
 * Jalur Khusus Tokopedia Hybrid (v12.6-tokopedia-hybrid)
 * File Laporan Keuangan Tokopedia berbentuk hybrid: memiliki kolom "Jenis Transaksi"
 * dan "Nominal (IDR)" sekaligus kolom rincian biaya menyamping.
 */
function nativeParseTokopediaHybrid(rows, mapping, headers, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, orderProductMap = {}) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return nativeOutput(
      { totalGross: 0, totalGrossDeduction: 0, settlementAmount: 0, totalHpp: 0, totalPacking: 0, totalAdCost: adCost || 0, totalRefundCosts: 0, shippingDifferenceTotal: 0, claimAmount: 0, totalUnitsSuccess: 0, totalUnitsReturned: 0, totalOrders: 0, returnedOrders: [], deductionBreakdown: [] },
      [], [], [], [], [], true
    )
  }
  const D = (v) => (v === null || v === undefined || v === '') ? new Decimal(0) : new Decimal(v)
  const D_ADD = (a, b) => a.plus(b)
  const D_SUB = (a, b) => a.minus(b)
  const D_MUL = (a, b) => a.times(b)
  const D_DIV = (a, b) => b.equals(0) ? new Decimal(0) : a.dividedBy(b)
  const D_TO_NUM = (a) => a.toNumber()
  const products = {}, claims = [], returnedOrders = [], deductionBreakdownMap = {}, shippingDifferenceItems = []
  let totalGross = new Decimal(0), totalSettlement = new Decimal(0), totalRefundCosts = new Decimal(0)
  let totalUnitsSuccess = 0, totalUnitsReturned = 0, totalOrders = 0, shippingDifferenceTotal = new Decimal(0)
  const usedColsSet = new Set()
  const processedOrderIds = new Set()
  const processedDiskonOrderIds = new Set()
  const detectedColumns = [], hasOrderIdColumn = !!mapping.orderId
  let originalIndexCounter = 0
  const orderProductMapObj = (orderProductMap && typeof orderProductMap === 'object' && !Array.isArray(orderProductMap) && !(orderProductMap instanceof Map)) ? orderProductMap : {}
  const orderProductMapInst = (orderProductMap instanceof Map) ? orderProductMap : null
  const getOrderItems = (oid) => {
    if (!oid) return []
    const norm = normalizeOrderId(oid)
    if (orderProductMapInst) return orderProductMapInst.get(norm) || []
    if (orderProductMapObj[norm]) return orderProductMapObj[norm]
    if (orderProductMapObj[oid]) return orderProductMapObj[oid]
    return []
  }
  const firstRowKeys = rows.length > 0 ? Object.keys(rows[0] || {}) : []
  let colJenisTransaksi, colNomorInvoice, colNominalIDR
  for (const h of firstRowKeys) {
    const hl = String(h || '').toLowerCase().trim()
    if (!colJenisTransaksi && hl.includes('jenis transaksi')) colJenisTransaksi = h
    if (!colNomorInvoice && (hl.includes('nomor invoice') || hl.includes('no invoice') || hl.includes('invoice'))) colNomorInvoice = h
    if (!colNominalIDR && hl.includes('nominal') && hl.includes('idr')) colNominalIDR = h
  }
  const metaCols = new Set([colJenisTransaksi, colNomorInvoice, colNominalIDR].filter(Boolean))

  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri]
    const fc = String(Object.values(row).find(v => String(v || '').trim() !== '') || '').trim().toUpperCase()
    if (/^TOTAL|^GRAND TOTAL|^SETTLEMENT REPORT SUMMARY|^RINGKASAN/i.test(fc)) break
    const jenisTransaksi = colJenisTransaksi ? String(row[colJenisTransaksi] || '').trim() : ''
    const jenisLower = jenisTransaksi.toLowerCase()
    const orderId = colNomorInvoice ? String(row[colNomorInvoice] || '').trim() : ''
    const nominalVal = colNominalIDR ? parseNumberUniversal(row[colNominalIDR]) : 0
    // === Pecahan Potongan Bersih (hanya kolom biaya reguler whitelist, tanpa Ongkir Kotor & tanpa duplikasi Selisih Ongkir) ===
    // Hanya kolom biaya reguler yang bernilai negatif dimasukkan ke deductionBreakdown menggunakan nama kolom aslinya.
    // JANGAN masukkan "Ongkir Aktual Kurir (IDR)" maupun "Ongkir Dibayar Pembeli (IDR)" ke deductionBreakdown.
    // JANGAN menjumlahkan kolom "Selisih Ongkir (IDR)" ke biaya reguler agar tidak dobel.
    const TOKOPEDIA_HYBRID_REGULAR_COST_KEYWORDS = [
      'biaya layanan', 'biaya bebas ongkir', 'potongan kupon toko',
      'biaya layanan cod', 'komisi afiliasi'
    ]
    const TOKOPEDIA_HYBRID_EXCLUDE_COST_KEYWORDS = [
      'ongkir aktual kurir', 'ongkir dibayar pembeli', 'selisih ongkir'
    ]
    // Total potongan pada baris ini (digunakan untuk alokasi proporsional multi-SKU)
    let rowDeductions = 0
    const rowHeaders = Object.keys(row)
    for (const header of rowHeaders) {
      if (metaCols.has(header)) continue
      const hl = String(header || '').toLowerCase()
      if (/tanggal|date|waktu|time/.test(hl)) continue
      // Exclude shipping-related columns that must NOT be in deductionBreakdown
      let isExcluded = false
      for (const ek of TOKOPEDIA_HYBRID_EXCLUDE_COST_KEYWORDS) {
        if (hl.includes(ek) && hl.includes('idr')) { isExcluded = true; break }
      }
      if (isExcluded) continue
      // Only whitelisted regular cost columns (must contain both keyword and 'idr')
      let isRegularCost = false
      for (const ck of TOKOPEDIA_HYBRID_REGULAR_COST_KEYWORDS) {
        if (hl.includes(ck) && hl.includes('idr')) { isRegularCost = true; break }
      }
      if (!isRegularCost) continue
      const val = parseNumberUniversal(row[header])
      if (!val || val == 0) continue
      if (val >= 0) continue // hanya kolom yang bernilai negatif
      const labelKey = String(header || '').toLowerCase()
      if (!deductionBreakdownMap[labelKey]) {
        deductionBreakdownMap[labelKey] = { label: header, amount: 0 }
      }
      deductionBreakdownMap[labelKey].amount += Math.abs(val)
      rowDeductions += Math.abs(val)
      usedColsSet.add(header)
    }
    const orderItems = getOrderItems(orderId)
    if (jenisLower.includes('penjualan')) {
      // Hitung total pesanan unik (hindari double-count pada baris multi-SKU)
      if (orderId && !processedOrderIds.has(orderId)) {
        processedOrderIds.add(orderId)
        totalOrders += 1
      }
      // Akumulasi Diskon Produk dari file Order (hanya sekali per order unik)
      if (orderId && !processedDiskonOrderIds.has(orderId)) {
        processedDiskonOrderIds.add(orderId)
        let orderDiskonTotal = 0
        for (const item of orderItems) {
          orderDiskonTotal += (item.diskonProduk || 0) * (item.qty || 1)
        }
        if (orderDiskonTotal > 0) {
          const diskonKey = 'diskon produk penjual'
          if (!deductionBreakdownMap[diskonKey]) {
            deductionBreakdownMap[diskonKey] = { label: 'Diskon Produk Penjual', amount: 0 }
          }
          deductionBreakdownMap[diskonKey].amount += orderDiskonTotal
          rowDeductions += orderDiskonTotal
        }
      }
      let rowGross = 0
      let rowUnits = 0
      if (orderItems.length > 0) {
        // Hitung total bruto pesanan untuk bobot proporsional multi-SKU
        // orderAmount dari file Order sudah = harga satuan per 1 pcs (bukan dibagi qty)
        let totalOrderGross = 0
        for (const item of orderItems) {
          const itemQty = item.qty || 1
          // Harga Jual per pcs = orderAmount (sudah per 1 pcs, jangan dibagi kuantitas)
          const unitPrice = item.orderAmount || 0
          const itemGross = unitPrice * itemQty
          totalOrderGross += itemGross
          rowUnits += itemQty
        }
        rowGross = totalOrderGross
        totalUnitsSuccess += rowUnits
      } else {
        rowGross = nominalVal
        totalUnitsSuccess += 1
      }
      totalGross = D_ADD(totalGross, new Decimal(rowGross))
      totalSettlement = D_ADD(totalSettlement, new Decimal(nominalVal))
      // Buat entri produk per SKU dengan alokasi proporsional (jangan kasih dana cair penuh ke tiap SKU)
      if (orderItems.length > 0) {
        // Hitung total bruto untuk bobot proporsional
        // orderAmount sudah = harga satuan per 1 pcs, jangan dibagi qty
        let totalOrderGross = 0
        for (const item of orderItems) {
          const itemQty = item.qty || 1
          const unitPrice = item.orderAmount || 0
          totalOrderGross += unitPrice * itemQty
        }
        for (const item of orderItems) {
          const itemSku = item.sku || '-'
          const itemPn = item.name || ''
          const itemSq = item.qty || 1
          // Harga Jual per pcs = orderAmount (sudah per 1 pcs, jangan dibagi kuantitas)
          const unitPrice = item.orderAmount || 0
          const itemGross = unitPrice * itemSq
          // Bobot proporsional SKU ini terhadap total invoice
          let weight = new Decimal(1)
          if (totalOrderGross > 0) {
            weight = new Decimal(itemGross).dividedBy(new Decimal(totalOrderGross))
          }
          // Alokasi dana cair secara proporsional (bukan penuh ke setiap SKU)
          const itemSettlement = D_TO_NUM(D_MUL(new Decimal(nominalVal), weight))
          // Alokasi potongan secara proporsional per SKU
          const itemDeduction = D_TO_NUM(D_MUL(new Decimal(rowDeductions), weight))
          const itemPk = orderId ? `order::${normalizeOrderId(orderId)}::ROW::${ri}::SKU::${itemSku}` : `row::${ri}::SKU::${itemSku}`
          if (!products[itemPk]) {
            products[itemPk] = { id: itemPk, name: itemPn, sku: itemSku, orders: 0, unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0, grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0, marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0, hpp: hppInputs[itemPk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal', recommendedPrice: 0, originalColumns: {}, uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: originalIndexCounter++, deductionAmount: 0 }
          }
          const p = products[itemPk]
          p.orderId = orderId; p.orders += 1
          if (orderId) p.uniqueOrders.add(orderId)
          p.unitsSold += itemSq
          p.grossRevenue = D_TO_NUM(D_ADD(new Decimal(p.grossRevenue || 0), new Decimal(itemGross)))
          p.unitsSoldSuccess += itemSq
          p.settlementAmountSuccess = D_TO_NUM(D_ADD(new Decimal(p.settlementAmountSuccess || 0), new Decimal(itemSettlement)))
          p.settlementAmount = D_TO_NUM(D_ADD(new Decimal(p.settlementAmount || 0), new Decimal(itemSettlement)))
          p.deductionAmount = D_TO_NUM(D_ADD(new Decimal(p.deductionAmount || 0), new Decimal(itemDeduction)))
          // Masukkan alokasi proporsional ke marketplaceFees agar normalisasi produk menangkapnya
          p.marketplaceFees = D_TO_NUM(D_ADD(new Decimal(p.marketplaceFees || 0), new Decimal(itemDeduction)))
        }
      } else {
        let pn = '', sku = '', sq = 1
        if (orderItems.length > 0) {
          const item = orderItems[0]
          pn = item.name || ''
          sku = item.sku || '-'
          sq = item.qty || 1
        }
        const pk = orderId ? `order::${normalizeOrderId(orderId)}::ROW::${ri}::${sku ? `SKU::${sku}` : 'NOSKU'}` : `row::${ri}`
        if (!products[pk]) {
          products[pk] = { id: pk, name: pn, sku, orders: 0, unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0, grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0, marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0, hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal', recommendedPrice: 0, originalColumns: {}, uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: originalIndexCounter++, deductionAmount: 0 }
        }
        const p = products[pk]
        p.orderId = orderId; p.orders += 1
        if (orderId) p.uniqueOrders.add(orderId)
        p.unitsSold += sq
        p.grossRevenue = D_TO_NUM(D_ADD(new Decimal(p.grossRevenue || 0), new Decimal(rowGross)))
        p.unitsSoldSuccess += sq
        p.settlementAmountSuccess = D_TO_NUM(D_ADD(new Decimal(p.settlementAmountSuccess || 0), new Decimal(nominalVal)))
        p.settlementAmount = D_TO_NUM(D_ADD(new Decimal(p.settlementAmount || 0), new Decimal(nominalVal)))
        p.deductionAmount = D_TO_NUM(D_ADD(new Decimal(p.deductionAmount || 0), new Decimal(rowDeductions)))
        p.marketplaceFees = D_TO_NUM(D_ADD(new Decimal(p.marketplaceFees || 0), new Decimal(rowDeductions)))
      }
    } else if (jenisLower.includes('penyesuaian ongkir') || jenisLower.includes('selisih ongkir')) {
      const absVal = Math.abs(nominalVal)
      totalSettlement = D_ADD(totalSettlement, new Decimal(nominalVal))
      const shippingKey = 'selisih ongkir'
      if (!deductionBreakdownMap[shippingKey]) {
        deductionBreakdownMap[shippingKey] = { label: 'Selisih Ongkir', amount: 0 }
      }
      deductionBreakdownMap[shippingKey].amount += absVal
      shippingDifferenceTotal = D_ADD(shippingDifferenceTotal, new Decimal(absVal))
      // Tarik SKU & Nama Produk dari orderProductMap via Nomor Invoice (iterasi semua item)
      let diffPn = '', diffSku = ''
      if (orderItems.length > 0) {
        const item = orderItems[0]
        diffPn = item.name || ''
        diffSku = item.sku || '-'
      }
      const diffItem = {
        orderId: orderId || '-',
        product: diffPn || '-',
        sku: diffSku || '-',
        resi: '-',
        difference: absVal,
        shippingDiffSource: 'Selisih Ongkir',
        type: 'shipping_difference'
      }
      const existingIdx = shippingDifferenceItems.findIndex(
        (i) => i.orderId === orderId && i.product === diffPn && i.difference === absVal
      )
      if (existingIdx === -1) {
        shippingDifferenceItems.push(diffItem)
        claims.push(diffItem)
      }
    } else if (jenisLower.includes('klaim ongkir retur') || jenisLower.includes('retur') || jenisLower.includes('retour')) {
      const absVal = Math.abs(nominalVal)
      totalSettlement = D_ADD(totalSettlement, new Decimal(nominalVal))
      totalRefundCosts = D_ADD(totalRefundCosts, new Decimal(absVal))
      totalUnitsReturned += 1
      const returKey = 'biaya hangus akibat retur'
      if (!deductionBreakdownMap[returKey]) {
        deductionBreakdownMap[returKey] = { label: 'Biaya Hangus Akibat Retur', amount: 0 }
      }
      deductionBreakdownMap[returKey].amount += absVal
      // Tarik SKU, Nama Produk, & Harga Produk dari orderProductMap via Nomor Invoice (iterasi semua item)
      let returPn = '', returSku = '', returPrice = 0
      if (orderItems.length > 0) {
        // Coba cocokkan SKU jika ada, otherwise gunakan item pertama
        const matchedItem = orderItems.find(i => i.sku && i.sku !== '-') || orderItems[0]
        if (matchedItem) {
          returPn = matchedItem.name || ''
          returSku = matchedItem.sku || '-'
          if (matchedItem.orderAmount && matchedItem.qty) returPrice = matchedItem.orderAmount / matchedItem.qty
          else if (matchedItem.skuUnitOriginalPrice) returPrice = matchedItem.skuUnitOriginalPrice
        }
      }
      returnedOrders.push({
        orderId,
        productName: returPn || '-',
        sku: returSku || '-',
        quantity: 1,
        refundAmount: absVal,
        returnCost: absVal,
        status: 'returned',
        productPrice: returPrice,
        originalProductPrice: returPrice
      })
    } else {
      totalSettlement = D_ADD(totalSettlement, new Decimal(nominalVal))
    }
  }
  // === Rekonsiliasi Akhir: Pastikan jumlah deductionBreakdown 100% sama dengan Total Potongan Marketplace ===
  // Hitung selisih antara (Total Omzet Kotor - Total Dana Bersih Cair) dan jumlah semua pos biaya yang sudah terpetakan.
  // Apabila masih terdapat selisih biaya transaksi/pembayaran tersirat, catat secara eksplisit ke "Biaya Transaksi & Pembayaran"
  // sehingga tidak pernah memunculkan baris fallback "Lainnya / Tidak Teridentifikasi".
  const totalDeductionObligation = D_SUB(totalGross, new Decimal(totalSettlement))
  let totalMappedDeductions = new Decimal(0)
  for (const d of Object.values(deductionBreakdownMap)) {
    totalMappedDeductions = D_ADD(totalMappedDeductions, new Decimal(d.amount || 0))
  }
  const remainingDiff = D_SUB(totalDeductionObligation, totalMappedDeductions)
  if (remainingDiff.greaterThan(0)) {
    const transaksiKey = 'biaya transaksi & pembayaran'
    if (!deductionBreakdownMap[transaksiKey]) {
      deductionBreakdownMap[transaksiKey] = { label: 'Biaya Transaksi & Pembayaran', amount: 0 }
    }
    deductionBreakdownMap[transaksiKey].amount += D_TO_NUM(remainingDiff)
  }

  const productList = Object.values(products).map(p => normalizeProduct(p, hppInputs, p.originalIndex, packingCostPerProduct))
  const totalGrossNum = D_TO_NUM(totalGross)
  const totalSettlementNum = D_TO_NUM(totalSettlement)
  const totalRefundCostsNum = D_TO_NUM(totalRefundCosts)
  const shippingDifferenceTotalNum = D_TO_NUM(shippingDifferenceTotal)
  const totalGrossDeductionVal = Math.max(0, Math.round(totalGrossNum - totalSettlementNum))
  const summary = {
    totalGross: totalGrossNum,
    rawFileSettlementTotal: totalSettlementNum,
    totalGrossDeduction: totalGrossDeductionVal,
    settlementAmount: totalSettlementNum,
    totalHpp: productList.reduce((a, p) => a + p.hppTotal, 0),
    totalPacking: productList.reduce((a, p) => a + p.totalPackingProduk, 0),
    totalAdCost: adCost || 0,
    totalRefundCosts: totalRefundCostsNum,
    shippingDifferenceTotal: shippingDifferenceTotalNum,
    shippingDifferenceItems: shippingDifferenceItems,
    claimAmount: 0,
    totalUnitsSuccess,
    totalUnitsReturned,
    totalOrders,
    returnedOrders: returnedOrders || [],
    deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0)
  }
  const result = nativeOutput(summary, productList, returnedOrders, claims, summary.deductionBreakdown, detectedColumns, hasOrderIdColumn)
  result._tokopediaHybrid = true
  return result
}

function nativeParseBukalapak(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost) {
  const products = {}, claims = [], returnedOrders = [], shippingDifferenceItems = [], deductionBreakdownMap = {}
  let totalGross = 0, totalSettlement = 0, totalRefundCosts = 0, totalUnitsSuccess = 0, totalUnitsReturned = 0, totalOrders = 0, shippingDifferenceTotal = 0
  const usedColsSet = new Set()
  ['potonganKomisi','biayaLayanan','biayaAdmin'].forEach(k => { deductionBreakdownMap[k] = { label: k, amount: 0 } })
  const detectedColumns = [], hasOrderIdColumn = !!mapping.orderId
  const orderProductCounts = {}
  let originalIndexCounter = 0
  for (const row of rows) {
    const oid = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    if (oid && hasOrderIdColumn) { if (!orderProductCounts[oid]) orderProductCounts[oid] = new Set(); const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''; if (pn) orderProductCounts[oid].add(pn.toLowerCase()) }
  }
  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri]
    const fc = String(Object.values(row).find(v => String(v || '').trim() !== '') || '').trim().toUpperCase()
    if (/^TOTAL|^GRAND TOTAL|^SETTLEMENT REPORT SUMMARY|^RINGKASAN/i.test(fc)) break
    let os = 'valid'
    if (mapping.status && row[mapping.status] !== undefined) os = classifyOrderStatusNative(String(row[mapping.status]))
    if (os === 'cancelled') continue
    const orderId = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''
    const sku = mapping.sku && row[mapping.sku] !== undefined ? String(row[mapping.sku]).trim() : ''
    const sq = parseNumberUniversal(mapping.quantity && row[mapping.quantity] !== undefined ? row[mapping.quantity] : 1) || 1
    let refund = 0
    if (mapping.refund && row[mapping.refund] !== undefined) refund = parseNumberUniversal(row[mapping.refund])
    if (os === 'returned' || refund > 0) {
      totalUnitsReturned += sq; totalRefundCosts += refund
      if (orderId) returnedOrders.push({ orderId, productName: pn, sku, quantity: sq, refundAmount: refund, status: 'returned' })
      continue
    }
    let gr = 0
    if (mapping.productPrice && row[mapping.productPrice] !== undefined) gr = parseNumberUniversal(row[mapping.productPrice])
      if (gr <= 0) gr = 0
    let ss = 0
    if (mapping.settlementAmount && row[mapping.settlementAmount] !== undefined) ss = parseNumberUniversal(row[mapping.settlementAmount])
    let potonganKomisi = 0
    if (row['Potongan Komisi'] !== undefined) potonganKomisi = parseNumberUniversal(row['Potongan Komisi'])
    let biayaLayanan = 0
    if (row['Biaya Layanan'] !== undefined) biayaLayanan = parseNumberUniversal(row['Biaya Layanan'])
    let biayaAdmin = 0
    if (row['Biaya Admin'] !== undefined) biayaAdmin = parseNumberUniversal(row['Biaya Admin'])
    totalUnitsSuccess += sq; totalOrders += 1
    const pk = (pn || 'produk-tanpa-nama').toLowerCase().replace(/\s+/g, ' ').trim()
    if (!products[pk]) products[pk] = { id: pk, name: pn, sku, orders: 0, unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0, grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0, marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0, hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal', recommendedPrice: 0, originalColumns: {}, uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: originalIndexCounter++ }
    const p = products[pk]
    p.orderId = orderId; p.orders += 1
    if (orderId) p.uniqueOrders.add(orderId)
    const isBukalapakPriceTotal = mapping.productPrice ? isRowTotalPriceColumn(mapping.productPrice) : false
    const bukalapakRowGross = isBukalapakPriceTotal ? gr : gr * sq
    p.unitsSold += sq; p.grossRevenue += bukalapakRowGross; p.unitsSoldSuccess += sq
    p.settlementAmountSuccess += ss; p.settlementAmount += ss
    p.marketplaceFees += potonganKomisi + biayaLayanan + biayaAdmin; p.refunds += refund
    totalGross += bukalapakRowGross; totalSettlement += ss
    // Track known columns as processed
    if (row['Potongan Komisi']) usedColsSet.add('Potongan Komisi')
    if (row['Biaya Layanan']) usedColsSet.add('Biaya Layanan')
    if (row['Biaya Admin']) usedColsSet.add('Biaya Admin')
    if (mapping.refund && row[mapping.refund] !== undefined) usedColsSet.add(mapping.refund)

    deductionBreakdownMap['potonganKomisi'].amount += potonganKomisi
    deductionBreakdownMap['biayaLayanan'].amount += biayaLayanan
    deductionBreakdownMap['biayaAdmin'].amount += biayaAdmin

    // Pemindaian dinamis semua kolom biaya di baris ini (universal)
    scanRowForDynamicCosts(row, Object.keys(row), deductionBreakdownMap, usedColsSet)

    // Ekstraksi langsung kolom biaya yang dipetakan manual (otherFee, shippingFee, dll.)
    const manualFeeKeysBuka = [
      'otherFee', 'shippingFee', 'platformCommission', 'voucher',
      'discount', 'adsFee', 'tax', 'refund', 'shippingDifference'
    ]
    for (const mapKey of manualFeeKeysBuka) {
      const colName = mapping[mapKey]
      if (!colName || usedColsSet.has(colName)) continue
      if (row[colName] === undefined) continue
      const val = parseNumberUniversal(row[colName])
      if (val === 0) continue
      const label = colName
      if (!deductionBreakdownMap[label]) {
        deductionBreakdownMap[label] = { label, amount: 0 }
      }
      deductionBreakdownMap[label].amount += Math.abs(val)
      usedColsSet.add(colName)

      if (mapKey === 'shippingDifference') {
        shippingDifferenceTotal += Math.abs(val)
        shippingDifferenceItems.push({
          orderId: orderId || '-',
          product: pn || '-',
          sku: sku || '-',
          difference: Math.abs(val),
          shippingDiffSource: label,
          type: 'shipping_difference'
        })
      }
    }
  }
  let tsd = 0; const soids = new Set()
  for (const p of Object.values(products)) { if (p.orderId && !soids.has(p.orderId)) { soids.add(p.orderId); tsd += p.settlementAmount } else if (!p.orderId) tsd += p.settlementAmount }
  const productList = Object.values(products).map(p => normalizeProduct(p, hppInputs, p.originalIndex, packingCostPerProduct))
  const totalGrossDeductionVal = Math.round(Object.values(deductionBreakdownMap).reduce((acc, d) => acc + Math.abs(d.amount || 0), 0))
  // Rekonsiliasi akhir: alokasikan sisa selisih ke 'Lainnya / Tidak Teridentifikasi' jika ada
  reconcileDeductionBreakdown(deductionBreakdownMap, totalGrossDeductionVal, rows)
  const summary = { totalGross, rawFileSettlementTotal: totalSettlement, totalGrossDeduction: totalGrossDeductionVal, settlementAmount: tsd, totalHpp: productList.reduce((a, p) => a + p.hppTotal, 0), totalPacking: productList.reduce((a, p) => a + p.totalPackingProduk, 0), totalAdCost: adCost || 0, totalRefundCosts: totalRefundCosts, shippingDifferenceTotal: shippingDifferenceTotal, shippingDifferenceItems: shippingDifferenceItems, claimAmount: 0, totalUnitsSuccess, totalUnitsReturned, totalOrders, returnedOrders: returnedOrders || [], deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0) }
  return nativeOutput(summary, productList, returnedOrders, claims, summary.deductionBreakdown, detectedColumns, hasOrderIdColumn)
}

function nativeParseLazada(rows, mapping, hppInputs = {}, targetProfit, packingCost, packingCostPerProduct = {}, adCost) {
  let totalGross = 0, totalSettlement = 0, totalRefundCosts = 0, totalUnitsSuccess = 0, totalUnitsReturned = 0, totalOrders = 0, shippingDifferenceTotal = 0, returnedSettlementTotal = 0, claimSettlementTotal = 0, logisticsClaimTotal = 0;
  let products = {}, claims = [], returnedOrders = [], deductionBreakdownMap = {}, shippingDifferenceItems = [], logisticsClaimItems = []
  const lazadaDeductionKeys = [
    { key: 'commissionFee', label: 'Commission Fee' },
    { key: 'paymentFee', label: 'Payment Fee' },
    { key: 'shippingFee', label: 'Shipping Fee Charged by Logistics' },
    { key: 'promoVoucherFee', label: 'Promotional Charges Vouchers' },
    { key: 'promoFlexiFee', label: 'Promotional Charges Flexi Combo' },
    { key: 'lazCoinsFee', label: 'Program Fee LazCoins / Cashback' },
    { key: 'affiliateFee', label: 'Sponsored Affiliates Commission' },
    { key: 'vatFee', label: 'VAT / PPN Fee' },
    { key: 'freeShippingFee', label: 'Program Fee Free Shipping Max' },
    { key: 'shippingDifference', label: 'Selisih Ongkos Kirim' }
  ]
  for (const k of lazadaDeductionKeys) { deductionBreakdownMap[k.key] = { label: k.label, amount: 0 } }
  const detectedColumns = [], hasOrderIdColumn = !!mapping.orderId
  const orderGroups = {}
  for (let ri = 0; ri < rows.length; ri++) {
    const usedColsSet = new Set()
    const row = rows[ri]
    const fc = String(Object.values(row).find(v => String(v || '').trim() !== '') || '').trim().toUpperCase()
    if (/^TOTAL|^GRAND TOTAL|^SETTLEMENT REPORT SUMMARY|^RINGKASAN/i.test(fc)) break
    let os = 'valid'
    if (mapping.status && row[mapping.status] !== undefined) os = classifyOrderStatusNative(String(row[mapping.status]))
    if (os === 'cancelled') continue
    const orderId = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''
    const sku = mapping.sku && row[mapping.sku] !== undefined ? String(row[mapping.sku]).trim() : ''
    const sq = parseNumberUniversal(mapping.quantity && row[mapping.quantity] !== undefined ? row[mapping.quantity] : 1) || 1
    let refund = 0
    if (mapping.refund && row[mapping.refund] !== undefined) refund = parseNumberUniversal(row[mapping.refund])
    let returnShippingFee = 0
    if (row['Return Shipping Fee'] !== undefined) returnShippingFee = parseNumberUniversal(row['Return Shipping Fee'])
    const claimCredit = row['Lost / Damaged Claim Credit'] !== undefined ? parseNumberUniversal(row['Lost / Damaged Claim Credit']) : 0
    const totalPayout = mapping.settlementAmount && row[mapping.settlementAmount] !== undefined ? parseNumberUniversal(row[mapping.settlementAmount]) : 0
    if (os === 'returned' || refund > 0 || returnShippingFee !== 0) {
      totalUnitsReturned += sq
      if (totalPayout < 0) {
        // totalPayout negatif sudah mencakup dampak retur penuh, hitung sekali saja
        totalRefundCosts += Math.abs(totalPayout)
        returnedSettlementTotal += totalPayout
      } else {
        totalRefundCosts += Math.abs(returnShippingFee || refund)
      }
      if (orderId) returnedOrders.push({ orderId, productName: pn, sku, quantity: sq, refundAmount: Math.abs(returnShippingFee || refund), status: 'returned' })
      continue
    }
    if (claimCredit > 0) {
      claimSettlementTotal += claimCredit
      logisticsClaimTotal += claimCredit
      logisticsClaimItems.push({
        orderId,
        product: pn,
        sku: sku || '-',
        status: String(row[mapping.status] || os),
        amount: claimCredit
      })
      continue
    }
    // Deteksi klaim logistik berdasarkan status (Lost by Logistics / barang hilang-rusak)
    // tanpa kolom Lost / Damaged Claim Credit eksplisit
    if (claimCredit === 0 && /lost|damaged|claim|hilang|rusak/i.test(String(row[mapping.status] || '')) && totalPayout > 0) {
      claimSettlementTotal += totalPayout
      logisticsClaimTotal += totalPayout
      logisticsClaimItems.push({
        orderId,
        product: pn,
        sku: sku || '-',
        status: String(row[mapping.status] || os),
        amount: totalPayout
      })
      continue
    }
    let itemPrice = 0
    if (mapping.productPrice && row[mapping.productPrice] !== undefined) itemPrice = parseNumberUniversal(row[mapping.productPrice])
    let commissionFee = 0
    if (row['Commission Fee'] !== undefined) commissionFee = parseNumberUniversal(row['Commission Fee'])
    else if (row['commission fee'] !== undefined) commissionFee = parseNumberUniversal(row['commission fee'])
    let paymentFee = 0
    if (row['Payment Fee'] !== undefined) paymentFee = parseNumberUniversal(row['Payment Fee'])
    else if (row['payment fee'] !== undefined) paymentFee = parseNumberUniversal(row['payment fee'])
    let shippingFee = 0
    if (mapping.shippingFee && row[mapping.shippingFee] !== undefined) shippingFee = parseNumberUniversal(row[mapping.shippingFee])
    const promoVouchers = row['Promotional Charges Vouchers'] !== undefined ? parseNumberUniversal(row['Promotional Charges Vouchers']) : 0
    const promoFlexi = row['Promotional Charges Flexi Combo'] !== undefined ? parseNumberUniversal(row['Promotional Charges Flexi Combo']) : 0
    const lazCoins = row['Program Fee LazCoins / Cashback'] !== undefined ? parseNumberUniversal(row['Program Fee LazCoins / Cashback']) : 0
    const affiliateComm = row['Sponsored Affiliates Commission'] !== undefined ? parseNumberUniversal(row['Sponsored Affiliates Commission']) : 0
    const vatFee = row['VAT / PPN Fee'] !== undefined ? parseNumberUniversal(row['VAT / PPN Fee']) : 0
    const freeShipping = row['Program Fee Free Shipping Max'] !== undefined ? parseNumberUniversal(row['Program Fee Free Shipping Max']) : 0
    if (!orderGroups[orderId]) orderGroups[orderId] = { items: [], orderId }
    orderGroups[orderId].items.push({ productNameRaw: pn, sku, safeQty: sq, itemPrice, commissionFee, paymentFee, shippingFee, refund, totalPayout })
    totalGross += itemPrice
    totalSettlement += totalPayout
    // Track known columns as processed
    if (row['Commission Fee']) usedColsSet.add('Commission Fee')
    if (row['commission fee']) usedColsSet.add('commission fee')
    if (row['Payment Fee']) usedColsSet.add('Payment Fee')
    if (row['payment fee']) usedColsSet.add('payment fee')
    if (mapping.shippingFee && row[mapping.shippingFee] !== undefined) usedColsSet.add(mapping.shippingFee)
    if (mapping.settlementAmount && row[mapping.settlementAmount] !== undefined) usedColsSet.add(mapping.settlementAmount)
    if (row['Promotional Charges Vouchers']) usedColsSet.add('Promotional Charges Vouchers')
    if (row['Promotional Charges Flexi Combo']) usedColsSet.add('Promotional Charges Flexi Combo')
    if (row['Program Fee LazCoins / Cashback']) usedColsSet.add('Program Fee LazCoins / Cashback')
    if (row['Sponsored Affiliates Commission']) usedColsSet.add('Sponsored Affiliates Commission')
    if (row['VAT / PPN Fee']) usedColsSet.add('VAT / PPN Fee')
    if (row['Program Fee Free Shipping Max']) usedColsSet.add('Program Fee Free Shipping Max')
    if (row['Shipping Fee Paid by Buyer']) usedColsSet.add('Shipping Fee Paid by Buyer')
    if (row['Shipping Fee Subsidy by Lazada']) usedColsSet.add('Shipping Fee Subsidy by Lazada')
    if (row['Shipping Fee Charged by Logistics']) usedColsSet.add('Shipping Fee Charged by Logistics')
    if (row['Return Shipping Fee']) usedColsSet.add('Return Shipping Fee')
    if (row['Lost / Damaged Claim Credit']) usedColsSet.add('Lost / Damaged Claim Credit')
    if (mapping.refund && row[mapping.refund] !== undefined) usedColsSet.add(mapping.refund)

    deductionBreakdownMap['commissionFee'].amount += Math.abs(commissionFee)
    deductionBreakdownMap['paymentFee'].amount += Math.abs(paymentFee)
    deductionBreakdownMap['promoVoucherFee'].amount += Math.abs(promoVouchers)
    deductionBreakdownMap['promoFlexiFee'].amount += Math.abs(promoFlexi)
    deductionBreakdownMap['lazCoinsFee'].amount += Math.abs(lazCoins)
    deductionBreakdownMap['affiliateFee'].amount += Math.abs(affiliateComm)
    deductionBreakdownMap['vatFee'].amount += Math.abs(vatFee)
    deductionBreakdownMap['freeShippingFee'].amount += Math.abs(freeShipping)

    // Pemindaian dinamis semua kolom biaya di baris ini (universal)
    scanRowForDynamicCosts(row, Object.keys(row), deductionBreakdownMap, usedColsSet)
    const buyerShipping = row['Shipping Fee Paid by Buyer'] !== undefined ? parseNumberUniversal(row['Shipping Fee Paid by Buyer']) : 0
    const subsidyShipping = row['Shipping Fee Subsidy by Lazada'] !== undefined ? parseNumberUniversal(row['Shipping Fee Subsidy by Lazada']) : 0
    const logisticsShipping = row['Shipping Fee Charged by Logistics'] !== undefined ? parseNumberUniversal(row['Shipping Fee Charged by Logistics']) : 0
    const netShipping = buyerShipping + subsidyShipping - Math.abs(logisticsShipping || shippingFee)
    if (netShipping < 0) {
      const diffAmount = Math.abs(netShipping)
      shippingDifferenceTotal += diffAmount
      deductionBreakdownMap['shippingDifference'].amount += diffAmount
      const diffItem = {
        orderId: orderId || `ORD-${Date.now()}`,
        product: pn,
        sku: sku || '-',
        resi: '-',
        difference: diffAmount,
        shippingDiffSource: 'Selisih Ongkos Kirim',
        type: 'shipping_difference'
      }
      const existingIdx = shippingDifferenceItems.findIndex(
        (i) => i.orderId === orderId && i.product === pn && i.difference === diffAmount
      )
      if (existingIdx === -1) {
        shippingDifferenceItems.push(diffItem)
        claims.push(diffItem)
      }
    }
  }
  products = products || {}
  for (const [orderId, group] of Object.entries(orderGroups)) {
    totalOrders += 1
    for (const item of group.items) {
      totalUnitsSuccess += item.safeQty
      const pk = (item.productNameRaw || 'produk-tanpa-nama').toLowerCase().replace(/\s+/g, ' ').trim()
      const productsMap = products || {}
      if (!productsMap[pk]) productsMap[pk] = { id: pk, name: item.productNameRaw, sku: item.sku, orders: 0, unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0, grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0, marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0, hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal', recommendedPrice: 0, originalColumns: {}, uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: Object.keys(productsMap).length }
      const p = productsMap[pk]
      p.orderId = orderId; p.orders += 1
      p.uniqueOrders.add(orderId)
      p.unitsSold += item.safeQty; p.grossRevenue += item.itemPrice; p.unitsSoldSuccess += item.safeQty
      p.settlementAmountSuccess += item.totalPayout; p.settlementAmount += item.totalPayout
      p.marketplaceFees += item.commissionFee + item.paymentFee; p.shippingCost += item.shippingFee; p.refunds += item.refund
    }
  }
  // Tambahkan biaya retur ke breakdown map sebelum rekonsiliasi
  if (totalRefundCosts > 0) {
    if (!deductionBreakdownMap['refundCosts']) {
      deductionBreakdownMap['refundCosts'] = { label: 'Biaya Retur / Pengembalian Dana', amount: 0 }
    }
    deductionBreakdownMap['refundCosts'].amount += totalRefundCosts
  }

  products = products || {}
  let tsd = returnedSettlementTotal + claimSettlementTotal; const soids = new Set()
  for (const p of Object.values(products)) { if (p.orderId && !soids.has(p.orderId)) { soids.add(p.orderId); tsd += p.settlementAmount } else if (!p.orderId) tsd += p.settlementAmount }
  const productList = Object.values(products).map(p => normalizeProduct(p, hppInputs, p.originalIndex, packingCostPerProduct))
  // Total Potongan Marketplace = jumlah aktual komponen potongan (bukan Omzet - Dana Cair)
  // agar konsisten saat ada klaim logistik masuk ke Dana Bersih Cair
  const totalActualDeduction = Object.values(deductionBreakdownMap).reduce((sum, d) => sum + Math.abs(d.amount || 0), 0)
  const totalGrossDeductionVal = totalActualDeduction
  // Rekonsiliasi akhir: alokasikan sisa selisih ke 'Lainnya / Tidak Teridentifikasi' jika ada
  reconcileDeductionBreakdown(deductionBreakdownMap, totalGrossDeductionVal, rows)
  const summary = { totalGross, rawFileSettlementTotal: totalSettlement, totalGrossDeduction: totalGrossDeductionVal, settlementAmount: tsd, totalHpp: productList.reduce((a, p) => a + p.hppTotal, 0), totalPacking: productList.reduce((a, p) => a + p.totalPackingProduk, 0), totalAdCost: adCost || 0, totalRefundCosts: totalRefundCosts, shippingDifferenceTotal: shippingDifferenceTotal, shippingDifferenceItems: shippingDifferenceItems, claimAmount: 0, totalUnitsSuccess, totalUnitsReturned, totalOrders, returnedOrders: returnedOrders || [], deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0), logisticsClaimTotal, logisticsClaimItems: logisticsClaimItems || [] }
  return nativeOutput(summary, productList, returnedOrders, claims, summary.deductionBreakdown, detectedColumns, hasOrderIdColumn)
}

function nativeParseBlibli(rows, mapping, hppInputs = {}, targetProfit, packingCost, packingCostPerProduct = {}, adCost) {
  let products = {}, claims = [], returnedOrders = [], shippingDifferenceItems = [], deductionBreakdownMap = {}, logisticsClaimItems = []
  let totalGross = 0, totalSettlement = 0, totalRefundCosts = 0, totalReturnShippingCost = 0, totalUnitsSuccess = 0, totalUnitsReturned = 0, totalOrders = 0, shippingDifferenceTotal = 0, logisticsClaimTotal = 0;
  ['potonganKomisi','biayaLayanan'].forEach(k => { deductionBreakdownMap[k] = { label: k === 'potonganKomisi' ? 'Potongan Komisi' : 'Biaya Layanan', amount: 0 } })
  const detectedColumns = [], hasOrderIdColumn = !!mapping.orderId
  const orderProductCounts = {}
  let originalIndexCounter = 0

  // Pemindai Header Dinamis: scan hingga 15 baris pertama untuk menemukan baris header tabel utama
  // yang memuat "no. pesanan"/"order no" dan "nama produk"/"product name", abaikan baris metadata/footer
  let dataStartIndex = 0
  if (rows.length > 0) {
    const firstKeys = Object.keys(rows[0] || {})
    const hasOrderIdKey = firstKeys.some(k => /no\.?\s*pesanan|order\s*no|order\s*id|no\.?\s*paket|package\s*no|merchant\s*code/i.test(k))
    const hasProductNameKey = firstKeys.some(k => /nama\s*produk|product\s*name|item\s*name/i.test(k))

    if (!hasOrderIdKey || !hasProductNameKey) {
      for (let i = 0; i < Math.min(15, rows.length); i++) {
        const keys = Object.keys(rows[i] || {})
        const hasOid = keys.some(k => /no\.?\s*pesanan|order\s*no|order\s*id|no\.?\s*paket|package\s*no|merchant\s*code/i.test(k))
        const hasPn = keys.some(k => /nama\s*produk|product\s*name|item\s*name/i.test(k))
        if (hasOid && hasPn) {
          dataStartIndex = i
          break
        }
      }
    }
  }

  // First pass: count products per order (untuk deduplikasi)
  for (let ri = dataStartIndex; ri < rows.length; ri++) {
    const row = rows[ri]
    const oid = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    if (oid && hasOrderIdColumn) { if (!orderProductCounts[oid]) orderProductCounts[oid] = new Set(); const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''; if (pn) orderProductCounts[oid].add(pn.toLowerCase()) }
  }
  for (let ri = dataStartIndex; ri < rows.length; ri++) {
    const usedColsSet = new Set()
    const row = rows[ri]
    const fc = String(Object.values(row).find(v => String(v || '').trim() !== '') || '').trim().toUpperCase()
    if (/^TOTAL|^GRAND TOTAL|^SETTLEMENT REPORT SUMMARY|^RINGKASAN/i.test(fc)) break
    let os = 'valid'
    if (mapping.status && row[mapping.status] !== undefined) os = classifyOrderStatusNative(String(row[mapping.status]))
    if (os === 'cancelled') continue
    const orderId = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''
    const sku = mapping.sku && row[mapping.sku] !== undefined ? String(row[mapping.sku]).trim() : ''
    const sq = parseNumberUniversal(mapping.quantity && row[mapping.quantity] !== undefined ? row[mapping.quantity] : 1) || 1
    let refund = 0
    if (mapping.refund && row[mapping.refund] !== undefined) refund = parseNumberUniversal(row[mapping.refund])
    if (os === 'returned' || refund > 0) {
      totalUnitsReturned += sq; totalRefundCosts += refund
      // Retur & Klaim Logistik: kurangkan Biaya Pengembalian / Retur ke Total Dana Bersih Cair
      // dan catat di Biaya Hangus Akibat Retur (abaikan kolom Pengembalian Dana / Refund
      // yang merupakan pengembalian harga barang ke pembeli agar tidak terpotong 2x)
      let returnCost = 0
      if (mapping.returnShippingFee && row[mapping.returnShippingFee] !== undefined) {
        returnCost = parseNumberUniversal(row[mapping.returnShippingFee])
      } else {
        // Cari kolom biaya retur secara dinamis (abaikan tanda (Rp) dan variasi nama)
        for (const [colName, val] of Object.entries(row)) {
          const h = String(colName).toLowerCase()
          if ((h.includes('biaya pengembalian') || h.includes('biaya retur')) && row[colName] !== undefined) {
            returnCost = parseNumberUniversal(val)
            if (returnCost !== 0) break
          }
        }
      }
      if (returnCost !== 0) {
        const absReturnCost = Math.abs(returnCost)
        totalRefundCosts += absReturnCost
        totalReturnShippingCost += absReturnCost
        if (!deductionBreakdownMap['Biaya Hangus Akibat Retur']) {
          deductionBreakdownMap['Biaya Hangus Akibat Retur'] = { label: 'Biaya Hangus Akibat Retur', amount: 0 }
        }
        deductionBreakdownMap['Biaya Hangus Akibat Retur'].amount += absReturnCost
      }
      // Tabel merah retur tampilkan biaya retur (bukan refund harga produk)
      if (orderId) returnedOrders.push({ orderId, productName: pn, sku, quantity: sq, refundAmount: returnCost, status: 'returned' })
      continue
    }
    // Deteksi klaim ganti rugi logistik di Blibli (status mengandung lost/damaged/claim/hilang/rusak)
    if (/lost|damaged|claim|hilang|rusak/i.test(String(row[mapping.status] || ''))) {
      let claimAmt = 0
      // Cari klaim dari kolom yang dipetakan
      for (const [key, colName] of Object.entries(mapping)) {
        if ((key.includes('claim') || key.includes('kompensasi') || key.includes('lost') || key.includes('damaged')) && row[colName] !== undefined) {
          claimAmt = parseNumberUniversal(row[colName])
          break
        }
      }
      // Jika tidak ada mapping klaim, scan kolom dengan kata kunci klaim
      if (claimAmt === 0) {
        for (const [colName, val] of Object.entries(row)) {
          if (/claim|kompensasi|lost|damaged|hilang|rusak/i.test(colName)) {
            claimAmt = parseNumberUniversal(val)
            if (claimAmt > 0) break
          }
        }
      }
      if (claimAmt > 0) {
        logisticsClaimTotal += claimAmt
        logisticsClaimItems.push({
          orderId,
          product: pn,
          sku: sku || '-',
          status: os,
          amount: claimAmt
        })
      }
      continue
    }
    // === Ambil Omzet Kotor per baris ===
    let rowGross = 0
    if (mapping.productPrice && row[mapping.productPrice] !== undefined) {
      rowGross = parseNumberUniversal(row[mapping.productPrice])
    }
    if ((!rowGross || rowGross === 0) && sq > 0) {
      for (const [colName, val] of Object.entries(row)) {
        const cn = String(colName).toLowerCase()
        if (colName === mapping.productPrice) continue
        if ((cn.includes('harga satuan') || cn.includes('unit price') || cn.includes('item price')) && parseNumberUniversal(val) > 0) {
          rowGross = parseNumberUniversal(val) * sq
          break
        }
      }
    }
    // === Ambil Settlement (Total Dana Diterima) jika ada ===
    let ss = 0
    if (mapping.settlementAmount && row[mapping.settlementAmount] !== undefined) {
      ss = parseNumberUniversal(row[mapping.settlementAmount])
    }

    // === Kumpulkan seluruh kolom biaya/diskon/subsidi secara dinamis ===
    let diskonPenjual = 0
    let voucherPenjual = 0
    let subsidiPromo = 0
    let biayaKomisiDanLayanan = 0
    let shippingBuyer = 0
    let subsidiOngkirBlibli = 0
    let shippingActual = 0

    const isBlibliPriceTotal = mapping.productPrice ? isRowTotalPriceColumn(mapping.productPrice) : false
    // Jika kolom productPrice adalah harga satuan (bukan total baris), kalikan dengan qty
    const blibliRowGross = isBlibliPriceTotal ? rowGross : rowGross * sq
    // === Baca seluruh kolom biaya/diskon/subsidi secara dinamis ===
    for (const [colName, val] of Object.entries(row)) {
      const h = String(colName).toLowerCase().trim()
      if (h === '') continue
      const v = parseNumberUniversal(val)
      if (v === 0) continue

      if (h.includes('diskon produk penjual') || h.includes('diskon penjual')) {
        diskonPenjual = v
        usedColsSet.add(colName)
        if (!deductionBreakdownMap[colName]) deductionBreakdownMap[colName] = { label: colName, amount: 0 }
        deductionBreakdownMap[colName].amount += Math.abs(v)
        continue
      }
      if (h.includes('voucher ditanggung penjual') || h.includes('voucher ditanggung')) {
        voucherPenjual = v
        usedColsSet.add(colName)
        if (!deductionBreakdownMap[colName]) deductionBreakdownMap[colName] = { label: colName, amount: 0 }
        deductionBreakdownMap[colName].amount += Math.abs(v)
        continue
      }
      if (h.includes('subsidi promo') || h.includes('blibli subsidy') || h.includes('promo penjual')) {
        subsidiPromo = v
        usedColsSet.add(colName)
        if (!deductionBreakdownMap[colName]) deductionBreakdownMap[colName] = { label: colName, amount: 0 }
        deductionBreakdownMap[colName].amount += Math.abs(v)
        continue
      }
      if (h.includes('biaya komisi') || h.includes('komisi blibli') || h.includes('affiliate commission') ||
          h.includes('biaya transaksi') || h.includes('biaya pembayaran') || h.includes('payment fee') ||
          h.includes('biaya layanan gratis ongkir') || h.includes('free shipping fee') ||
          h.includes('biaya layanan cashback') || h.includes('cashback fee') || h.includes('promo fee') ||
          h.includes('biaya iklan') || h.includes('biaya layanan fulfillment') || h.includes('biaya kemasan') ||
          h.includes('biaya administrasi') || h.includes('admin fee') || h.includes('ppn') || h.includes('vat')) {
        biayaKomisiDanLayanan += v
        usedColsSet.add(colName)
        if (!deductionBreakdownMap[colName]) deductionBreakdownMap[colName] = { label: colName, amount: 0 }
        deductionBreakdownMap[colName].amount += Math.abs(v)
        continue
      }
      if (h.includes('ongkos kirim dibayar pembeli') || h.includes('customer shipping fee')) {
        shippingBuyer = v
        usedColsSet.add(colName)
        continue
      }
      if (h.includes('subsidi ongkir blibli') || h.includes('shipping subsidy')) {
        subsidiOngkirBlibli = v
        usedColsSet.add(colName)
        continue
      }
      if (h.includes('ongkos kirim aktual logistik') || h.includes('ongkos kirim aktual') || h.includes('actual shipping fee')) {
        shippingActual = v
        usedColsSet.add(colName)
        continue
      }
    }

    // === Hitung netShipping dan sellerShippingLoss ===
    const netShipping = shippingBuyer + subsidiOngkirBlibli + shippingActual
    const sellerShippingLoss = netShipping < 0 ? netShipping : 0

    // === Hitung rowSettlement (fallback jika settlement kosong) ===
    if ((!ss || ss === 0)) {
      ss = Math.max(0, blibliRowGross + diskonPenjual + voucherPenjual + subsidiPromo + biayaKomisiDanLayanan + sellerShippingLoss)
    }

    // Blokir kolom teks non-keuangan (Varian, Warna, Size, dll) agar tidak masuk ke tabel potongan
    for (const colName of Object.keys(row)) {
      const h = String(colName).toLowerCase()
      if (h.includes('varian') || h.includes('warna') || h.includes('size') || h.includes('ukuran')) {
        usedColsSet.add(colName)
      }
    }

    // Pemindaian dinamis semua kolom biaya di baris ini (universal)
    scanRowForDynamicCosts(row, Object.keys(row), deductionBreakdownMap, usedColsSet)

    // === Selisih Ongkir Beban Penjual ===
    if (sellerShippingLoss < 0) {
      const shippingLoss = Math.abs(sellerShippingLoss)
      shippingDifferenceTotal += shippingLoss
      shippingDifferenceItems.push({
        orderId: orderId || '-',
        product: pn || '-',
        sku: sku || '-',
        difference: shippingLoss,
        shippingDiffSource: 'Selisih Ongkir (Beban Penjual)',
        type: 'shipping_difference'
      })
      if (!deductionBreakdownMap['Selisih Ongkir (Beban Penjual)']) {
        deductionBreakdownMap['Selisih Ongkir (Beban Penjual)'] = { label: 'Selisih Ongkir (Beban Penjual)', amount: 0 }
      }
      deductionBreakdownMap['Selisih Ongkir (Beban Penjual)'].amount += shippingLoss
    }
    totalUnitsSuccess += sq; totalOrders += 1
    products = products || {}
    const pk = (pn || 'produk-tanpa-nama').toLowerCase().replace(/\s+/g, ' ').trim()
    if (!products[pk]) products[pk] = { id: pk, name: pn, sku, orders: 0, unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0, grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0, marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0, hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal', recommendedPrice: 0, originalColumns: {}, uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: originalIndexCounter++ }
    const p = products[pk]
    p.orderId = orderId; p.orders += 1
    if (orderId) p.uniqueOrders.add(orderId)
    p.unitsSold += sq; p.grossRevenue += blibliRowGross; p.unitsSoldSuccess += sq
    p.settlementAmountSuccess += ss; p.settlementAmount += ss
    p.marketplaceFees += Math.abs(diskonPenjual) + Math.abs(voucherPenjual) + Math.abs(biayaKomisiDanLayanan) + (sellerShippingLoss < 0 ? Math.abs(sellerShippingLoss) : 0); p.refunds += refund
    totalGross += blibliRowGross; totalSettlement += ss
  }
  let tsd = logisticsClaimTotal; const soids = new Set()
  for (const p of Object.values(products)) { if (p.orderId && !soids.has(p.orderId)) { soids.add(p.orderId); tsd += p.settlementAmount } else if (!p.orderId) tsd += p.settlementAmount }
  // Kurangkan biaya retur dari Total Dana Bersih Cair
  tsd = Math.max(0, tsd - totalReturnShippingCost)
  const productList = Object.values(products).map(p => normalizeProduct(p, hppInputs, p.originalIndex, packingCostPerProduct))
  const totalGrossDeductionVal = Math.round(Object.values(deductionBreakdownMap).reduce((acc, d) => acc + Math.abs(d.amount || 0), 0))
  // Rekonsiliasi akhir: alokasikan sisa selisih ke 'Lainnya / Tidak Teridentifikasi' jika ada
  reconcileDeductionBreakdown(deductionBreakdownMap, totalGrossDeductionVal, rows)
  const summary = { totalGross, rawFileSettlementTotal: totalSettlement, totalGrossDeduction: totalGrossDeductionVal, settlementAmount: tsd, totalHpp: productList.reduce((a, p) => a + p.hppTotal, 0), totalPacking: productList.reduce((a, p) => a + p.totalPackingProduk, 0), totalAdCost: adCost || 0, totalRefundCosts: totalRefundCosts, shippingDifferenceTotal: shippingDifferenceTotal, shippingDifferenceItems: shippingDifferenceItems, claimAmount: 0, totalUnitsSuccess, totalUnitsReturned, totalOrders, returnedOrders: returnedOrders || [], deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0), logisticsClaimTotal, logisticsClaimItems: logisticsClaimItems || [] }
  return nativeOutput(summary, productList, returnedOrders, claims, summary.deductionBreakdown, detectedColumns, hasOrderIdColumn)
}

function nativeParseZalora(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost) {
  const products = {}, claims = [], returnedOrders = [], shippingDifferenceItems = [], deductionBreakdownMap = {}
  let totalGross = 0, totalSettlement = 0, totalRefundCosts = 0, totalUnitsSuccess = 0, totalUnitsReturned = 0, totalOrders = 0, shippingDifferenceTotal = 0
  const usedColsSet = new Set()
  ['commission','paymentFee','fulfillmentFee'].forEach(k => { deductionBreakdownMap[k] = { label: k, amount: 0 } })
  const detectedColumns = [], hasOrderIdColumn = !!mapping.orderId
  const orderProductCounts = {}
  let originalIndexCounter = 0
  for (const row of rows) {
    const oid = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    if (oid && hasOrderIdColumn) { if (!orderProductCounts[oid]) orderProductCounts[oid] = new Set(); const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''; if (pn) orderProductCounts[oid].add(pn.toLowerCase()) }
  }
  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri]
    const fc = String(Object.values(row).find(v => String(v || '').trim() !== '') || '').trim().toUpperCase()
    if (/^TOTAL|^GRAND TOTAL|^SETTLEMENT REPORT SUMMARY|^RINGKASAN/i.test(fc)) break
    let os = 'valid'
    if (mapping.status && row[mapping.status] !== undefined) os = classifyOrderStatusNative(String(row[mapping.status]))
    if (os === 'cancelled') continue
    const orderId = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''
    const sku = mapping.sku && row[mapping.sku] !== undefined ? String(row[mapping.sku]).trim() : ''
    const sq = parseNumberUniversal(mapping.quantity && row[mapping.quantity] !== undefined ? row[mapping.quantity] : 1) || 1
    let refund = 0
    if (mapping.refund && row[mapping.refund] !== undefined) refund = parseNumberUniversal(row[mapping.refund])
    if (os === 'returned' || refund > 0) {
      totalUnitsReturned += sq; totalRefundCosts += refund
      if (orderId) returnedOrders.push({ orderId, productName: pn, sku, quantity: sq, refundAmount: refund, status: 'returned' })
      continue
    }
    let gr = 0
    if (mapping.productPrice && row[mapping.productPrice] !== undefined) gr = parseNumberUniversal(row[mapping.productPrice])
      if (gr <= 0) gr = 0
    let ss = 0
    if (mapping.settlementAmount && row[mapping.settlementAmount] !== undefined) ss = parseNumberUniversal(row[mapping.settlementAmount])
    let commission = 0
    if (row['Commission'] !== undefined) commission = parseNumberUniversal(row['Commission'])
    else if (row['commission'] !== undefined) commission = parseNumberUniversal(row['commission'])
    let paymentFee = 0
    if (row['Payment Fee'] !== undefined) paymentFee = parseNumberUniversal(row['Payment Fee'])
    else if (row['payment fee'] !== undefined) paymentFee = parseNumberUniversal(row['payment fee'])
    let fulfillmentFee = 0
    if (row['Fulfillment Fee'] !== undefined) fulfillmentFee = parseNumberUniversal(row['Fulfillment Fee'])
    else if (row['fulfillment fee'] !== undefined) fulfillmentFee = parseNumberUniversal(row['fulfillment fee'])
    totalUnitsSuccess += sq; totalOrders += 1
    const pk = (pn || 'produk-tanpa-nama').toLowerCase().replace(/\s+/g, ' ').trim()
    if (!products[pk]) products[pk] = { id: pk, name: pn, sku, orders: 0, unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0, grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0, marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0, hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal', recommendedPrice: 0, originalColumns: {}, uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: originalIndexCounter++ }
    const p = products[pk]
    p.orderId = orderId; p.orders += 1
    if (orderId) p.uniqueOrders.add(orderId)
    const isZaloraPriceTotal = mapping.productPrice ? isRowTotalPriceColumn(mapping.productPrice) : false
    const zaloraRowGross = isZaloraPriceTotal ? gr : gr * sq
    p.unitsSold += sq; p.grossRevenue += zaloraRowGross; p.unitsSoldSuccess += sq
    p.settlementAmountSuccess += ss; p.settlementAmount += ss
    p.marketplaceFees += commission + paymentFee + fulfillmentFee; p.refunds += refund
    totalGross += zaloraRowGross; totalSettlement += ss
    // Track known columns as processed
    if (row['Commission']) usedColsSet.add('Commission')
    if (row['commission']) usedColsSet.add('commission')
    if (row['Payment Fee']) usedColsSet.add('Payment Fee')
    if (row['payment fee']) usedColsSet.add('payment fee')
    if (row['Fulfillment Fee']) usedColsSet.add('Fulfillment Fee')
    if (row['fulfillment fee']) usedColsSet.add('fulfillment fee')
    if (mapping.refund && row[mapping.refund] !== undefined) usedColsSet.add(mapping.refund)

    deductionBreakdownMap['commission'].amount += commission
    deductionBreakdownMap['paymentFee'].amount += paymentFee
    deductionBreakdownMap['fulfillmentFee'].amount += fulfillmentFee

    // Pemindaian dinamis semua kolom biaya di baris ini (universal)
    scanRowForDynamicCosts(row, Object.keys(row), deductionBreakdownMap, usedColsSet)

    // Ekstraksi langsung kolom biaya yang dipetakan manual (otherFee, shippingFee, dll.)
    const manualFeeKeysZal = [
      'otherFee', 'shippingFee', 'platformCommission', 'voucher',
      'discount', 'adsFee', 'tax', 'refund', 'shippingDifference'
    ]
    for (const mapKey of manualFeeKeysZal) {
      const colName = mapping[mapKey]
      if (!colName || usedColsSet.has(colName)) continue
      if (row[colName] === undefined) continue
      const val = parseNumberUniversal(row[colName])
      if (val === 0) continue
      const label = colName
      if (!deductionBreakdownMap[label]) {
        deductionBreakdownMap[label] = { label, amount: 0 }
      }
      deductionBreakdownMap[label].amount += Math.abs(val)
      usedColsSet.add(colName)

      if (mapKey === 'shippingDifference') {
        shippingDifferenceTotal += Math.abs(val)
        shippingDifferenceItems.push({
          orderId: orderId || '-',
          product: pn || '-',
          sku: sku || '-',
          difference: Math.abs(val),
          shippingDiffSource: label,
          type: 'shipping_difference'
        })
      }
    }
  }
  let tsd = 0; const soids = new Set()
  for (const p of Object.values(products)) { if (p.orderId && !soids.has(p.orderId)) { soids.add(p.orderId); tsd += p.settlementAmount } else if (!p.orderId) tsd += p.settlementAmount }
  const productList = Object.values(products).map(p => normalizeProduct(p, hppInputs, p.originalIndex, packingCostPerProduct))
  const totalGrossDeductionVal = Math.round(Object.values(deductionBreakdownMap).reduce((acc, d) => acc + Math.abs(d.amount || 0), 0))
  // Rekonsiliasi akhir: alokasikan sisa selisih ke 'Lainnya / Tidak Teridentifikasi' jika ada
  reconcileDeductionBreakdown(deductionBreakdownMap, totalGrossDeductionVal, rows)
  const summary = { totalGross, rawFileSettlementTotal: totalSettlement, totalGrossDeduction: totalGrossDeductionVal, settlementAmount: tsd, totalHpp: productList.reduce((a, p) => a + p.hppTotal, 0), totalPacking: productList.reduce((a, p) => a + p.totalPackingProduk, 0), totalAdCost: adCost || 0, totalRefundCosts: totalRefundCosts, shippingDifferenceTotal: shippingDifferenceTotal, shippingDifferenceItems: shippingDifferenceItems, claimAmount: 0, totalUnitsSuccess, totalUnitsReturned, totalOrders, returnedOrders: returnedOrders || [], deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0) }
  return nativeOutput(summary, productList, returnedOrders, claims, summary.deductionBreakdown, detectedColumns, hasOrderIdColumn)
}

function nativeParseGeneric(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost) {
  const products = {}, claims = [], returnedOrders = [], shippingDifferenceItems = [], deductionBreakdownMap = {}
  let totalGross = 0, totalSettlement = 0, totalRefundCosts = 0, totalUnitsSuccess = 0, totalUnitsReturned = 0, totalOrders = 0, shippingDifferenceTotal = 0
  const usedColsSet = new Set()
  const detectedColumns = [], hasOrderIdColumn = !!mapping.orderId
  // Fallback deteksi kolom Nama Produk untuk parser generik
  let fbProductNameCol = null
  if (rows.length > 0) {
    for (const h of Object.keys(rows[0])) {
      const hl = String(h).toLowerCase()
      if (!fbProductNameCol && (hl.includes('nama produk') || hl.includes('product name') || hl.includes('item name') || hl.includes('nama barang') || hl.includes('judul produk'))) { fbProductNameCol = h }
    }
  }
  if (!mapping.productName && fbProductNameCol) mapping.productName = fbProductNameCol
  const orderProductCounts = {}
  let originalIndexCounter = 0
  for (const row of rows) {
    const oid = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    if (oid && hasOrderIdColumn) { if (!orderProductCounts[oid]) orderProductCounts[oid] = new Set(); const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''; if (pn) orderProductCounts[oid].add(pn.toLowerCase()) }
  }
  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri]
    const fc = String(Object.values(row).find(v => String(v || '').trim() !== '') || '').trim().toUpperCase()
    if (/^TOTAL|^GRAND TOTAL|^SETTLEMENT REPORT SUMMARY|^RINGKASAN/i.test(fc)) break
    let os = 'valid'
    if (mapping.status && row[mapping.status] !== undefined) os = classifyOrderStatusNative(String(row[mapping.status]))
    if (os === 'cancelled') continue
    const orderId = mapping.orderId && row[mapping.orderId] !== undefined ? String(row[mapping.orderId]).trim() : ''
    const pn = mapping.productName && row[mapping.productName] !== undefined ? String(row[mapping.productName]).trim() : ''
    const fallbackPn = pn || (orderId ? `Pesanan #${orderId}` : 'produk-tanpa-nama')
    const sku = mapping.sku && row[mapping.sku] !== undefined ? String(row[mapping.sku]).trim() : ''
    const sq = parseNumberUniversal(mapping.quantity && row[mapping.quantity] !== undefined ? row[mapping.quantity] : 1) || 1
    let refund = 0
    if (mapping.refund && row[mapping.refund] !== undefined) refund = parseNumberUniversal(row[mapping.refund])
    if (os === 'returned' || refund > 0) {
      totalUnitsReturned += sq; totalRefundCosts += refund
      if (orderId) returnedOrders.push({ orderId, productName: fallbackPn, sku, quantity: sq, refundAmount: refund, status: 'returned' })
      continue
    }
    let gr = 0
    if (mapping.productPrice && row[mapping.productPrice] !== undefined) gr = parseNumberUniversal(row[mapping.productPrice])
      if (gr <= 0) gr = 0
    let ss = 0
    if (mapping.settlementAmount && row[mapping.settlementAmount] !== undefined) ss = parseNumberUniversal(row[mapping.settlementAmount])
    let totalDeductions = 0
    // Track cost_* columns as processed
    for (const [key, colName] of Object.entries(mapping)) {
      if (key.startsWith('cost_') && row[colName] !== undefined) {
        usedColsSet.add(colName)
      }
    }
    // Track mapping columns as processed
    for (const colName of Object.values(mapping)) {
      if (colName && typeof colName === 'string') usedColsSet.add(colName)
    }

    for (const [key, colName] of Object.entries(mapping)) {
      if (key.startsWith('cost_') && row[colName] !== undefined) {
        const val = parseNumberUniversal(row[colName])
        totalDeductions += val
        if (!deductionBreakdownMap[key]) deductionBreakdownMap[key] = { label: colName, amount: 0 }
        deductionBreakdownMap[key].amount += val
      }
    }

    // Pemindaian dinamis semua kolom biaya di baris ini (universal)
    scanRowForDynamicCosts(row, Object.keys(row), deductionBreakdownMap, usedColsSet)

    // Ekstraksi langsung kolom biaya yang dipetakan manual (otherFee, shippingFee, dll.)
    // agar selalu masuk ke deductionBreakdownMap meskipun nama header tidak match kata kunci biaya
    const manualFeeKeys = [
      'otherFee', 'shippingFee', 'platformCommission', 'voucher',
      'discount', 'adsFee', 'tax', 'refund', 'shippingDifference'
    ]
    for (const mapKey of manualFeeKeys) {
      const colName = mapping[mapKey]
      if (!colName || usedColsSet.has(colName)) continue
      if (row[colName] === undefined) continue
      const val = parseNumberUniversal(row[colName])
      if (val === 0) continue
      const label = colName // gunakan nama header asli dari file Excel
      if (!deductionBreakdownMap[label]) {
        deductionBreakdownMap[label] = { label, amount: 0 }
      }
      deductionBreakdownMap[label].amount += Math.abs(val)
      usedColsSet.add(colName)

      if (mapKey === 'shippingDifference') {
        shippingDifferenceTotal += Math.abs(val)
        shippingDifferenceItems.push({
          orderId: orderId || '-',
          product: fallbackPn,
          sku: sku || '-',
          difference: Math.abs(val),
          shippingDiffSource: label,
          type: 'shipping_difference'
        })
      }
    }

    totalUnitsSuccess += sq; totalOrders += 1
    const pk = (pn || 'produk-tanpa-nama').toLowerCase().replace(/\s+/g, ' ').trim()
    if (!products[pk]) products[pk] = { id: pk, name: pn, sku, orders: 0, unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0, grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0, marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0, hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0, category: 'normal', recommendedPrice: 0, originalColumns: {}, uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: originalIndexCounter++ }
    const p = products[pk]
    p.orderId = orderId; p.orders += 1
    if (orderId) p.uniqueOrders.add(orderId)
    const isGenericPriceTotal = mapping.productPrice ? isRowTotalPriceColumn(mapping.productPrice) : false
    const genericRowGross = isGenericPriceTotal ? gr : gr * sq
    p.unitsSold += sq; p.grossRevenue += genericRowGross; p.unitsSoldSuccess += sq
    p.settlementAmountSuccess += ss; p.settlementAmount += ss
    p.marketplaceFees += totalDeductions; p.refunds += refund
    totalGross += genericRowGross; totalSettlement += ss
  }
  let tsd = 0; const soids = new Set()
  for (const p of Object.values(products)) { if (p.orderId && !soids.has(p.orderId)) { soids.add(p.orderId); tsd += p.settlementAmount } else if (!p.orderId) tsd += p.settlementAmount }
  const productList = Object.values(products).map(p => normalizeProduct(p, hppInputs, p.originalIndex, packingCostPerProduct))
  const totalGrossDeductionVal = Math.round(Object.values(deductionBreakdownMap).reduce((acc, d) => acc + Math.abs(d.amount || 0), 0))
  // Rekonsiliasi akhir: alokasikan sisa selisih ke 'Lainnya / Tidak Teridentifikasi' jika ada
  reconcileDeductionBreakdown(deductionBreakdownMap, totalGrossDeductionVal, rows)
  const summary = { totalGross, rawFileSettlementTotal: totalSettlement, totalGrossDeduction: totalGrossDeductionVal, settlementAmount: tsd, totalHpp: productList.reduce((a, p) => a + p.hppTotal, 0), totalPacking: productList.reduce((a, p) => a + p.totalPackingProduk, 0), totalAdCost: adCost || 0, totalRefundCosts: totalRefundCosts, shippingDifferenceTotal: shippingDifferenceTotal, shippingDifferenceItems: shippingDifferenceItems, claimAmount: 0, totalUnitsSuccess, totalUnitsReturned, totalOrders, returnedOrders: returnedOrders || [], deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0) }
  return nativeOutput(summary, productList, returnedOrders, claims, summary.deductionBreakdown, detectedColumns, hasOrderIdColumn)
}

function processLedgerMode(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, orderProductMap = {}) {
  const products = {}
  const claims = []
  const returnedOrders = []
  const shippingDifferenceItems = []
  const deductionBreakdownMap = {}
  const D = (v) => (v === null || v === undefined || v === '') ? new Decimal(0) : new Decimal(v)
  const D_ADD = (a, b) => a.plus(b)
  const D_TO_NUM = (a) => a.toNumber()
  let totalGross = new Decimal(0)
  let totalKredit = new Decimal(0)
  let totalDebit = new Decimal(0)
  let totalRefundCosts = new Decimal(0)
  let totalUnitsSuccess = 0
  let totalUnitsReturned = 0
  let totalOrders = 0
  let shippingDifferenceTotal = new Decimal(0)
  const detectedColumns = []
  const findCol = (headers, keywords) => headers.find(h => keywords.some(kw => String(h || '').toLowerCase().includes(kw)))
  const headers = rows.length > 0 ? Object.keys(rows[0] || {}) : []
  const colTipe = findCol(headers, ['tipe transaksi', 'jenis transaksi', 'transaction type'])
  const colKredit = findCol(headers, ['kredit', 'credit'])
  const colDebit = findCol(headers, ['debit'])
  const colInvoice = findCol(headers, ['nomor invoice', 'no invoice', 'invoice', 'no. pesanan', 'no pesanan', 'order id', 'nomor order', 'no order'])
  const colKeterangan = findCol(headers, ['keterangan', 'deskripsi', 'description', 'remark', 'keterangan transaksi'])
  const colSaldo = findCol(headers, ['saldo akhir', 'saldo', 'balance'])
  const colQty = findCol(headers, ['jumlah', 'qty', 'quantity', 'terjual'])
  // Lazada Account Statement single-amount columns
  const colFeeName = findCol(headers, ['fee name', 'fee description', 'keterangan transaksi', 'jenis biaya', 'tipe biaya', 'biaya', 'keterangan', 'deskripsi', 'description'])
  const colAmount = headers.find(h => { const hl = String(h || '').toLowerCase(); if (hl.includes('vat in amount')) return false; return hl.includes('amount (include tax)') || hl.includes('amount') || hl.includes('total nominal') || hl.includes('nilai transaksi') || hl.includes('total amount') || hl.includes('gross amount') || hl.includes('net amount') || hl.includes('nominal') })
  const colOrderIdLazada = findCol(headers, ['order no', 'order number', 'order id', 'order reference', 'reference id', 'transaction id', 'order adjustment id', 'order/adjustment id', 'no. pesanan', 'no pesanan', 'nomor pesanan', 'pesanan id', 'id pesanan', 'id order', 'no order', 'nomor order', 'no pemesanan', 'nomor pemesanan', 'nomor invoice', 'no invoice', 'invoice'])
  const colSellerSkuLazada = findCol(headers, ['seller sku', 'sellersku', 'lazada sku', 'lazadasku', 'sku'])
  const colDetailsLazada = findCol(headers, ['details', 'rincian', 'item details', 'itemname'])
  const isLazadaSingleAmount = !!((colFeeName || colTipe) && colAmount && colOrderIdLazada)
  const invoiceGroups = new Map()
  for (const row of rows) {
    const invoice = (isLazadaSingleAmount && colOrderIdLazada)
      ? String(row[colOrderIdLazada] || '').trim()
      : (colInvoice ? String(row[colInvoice] || '').trim() : '')
    if (!invoice) continue
    if (!invoiceGroups.has(invoice)) invoiceGroups.set(invoice, [])
    invoiceGroups.get(invoice).push(row)
  }
  const resolveProductInfo = (invoice, items, row) => {
    let pn = ''
    let sku = ''
    let hargaProduk = 0
    if (items && items.length > 0) {
      const item = items[0]
      pn = item.name || ''
      sku = item.sku || ''
      // Prioritaskan harga satuan (paidPrice / unitPrice) dari file Orders
      hargaProduk = item.skuUnitOriginalPrice || item.orderAmount || item.price || 0
    }
    // Cadangan: gunakan "Seller SKU" dari baris Account Statement jika orderProductMap kosong
    if (!sku && row && colSellerSkuLazada) sku = String(row[colSellerSkuLazada] || '').trim()
    // Cadangan: gunakan "Details" dari baris Account Statement sebagai nama produk
    // jika orderProductMap tidak memiliki entri untuk nomor pesanan ini
    if (!pn && row && colDetailsLazada) pn = String(row[colDetailsLazada] || '').trim()
    return { pn, sku, hargaProduk }
  }

  // Proses setiap grup invoice
  for (const [invoice, groupRows] of invoiceGroups) {
    let invoiceGross = new Decimal(0)
    let invoiceKredit = new Decimal(0)
    let invoiceDebit = new Decimal(0)
    let invoiceQty = 0
    let hasPenjualan = false
    let hasPengembalianDana = false
    let productName = ''
    let productSku = ''
    let productPrice = 0
    // Lazada shipping accumulators per order group (single-amount format)
    let shippingBuyerTotal = new Decimal(0)
    let shippingChargedTotal = new Decimal(0)
    // Multi-SKU tracking when orderProductMap is empty: collect all Item Price Credit rows
    const invoiceSkuItems = []
    const normOid = normalizeOrderId(invoice)
    const orderItems = (orderProductMap instanceof Map)
      ? (orderProductMap.get(normOid) || [])
      : (orderProductMap[normOid] || orderProductMap[invoice] || [])
    for (const row of groupRows) {
      // === Lazada Account Statement: single-amount + Fee Name format ===
      if (isLazadaSingleAmount) {
        const feeNameRaw = colFeeName ? String(row[colFeeName] || '').trim() : ''
        const tipeRaw = colTipe ? String(row[colTipe] || '').trim() : ''
        // Prioritaskan kolom "Fee Name" di atas "Transaction Type" (v13.9-lazada-feename-priority)
        const feeName = feeNameRaw || tipeRaw
        const feeNameLower = feeName.toLowerCase()
        const amountVal = D(parseNumberUniversal(row[colAmount] || 0))
        const lazOrderId = colOrderIdLazada ? String(row[colOrderIdLazada] || '').trim() : ''
        const lazInvoice = lazOrderId || invoice

        // Akumulasi total kredit/debit dari kolom Amount tunggal (nilai bertanda + / -)
        if (amountVal.greaterThan(0)) {
          totalKredit = D_ADD(totalKredit, amountVal)
          invoiceKredit = D_ADD(invoiceKredit, amountVal)
        } else if (amountVal.lessThan(0)) {
          totalDebit = D_ADD(totalDebit, amountVal.abs())
          invoiceDebit = D_ADD(invoiceDebit, amountVal.abs())
        }
        invoiceQty += 1

        if (!productName && feeName) productName = feeName
        if (!productSku && row[colInvoice]) productSku = String(row[colInvoice]).trim()

        // 2b: Item Price Credit - Refund / Item Price Reversal / Price Reversal (negatif penuh) → keluarkan dari omzet,
        // jangan masukkan ke deductionBreakdown
        if (/item price credit - refund|item price reversal|price reversal/i.test(feeNameLower)) {
          hasPengembalianDana = true
          continue
        }

        // Item Price Credit (positif) → dasar Total Omzet Kotor
        if (/item price credit/i.test(feeNameLower) && amountVal.greaterThan(0)) {
          hasPenjualan = true
          invoiceGross = D_ADD(invoiceGross, amountVal)
          // Jika orderProductMap tidak punya entri untuk nomor pesanan ini,
          // ambil SKU dan Nama Produk dari kolom "Seller SKU" dan "Details"
          // pada baris Account Statement itu sendiri (bukan "Item Price Credit").
          const { pn: ipcPn, sku: ipcSku } = resolveProductInfo(lazInvoice, orderItems, row)
          // Seller SKU dan Details dari baris Account Statement take precedence
          // atas fallback "Item Price Credit" / nomor pesanan
          if (ipcPn) productName = ipcPn
          if (ipcSku) productSku = ipcSku
          // Catat setiap SKU untuk Multi-SKU saat orderProductMap kosong,
          // jangan timpa SKU pertama dengan SKU berikutnya.
          if (ipcSku || ipcPn) {
            invoiceSkuItems.push({
              // Jangan fallback ke productName (yang berisi "Item Price Credit")
              // jika orderProductMap tidak punya nama produk asli
              name: ipcPn || '-',
              sku: ipcSku || '-',
              amount: amountVal.toNumber()
            })
          }
          continue
        }

        // 2c: Akumulasi ongkir per pesanan (net shipping dihitung setelah loop selesai)
        // Ongkir dibayar pembeli: Shipping Fee Paid by Customer / Shipping Fee Paid by Buyer / Shipping Fee (Paid By Customer)
        if (/shipping fee paid by (customer|buyer)/i.test(feeNameLower) || /shipping fee \(paid by (customer|buyer)\)/i.test(feeNameLower)) {
          shippingBuyerTotal = D_ADD(shippingBuyerTotal, amountVal)
          continue
        }
        // Ongkir dibebankan marketplace: Shipping Fee (Charged by Lazada) / Actual Shipping Fee
        if (/shipping fee \(charged by lazada\)/i.test(feeNameLower) || /actual shipping fee/i.test(feeNameLower)) {
          shippingChargedTotal = D_ADD(shippingChargedTotal, amountVal)
          continue
        }

        // 2d: Return Shipping Fee (negatif) → Biaya Hangus Akibat Retur + rincian barang retur
        if (/return shipping fee/i.test(feeNameLower)) {
          const returAbs = D_TO_NUM(amountVal.abs())
          totalRefundCosts = D_ADD(totalRefundCosts, amountVal.abs())
          const returMapKey = 'biaya hangus akibat retur'
          if (!deductionBreakdownMap[returMapKey]) {
            deductionBreakdownMap[returMapKey] = { label: 'Biaya Hangus Akibat Retur', amount: 0 }
          }
          deductionBreakdownMap[returMapKey].amount += returAbs
          const { pn, sku, hargaProduk } = resolveProductInfo(lazInvoice, orderItems, row)
          let unitPrice = 0
          if (orderItems && orderItems.length > 0) {
            const item = orderItems[0]
            const itemQty = item.qty || 1
            if (item.skuUnitOriginalPrice) {
              unitPrice = item.skuUnitOriginalPrice
            } else if (item.orderAmount) {
              unitPrice = item.orderAmount / itemQty
            } else if (item.price) {
              unitPrice = item.price
            }
          }
          // Hitung total qty dari semua item order untuk nomor pesanan ini
          const returQty = orderItems && orderItems.length > 0
            ? orderItems.reduce((sum, it) => sum + (it.qty || 1), 0)
            : 1
          returnedOrders.push({
            orderId: lazInvoice || '-',
            productName: pn || '-',
            sku: sku || '-',
            quantity: returQty,
            refundAmount: returAbs,
            returnCost: returAbs,
            status: 'returned',
            productPrice: unitPrice || productPrice || hargaProduk,
            originalProductPrice: unitPrice || productPrice || hargaProduk
          })
          continue
        }

        // 2e: Semua baris potongan lain bernilai negatif → pakai Fee Name asli sebagai label
        if (amountVal.lessThan(0)) {
          const mapKey = feeNameLower
          if (!deductionBreakdownMap[mapKey]) {
            deductionBreakdownMap[mapKey] = { label: feeName, amount: 0 }
          }
          deductionBreakdownMap[mapKey].amount += D_TO_NUM(amountVal.abs())
          continue
        }

        continue
      }

      const tipe = String(row[colTipe] || '').trim()
      const keterangan = String(row[colKeterangan] || '').trim()
      const kreditVal = D(row[colKredit])
      const debitVal = D(row[colDebit])
      const qtyVal = colQty ? parseNumberUniversal(row[colQty]) : 0
      totalKredit = D_ADD(totalKredit, kreditVal)
      totalDebit = D_ADD(totalDebit, debitVal)
      invoiceKredit = D_ADD(invoiceKredit, kreditVal)
      invoiceDebit = D_ADD(invoiceDebit, debitVal)
      invoiceQty += qtyVal || 0
      if (!productName && keterangan) productName = keterangan
      if (!productSku && row[colInvoice]) productSku = String(row[colInvoice]).trim()
      if (/penjualan/i.test(tipe) && kreditVal.greaterThan(0)) {
        hasPenjualan = true
        invoiceGross = D_ADD(invoiceGross, kreditVal)
      }
      if (/pengembalian dana/i.test(tipe) || /refund/i.test(tipe)) {
        hasPengembalianDana = true
      }
      if (debitVal.greaterThan(0)) {
        const tipeLower = tipe.toLowerCase()
        if (/pengembalian/i.test(tipeLower) && /harga pokok|modal/i.test(tipeLower)) continue
        if (/penyesuaian ongkir|selisih berat|ongkir ditanggung|shipping difference|selisih ongkir/i.test(tipeLower)) {
          const diffAbs = D_TO_NUM(debitVal.abs())
          shippingDifferenceTotal = D_ADD(shippingDifferenceTotal, debitVal.abs())
          const { pn, sku, hargaProduk } = resolveProductInfo(invoice, orderItems, row)
          productName = productName || pn
          productSku = productSku || sku
          productPrice = productPrice || hargaProduk
          const diffItem = {
            orderId: invoice || '-',
            product: productName || '-',
            sku: productSku || '-',
            resi: '-',
            difference: diffAbs,
            shippingDiffSource: tipe || 'Penyesuaian Ongkir',
            type: 'shipping_difference'
          }
          shippingDifferenceItems.push(diffItem)
          claims.push(diffItem)
          // Wajib masukkan selisih ongkir ke deductionBreakdown agar tabel Pecahan Potongan menampilkannya
          const shippingMapKey = 'selisih ongkir'
          if (!deductionBreakdownMap[shippingMapKey]) {
            deductionBreakdownMap[shippingMapKey] = { label: 'Selisih Ongkir', amount: 0 }
          }
          deductionBreakdownMap[shippingMapKey].amount += diffAbs
          continue
        }
        if (/ongkir retur|biaya pengembalian barang/i.test(tipeLower)) {
          const returAbs = D_TO_NUM(debitVal.abs())
          totalRefundCosts = D_ADD(totalRefundCosts, debitVal.abs())
          const { pn, sku, hargaProduk } = resolveProductInfo(invoice, orderItems, row)
          // Hitung harga satuan produk asli dari orderProductMap (orderAmount / qty atau skuUnitOriginalPrice)
          let unitPrice = 0
          if (orderItems && orderItems.length > 0) {
            const item = orderItems[0]
            const itemQty = item.qty || 1
            if (item.skuUnitOriginalPrice) {
              unitPrice = item.skuUnitOriginalPrice
            } else if (item.orderAmount) {
              unitPrice = item.orderAmount / itemQty
            } else if (item.price) {
              unitPrice = item.price
            }
          }
          returnedOrders.push({
            orderId: invoice || '-',
            productName: productName || pn || '-',
            sku: productSku || sku || '-',
            quantity: 1,
            refundAmount: returAbs,
            returnCost: returAbs,
            status: 'returned',
            productPrice: unitPrice || productPrice || hargaProduk,
            originalProductPrice: unitPrice || productPrice || hargaProduk
          })
          // Wajib masukkan biaya ongkir retur ke deductionBreakdown agar tabel Pecahan Potongan
          // menampilkan biaya hangus retur dan totalnya seimbang 100% dengan Total Potongan Marketplace
          const returMapKey = 'biaya hangus akibat retur'
          if (!deductionBreakdownMap[returMapKey]) {
            deductionBreakdownMap[returMapKey] = { label: 'Biaya Hangus Akibat Retur', amount: 0 }
          }
          deductionBreakdownMap[returMapKey].amount += returAbs
          continue
        }
        // Jangan masukkan "Pengembalian Dana" / refund ke deductionBreakdown
        if (/pengembalian dana/i.test(tipeLower) || /refund/i.test(tipeLower)) continue
        // Jangan masukkan kolom teks non-biaya dari file Order (seperti Alamat Pengiriman, No Resi, dll.)
        // Periksa baik tipe transaksi maupun keterangan karena label diambil dari tipe || keterangan
        const keteranganLower = keterangan.toLowerCase()
        if (/alamat|pengiriman|shipping address|no resi|nomor resi|tracking number|alamat pengiriman/i.test(tipeLower) || 
            /alamat|pengiriman|shipping address|no resi|nomor resi|tracking number|alamat pengiriman/i.test(keteranganLower)) continue
        const label = tipe || keterangan || 'Potongan'
        // Filter kolom teks non-biaya di level label (anti-lolos dari filter tipe/keterangan terpisah)
        if (/alamat|pengiriman|shipping address|no resi|nomor resi|tracking number|alamat pengiriman/i.test(String(label).toLowerCase())) continue
        const mapKey = String(label).toLowerCase()
        if (!deductionBreakdownMap[mapKey]) {
          deductionBreakdownMap[mapKey] = { label, amount: 0 }
        }
        deductionBreakdownMap[mapKey].amount += D_TO_NUM(debitVal)
      }
    }

    // 2c: Lazada — hitung selisih bersih ongkir per pesanan setelah semua baris diproses
    if (isLazadaSingleAmount) {
      const netShipping = D_ADD(shippingBuyerTotal, shippingChargedTotal)
      if (netShipping.lessThan(0)) {
        const diffAbs = netShipping.abs()
        shippingDifferenceTotal = D_ADD(shippingDifferenceTotal, diffAbs)
        const shippingMapKey = 'selisih ongkir'
        if (!deductionBreakdownMap[shippingMapKey]) {
          deductionBreakdownMap[shippingMapKey] = { label: 'Selisih Ongkir', amount: 0 }
        }
        deductionBreakdownMap[shippingMapKey].amount += D_TO_NUM(diffAbs)
        const { pn, sku, hargaProduk } = resolveProductInfo(invoice, orderItems)
        productName = productName || pn
        productSku = productSku || sku
        productPrice = productPrice || hargaProduk
        const diffItem = {
          orderId: invoice || '-',
          product: productName || '-',
          sku: productSku || '-',
          resi: '-',
          difference: D_TO_NUM(diffAbs),
          shippingDiffSource: 'Selisih Ongkir',
          type: 'shipping_difference'
        }
        shippingDifferenceItems.push(diffItem)
        claims.push(diffItem)
      }
    }

    if (hasPenjualan && !hasPengembalianDana) {
      totalGross = D_ADD(totalGross, invoiceGross)
      totalOrders += 1
      // Multi-SKU expansion: distribusi proporsional ke setiap SKU dari orderProductMap
      if (orderItems && orderItems.length > 0) {
        const totalOrderAmount = orderItems.reduce((sum, item) => sum + (item.orderAmount || 0), 0)
        let totalUnits = 0
        for (const item of orderItems) {
          const itemQty = item.qty || 1
          const itemAmount = item.orderAmount || 0
          const proportionDec = totalOrderAmount > 0
            ? new Decimal(itemAmount).dividedBy(new Decimal(totalOrderAmount))
            : new Decimal(1).dividedBy(new Decimal(orderItems.length))
          const itemGross = D_TO_NUM(invoiceGross.mul(proportionDec))
          const itemKredit = D_TO_NUM(invoiceKredit.mul(proportionDec))
          const itemDebit = D_TO_NUM(invoiceDebit.mul(proportionDec))
          const pn = item.name || productName || '-'
          const sku = item.sku || productSku || '-'
          const pk = (pn || 'produk-tanpa-nama').toLowerCase().trim().replace(/\s+/g, ' ')
          if (!products[pk]) {
            products[pk] = {
              id: pk, name: pn || '-', sku: sku || '-', orders: 0,
              unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0,
              grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0,
              marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0,
              hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0,
              category: 'normal', recommendedPrice: 0, originalColumns: {},
              uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: 0
            }
          }
          const p = products[pk]
          p.orderId = invoice
          p.orders += 1
          p.uniqueOrders.add(invoice)
          p.unitsSold += itemQty
          p.unitsSoldSuccess += itemQty
          p.grossRevenue = D_TO_NUM(D_ADD(new Decimal(p.grossRevenue || 0), new Decimal(itemGross)))
          p.settlementAmountSuccess = D_TO_NUM(D_ADD(new Decimal(p.settlementAmountSuccess || 0), new Decimal(itemKredit)))
          // Net settlement per SKU = kredit − debit (proporsional), bukan kredit saja
          p.settlementAmount = D_TO_NUM(D_ADD(new Decimal(p.settlementAmount || 0), new Decimal(itemKredit).minus(new Decimal(itemDebit))))
          p.marketplaceFees += itemDebit
          totalUnits += itemQty
        }
        totalUnitsSuccess += totalUnits
      } else if (invoiceSkuItems.length > 0) {
        // Multi-SKU tanpa orderProductMap: buat produk terpisah per SKU
        // dengan proporsi amount dari setiap baris Item Price Credit.
        const totalItemAmount = invoiceSkuItems.reduce((sum, it) => sum + it.amount, 0)
        let totalUnits = 0
        for (const it of invoiceSkuItems) {
          const itemQty = 1 // setiap baris = 1 unit (tidak ada kolom Quantity)
          const itemAmount = it.amount
          const proportionDec = totalItemAmount > 0
            ? new Decimal(itemAmount).dividedBy(new Decimal(totalItemAmount))
            : new Decimal(1).dividedBy(new Decimal(invoiceSkuItems.length))
          const itemGross = D_TO_NUM(invoiceGross.mul(proportionDec))
          const itemKredit = D_TO_NUM(invoiceKredit.mul(proportionDec))
          const itemDebit = D_TO_NUM(invoiceDebit.mul(proportionDec))
          const pn = it.name || '-'
          const sku = it.sku || '-'
          const pk = (pn || 'produk-tanpa-nama').toLowerCase().trim().replace(/\s+/g, ' ')
          if (!products[pk]) {
            products[pk] = {
              id: pk, name: pn, sku: sku, orders: 0,
              unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0,
              grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0,
              marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0,
              hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0,
              category: 'normal', recommendedPrice: 0, originalColumns: {},
              uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: 0
            }
          }
          const p = products[pk]
          p.orderId = invoice
          p.orders += 1
          p.uniqueOrders.add(invoice)
          p.unitsSold += itemQty
          p.unitsSoldSuccess += itemQty
          p.grossRevenue = D_TO_NUM(D_ADD(new Decimal(p.grossRevenue || 0), new Decimal(itemGross)))
          p.settlementAmountSuccess = D_TO_NUM(D_ADD(new Decimal(p.settlementAmountSuccess || 0), new Decimal(itemKredit)))
          p.settlementAmount = D_TO_NUM(D_ADD(new Decimal(p.settlementAmount || 0), new Decimal(itemKredit).minus(new Decimal(itemDebit))))
          p.marketplaceFees += itemDebit
          totalUnits += itemQty
        }
        totalUnitsSuccess += totalUnits
      } else {
        // Fallback single-SKU (tidak ada orderProductMap)
        totalUnitsSuccess += Math.max(invoiceQty || 1, 1)
        const pk = (productName || 'produk-tanpa-nama').toLowerCase().trim().replace(/\s+/g, ' ')
        if (!products[pk]) {
          products[pk] = {
            id: pk, name: productName || '-', sku: productSku || '-', orders: 0,
            unitsSold: 0, unitsSoldSuccess: 0, unitsSoldReturned: 0,
            grossRevenue: 0, settlementAmount: 0, settlementAmountSuccess: 0,
            marketplaceFees: 0, shippingCost: 0, refunds: 0, extraCosts: 0,
            hpp: hppInputs[pk] || 0, hppAutoEstimate: 0, netProfit: 0, netMargin: 0,
            category: 'normal', recommendedPrice: 0, originalColumns: {},
            uniqueOrders: new Set(), packingCostPerUnit: 0, originalIndex: 0
          }
        }
        const p = products[pk]
        p.orderId = invoice
        p.orders += 1
        p.uniqueOrders.add(invoice)
        p.unitsSold += Math.max(invoiceQty || 1, 1)
        p.unitsSoldSuccess += Math.max(invoiceQty || 1, 1)
        p.grossRevenue = D_TO_NUM(D_ADD(new Decimal(p.grossRevenue || 0), invoiceGross))
        p.settlementAmountSuccess = D_TO_NUM(D_ADD(new Decimal(p.settlementAmountSuccess || 0), invoiceKredit))
        p.settlementAmount = D_TO_NUM(D_ADD(new Decimal(p.settlementAmount || 0), invoiceKredit.minus(invoiceDebit)))
        p.marketplaceFees += D_TO_NUM(invoiceDebit)
      }
    }
    if (hasPengembalianDana) {
      totalUnitsReturned += Math.max(invoiceQty || 1, 1)
    }
  }
  const netSettlement = totalKredit.minus(totalDebit)
  const productList = Object.values(products).map(p => {
    // Hitung harga jual dan potongan per pcs untuk tabel Input Modal & Packing
    const units = p.unitsSold || 1
    const grossAmount = units > 0 ? p.grossRevenue / units : 0
    const deductionAmount = units > 0 ? p.marketplaceFees / units : 0
    const settlementAmountPerPcs = units > 0 ? p.settlementAmount / units : 0
    return { ...p, grossAmount, deductionAmount, settlementAmountPerPcs }
  })
  const totalGrossNum = D_TO_NUM(totalGross)
  const netSettlementNum = D_TO_NUM(netSettlement)
  const totalDebitNum = D_TO_NUM(totalDebit)
  const totalRefundCostsNum = D_TO_NUM(totalRefundCosts)
  const shippingDifferenceTotalNum = D_TO_NUM(shippingDifferenceTotal)
  const totalGrossDeductionVal = Math.round(totalDebitNum)
  const summary = {
    totalGross: totalGrossNum,
    rawFileSettlementTotal: netSettlementNum,
    totalGrossDeduction: totalGrossDeductionVal,
    settlementAmount: netSettlementNum,
    totalHpp: productList.reduce((a, p) => a + p.hppTotal, 0),
    totalPacking: productList.reduce((a, p) => a + p.totalPackingProduk, 0),
    totalAdCost: adCost || 0,
    totalRefundCosts: totalRefundCostsNum,
    shippingDifferenceTotal: shippingDifferenceTotalNum,
    shippingDifferenceItems,
    claimAmount: 0,
    totalUnitsSuccess,
    totalUnitsReturned,
    totalOrders,
    returnedOrders: returnedOrders || [],
    deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0)
  }
  return nativeOutput(summary, productList, returnedOrders, claims, summary.deductionBreakdown, detectedColumns, true)
}

function dispatchParseReport(rows, mapping, headers, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, adjustmentRows = [], orderProductMap = {}) {
  // === Deteksi Format Mutasi Saldo Vertikal (Ledger Mode) ===
  // Header: Tipe Transaksi, Keterangan, Nomor Invoice, Kredit (Rp), Debit (Rp), Saldo Akhir (Rp)
  // Deteksi untuk semua marketplace agar file mutasi saldo dikirim ke processLedgerMode
  const allRowHeaders = rows.length > 0 ? Object.keys(rows[0] || {}) : []
  const headerSet = new Set(allRowHeaders.map(h => String(h || '').toLowerCase().trim()))
  const hasTipeTransaksi = [...headerSet].some(h =>
    h.includes('tipe transaksi') || h.includes('jenis transaksi') || h.includes('transaction type') || h.includes('tipe')
  )
  const hasKredit = [...headerSet].some(h => h.includes('kredit') || h.includes('credit'))
  const hasDebit = [...headerSet].some(h => h.includes('debit'))
  const hasSaldo = [...headerSet].some(h => h.includes('saldo akhir') || h.includes('saldo (rp)') || h.includes('balance') || h.includes('saldo'))

  // Lazada Account Statement single-amount format: headers contain
  // 'fee name'/'transaction type' + 'amount (include tax)'/'amount' + order id column,
  // but no kredit/debit/saldo.
  const hasLazadaFeeName = [...headerSet].some(h =>
    h.includes('fee name') || h.includes('fee description') || h.includes('transaction type') ||
    h.includes('tipe transaksi') || h.includes('jenis transaksi') || h.includes('keterangan transaksi')
  )
  const hasLazadaAmount = [...headerSet].some(h =>
    h.includes('amount (include tax)') || h.includes('amount') || h.includes('total nominal') ||
    h.includes('nilai transaksi') || h.includes('total amount') || h.includes('gross amount') ||
    h.includes('net amount') || h.includes('nominal')
  )
  const hasLazadaOrderId = [...headerSet].some(h =>
    h.includes('order no') || h.includes('order number') || h.includes('order id') ||
    h.includes('order reference') || h.includes('reference id') || h.includes('transaction id') ||
    h.includes('order adjustment id') || h.includes('order/adjustment id') ||
    h.includes('no. pesanan') || h.includes('no pesanan') || h.includes('nomor pesanan') ||
    h.includes('pesanan id') || h.includes('id pesanan') || h.includes('id order') ||
    h.includes('no order') || h.includes('nomor order') || h.includes('no pemesanan') ||
    h.includes('nomor pemesanan') || h.includes('nomor invoice') || h.includes('no invoice') ||
    h.includes('invoice')
  )
  const isLazadaSingleAmount = hasLazadaFeeName && hasLazadaAmount && hasLazadaOrderId

  if (hasTipeTransaksi && hasKredit && hasDebit && hasSaldo) {
    return processLedgerMode(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, orderProductMap)
  }

  if (isLazadaSingleAmount) {
    return processLedgerMode(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, orderProductMap)
  }

  const marketplace = detectMarketplace(headers || [])
  try {
    switch (marketplace) {
      case 'shopee': return nativeParseShopee(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, orderProductMap)
      case 'tiktok': return nativeParseTikTok(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, adjustmentRows, orderProductMap)
      case 'tokopedia': return nativeParseTokopedia(rows, mapping, headers, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost, orderProductMap)
      case 'lazada': return nativeParseLazada(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
      case 'bukalapak': return nativeParseBukalapak(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
      case 'blibli': return nativeParseBlibli(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
      case 'zalora': return nativeParseZalora(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
      case 'generic':
      default: return nativeParseGeneric(rows, mapping, hppInputs, targetProfit, packingCost, packingCostPerProduct, adCost)
    }
  } catch (err) {
    console.error(`[DISPATCH PARSE ERROR] marketplace=${marketplace} | error=${err.message || String(err)} | rows=${rows.length || 0} | headers=${JSON.stringify(headers || [])}`)
    return nativeOutput(
      { totalGross: 0, totalGrossDeduction: 0, settlementAmount: 0, totalHpp: 0, totalPacking: 0, totalAdCost: adCost || 0, totalRefundCosts: 0, shippingDifferenceTotal: 0, claimAmount: 0, totalUnitsSuccess: 0, totalUnitsReturned: 0, totalOrders: 0, returnedOrders: [], deductionBreakdown: [] },
      [], [], [], [], [], true
    )
  }
}

/**
 * Build orderProductMap dari file-file ORDER (All Orders / Daftar Pesanan).
 * Mengembalikan Map<normalizedOrderId, Array<{name, sku, qty, variation, ...}>>.
 */
function buildOrderProductMap(allUploadedFiles, marketplace) {
  const orderProductMap = new Map()
  const ORDER_COLUMN_ALIASES = {
    orderId: ['order id', 'order number', 'order sn', 'no. pesanan', 'no pesanan', 'nomor pesanan', 'no order', 'nomor order', 'id pesanan', 'id order', 'transaction id', 'reference id', 'orderid', 'pesanan id', 'no pemesanan', 'order id shopee', 'order id tiktok', 'order id tokopedia', 'order id lazada', 'order id bukalapak', 'nomor invoice', 'no invoice', 'invoice'],
    productName: ['product name', 'item name', 'product title', 'item title', 'nama produk', 'nama barang', 'nama item', 'judul produk', 'judul barang', 'goods name', 'merchandise name', 'produk', 'item', 'barang', 'nama produk shopee', 'nama produk tiktok', 'nama produk tokopedia', 'nama produk lazada', 'sku name', 'sku penjual'],
    sku: ['seller sku', 'sku', 'merchant sku', 'product sku', 'item sku', 'sku variasi', 'variation sku', 'kode sku', 'kode barang', 'kode produk', 'kode item', 'item code', 'product code', 'barcode', 'ean', 'upc', 'sku id', 'nomor sku', 'sku toko', 'tiktok sku', 'shopee sku', 'lazada sku', 'blibli sku', 'merchant sku blibli', 'sku induk'],
    quantity: ['quantity', 'qty', 'item quantity', 'sku quantity', 'jumlah', 'qty terjual', 'jumlah terjual', 'terjual', 'sold qty', 'quantity sold', 'order qty', 'item qty', 'pcs', 'jumlah pcs', 'jumlah unit', 'jumlah produk dibeli'],
    variation: ['variation', 'varian', 'variant', 'sku variasi', 'variasi', 'option', 'opsi', 'varian produk'],
    orderAmount: ['order amount', 'total order amount', 'total settlement amount', 'gross product sales', 'total product sales', 'sku subtotal before discount', 'harga total', 'total harga', 'item amount', 'harga awal', 'harga awal (rp)', 'harga jual (rp)', 'harga awal produk (rp)', 'harga jual produk (rp)', 'harga awal produk', 'harga awal produk (idr)', 'harga awal (idr)'],
    shippingFeeAfterDiscount: ['shipping fee after discount', 'ongkir setelah diskon', 'biaya pengiriman setelah diskon', 'shipping fee net', 'ongkir bersih'],
    skuUnitOriginalPrice: ['sku unit original price', 'harga asli satuan sku', 'original unit price', 'harga satuan asli', 'unit original price', 'unit price', 'harga satuan', 'paid price'],
    diskonProduk: ['diskon produk', 'diskon item', 'produk diskon', 'item discount', 'diskon produk (idr)', 'diskon produk idr'],
    orderAmount: ['order amount', 'total order amount', 'total settlement amount', 'gross product sales', 'total product sales', 'sku subtotal before discount', 'harga total', 'total harga', 'item amount', 'harga awal', 'harga awal (rp)', 'harga jual (rp)', 'harga awal produk (rp)', 'harga jual produk (rp)', 'harga awal produk', 'harga awal produk (idr)', 'harga awal (idr)'],
  }

  const resolveCol = (row, key, aliasList) => {
    const lcAliases = aliasList.map(a => String(a).toLowerCase().trim())
    for (const colKey of Object.keys(row)) {
      const low = String(colKey || '').toLowerCase().trim()
      if (lcAliases.includes(low)) return row[colKey]
      const v1 = low.replace(/_/g, ' ')
      const v2 = low.replace(/\s+/g, '_')
      const v3 = low.replace(/[^a-z0-9]/g, '')
      if (lcAliases.includes(v1) || lcAliases.includes(v2) || lcAliases.includes(v3)) return row[colKey]
    }
    return undefined
  }

  // Kata kunci untuk deteksi baris deskripsi bantuan (helper text) di file Order TikTok Shop
  const DESC_ROW_KEYWORDS = [
    'platform unique order id', 'unique order id', 'description for',
    'order id', 'product name', 'item name', 'goods name', 'sku name',
    'seller sku', 'quantity', 'variation', 'variant', 'order date',
    'created time', 'order amount', 'total amount', 'shipping fee',
  ]

  const isDescriptionRow = (oid) => {
    const oidLower = String(oid || '').toLowerCase().trim()
    if (!oidLower) return true
    // Jika orderId cocok dengan kata kunci header/deskripsi, skip baris ini
    if (DESC_ROW_KEYWORDS.some(kw => oidLower.includes(kw))) return true
    // Jika orderId terlihat seperti teks deskripsi (terlalu panjang atau mengandung karakter non-ID)
    if (oidLower.length > 100) return true
    return false
  }

  for (const ofile of (allUploadedFiles || [])) {
    if (ofile.role !== 'ORDER') continue
    const { records: orecords, mapping: omapping } = ofile
    if (!orecords || !omapping) continue
    for (const row of orecords) {
      const oid = resolveCol(row, 'orderId', ORDER_COLUMN_ALIASES.orderId)
      if (!oid) continue
      // Filter baris deskripsi bantuan (helper text) pada file Order TikTok Shop
      if (isDescriptionRow(oid)) continue
      const normOid = normalizeOrderId(oid)
      const pn = resolveCol(row, 'productName', ORDER_COLUMN_ALIASES.productName) || ''
      const sku = resolveCol(row, 'sku', ORDER_COLUMN_ALIASES.sku) || '-'
      const qtyRaw = resolveCol(row, 'quantity', ORDER_COLUMN_ALIASES.quantity)
      const qty = qtyRaw !== undefined ? Math.max(1, parseInt(qtyRaw) || 1) : 1
      const vari = resolveCol(row, 'variation', ORDER_COLUMN_ALIASES.variation) || ''
      const shippingFeeAfterDiscountRaw = resolveCol(row, 'shippingFeeAfterDiscount', ORDER_COLUMN_ALIASES.shippingFeeAfterDiscount)
      const shippingFeeAfterDiscount = shippingFeeAfterDiscountRaw !== undefined ? parseNumberUniversal(shippingFeeAfterDiscountRaw) : 0
      const skuUnitOriginalPriceRaw = resolveCol(row, 'skuUnitOriginalPrice', ORDER_COLUMN_ALIASES.skuUnitOriginalPrice)
      const skuUnitOriginalPrice = skuUnitOriginalPriceRaw !== undefined ? parseNumberUniversal(skuUnitOriginalPriceRaw) : 0
      const diskonProdukRaw = resolveCol(row, 'diskonProduk', ORDER_COLUMN_ALIASES.diskonProduk)
      const diskonProduk = diskonProdukRaw !== undefined ? parseNumberUniversal(diskonProdukRaw) : 0
      if (!orderProductMap.has(normOid)) orderProductMap.set(normOid, [])
      const orderAmtRaw = resolveCol(row, 'orderAmount', ORDER_COLUMN_ALIASES.orderAmount);
      const orderAmount = orderAmtRaw !== undefined ? parseNumberUniversal(orderAmtRaw) || 0 : 0;
      // Tidak memindai kolom file Order ke deductionBreakdown (hanya file Settlement/Mutasi Saldo
      // yang menentukan potongan via kolom Debit). Hindari kolom non-biaya seperti Alamat Pengiriman
      // dan Nilai Kupon Toko masuk ke tabel Pecahan Potongan.
      orderProductMap.get(normOid).push({
        name: String(pn).trim(),
        sku: String(sku).trim(),
        qty,
        variation: String(vari).trim(),
        originalOrderId: String(oid).trim(),
        orderAmount,
        shippingFeeAfterDiscount,
        skuUnitOriginalPrice,
        diskonProduk,
      })
    }
  }
  return orderProductMap
}

/**
 * Kelompokkan produk berdasarkan SKU unik (atau Nama Produk jika SKU kosong).
 * Semua transaksi dengan SKU sama digabung menjadi 1 baris, qty dan nominal diakumulasikan.
 * 
 * @param {object} result - Hasil parse dari dispatchParseReport
 * @param {Map} orderMap - Map<orderId, Array<orderItem>> dari buildOrderProductMap
 * @param {boolean} hasOrderFiles - Apakah ada file Order
 * @param {object} deductionBreakdownMap - Map label -> { label, amount } untuk Pecahan Potongan
 */
function applyAutoMergeAndGrouping(result, orderMap, hasOrderFiles, deductionBreakdownMap) {
  const products = result.products || []
  const byKey = {}
  const processedOrderItemKeys = new Set() // hindari double-count potongan pada multi-SKU order

  for (const p of products) {
    // Grup berdasarkan SKU unik (atau Nama Produk jika SKU kosong),
    // tidak per Order ID, agar satu SKU muncul sebagai satu baris saja.
    const skuKey = p.sku && p.sku !== '-' ? `SKU::${p.sku}` : `NAME::${String(p.name || '').toLowerCase()}`

    if (!byKey[skuKey]) {
      byKey[skuKey] = { ...p, unitsSold: 0, grossRevenue: 0, settlementAmount: 0, marketplaceFees: 0, refunds: 0, uniqueOrders: new Set() }
    }
    const acc = byKey[skuKey]

    // Tentukan unit yang akan ditambahkan: prioritas qty dari file Order (asli),
    // fallback ke unitsSold dari file Settlement jika tidak ada data Order.
    let unitsToAdd = 0
    let matchedItem = null
    let orderItems = []
    if (hasOrderFiles && p.orderId && orderMap && orderMap.has(p.orderId)) {
      orderItems = orderMap.get(p.orderId)
      // Cari SEMUA order item yang cocok dengan SKU atau nama produk ini
      // (bukan hanya satu item) agar kuantitas multi-baris dalam satu pesanan
      // dapat diakumulasikan dengan benar.
      matchedItems = orderItems.filter(oi =>
        (p.sku && p.sku !== '-' && oi.sku && oi.sku !== '-' && oi.sku === p.sku) ||
        (p.name && oi.name && String(oi.name).trim() === String(p.name).trim())
      )
      // Jika tidak ada yang cocok dengan SKU/nama, gunakan semua item dalam order (fallback)
      if (matchedItems.length === 0) matchedItems = orderItems
      // Jumlahkan qty dari semua item yang cocok (bukan hanya satu baris)
      unitsToAdd = matchedItems.reduce((sum, oi) => sum + (oi.qty || 0), 0)
      if (unitsToAdd === 0) unitsToAdd = p.unitsSold || 0
      // Catat kolom potongan dari semua baris order yang diekspansi ke deductionBreakdownMap
      // (hindari double-count pada multi-SKU order dengan processedOrderItemKeys)
      matchedItems.forEach((matchedItem, mi) => {
        if (!matchedItem || !matchedItem._deductions) return
        const itemKey = `${p.orderId}::${mi}`
        if (!processedOrderItemKeys.has(itemKey)) {
          processedOrderItemKeys.add(itemKey)
          for (const [colName, val] of Object.entries(matchedItem._deductions)) {
            const labelKey = String(colName || '').toLowerCase()
            if (!deductionBreakdownMap[labelKey]) {
              deductionBreakdownMap[labelKey] = { label: colName, amount: 0 }
            }
            deductionBreakdownMap[labelKey].amount += val
          }
        }
      })
    } else {
      unitsToAdd = p.unitsSold || 0
    }

    acc.unitsSold += unitsToAdd
    acc.grossRevenue += (p.grossRevenue || 0)
    acc.settlementAmount += (p.settlementAmount || 0)
    acc.marketplaceFees += (p.marketplaceFees || 0)
    acc.refunds += (p.refunds || 0)
    if (p.orderId) acc.uniqueOrders.add(p.orderId)
    if (p.uniqueOrders) {
      for (const oid of p.uniqueOrders) acc.uniqueOrders.add(oid)
    }
    // Isi nama produk asli dari order data jika masih generic
    if (hasOrderFiles && p.orderId && orderMap && orderMap.has(p.orderId)) {
      const orderItems = orderMap.get(p.orderId)
      const namedItem = orderItems.find(oi => oi.name && oi.name.trim() !== '')
      if (namedItem && (!acc.name || acc.name === 'Produk Tanpa Nama' || acc.name.startsWith('Pesanan #'))) {
        acc.name = namedItem.name
      }
      const skuItem = orderItems.find(oi => oi.sku && oi.sku !== '-')
      if (skuItem && (!acc.sku || acc.sku === '-')) {
        acc.sku = skuItem.sku
      }
    }
  }

  // Perbarui deductionBreakdown dan totalGrossDeduction di summary
  // totalGrossDeduction harus selalu pakai rumus mutlak: Total Omzet Kotor - Total Dana Bersih Cair
  // agar kartu Saldo Terverifikasi 100% cocok (selisih 0). Jangan gunakan jumlah
  // deductionBreakdownMap karena itu bisa melebihi selisih aktual setelah penambahan
  // potongan dari orderProductMap.
  result.summary.deductionBreakdown = Object.values(deductionBreakdownMap).filter(d => d.amount > 0)
  result.summary.totalGrossDeduction = Math.round(Math.max(0, result.summary.totalGross - result.summary.settlementAmount));

  result.products = Object.values(byKey).map(p => ({
    ...p,
    uniqueOrders: Array.from(p.uniqueOrders || [])
  }))
}

module.exports = {
  normalizeHeader,
  smartMapHeaders,
  parseNumberUniversal,
  formatRupiah,
  formatPercent,
  findHeaderRow,
  scanAllSheets,
  validateExcelFile,
  NON_EXCEL_WARNING_MESSAGE,
  parseExcelFile,
  parseHppFile,
  DEFAULT_HPP_RATIO,
  DEFAULT_TARGET_PROFIT,
  FAKE_STAR_MARGIN_THRESHOLD,
  calculateRecommendedPrice,
  generateMassUpdateExcel,
  calculateAnalysis,
  isNonFinancialColumn,
  detectMarketplace,
  nativeParseShopee,
  nativeParseTikTok,
  nativeParseTokopedia,
  nativeParseTokopediaHybrid,
  nativeParseBukalapak,
  nativeParseLazada,
  nativeParseBlibli,
  nativeParseZalora,
  nativeParseGeneric,
  dispatchParseReport,
  getMarketplaceAliases,
  getMarketplaceColumnNames,
  getMarketplaceNames,
  normalizeOrderId,
  buildOrderProductMap,
  applyAutoMergeAndGrouping
};




