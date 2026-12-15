// @ts-nocheck
﻿/* ============================================================================
   KAMUS RAKASASA 10 GENERASI - "Tahan Banting 10 Generasi"
   Alias kolom untuk seluruh marketplace Indonesia & global
   (Shopee, TikTok Shop, Tokopedia, Lazada, Bukalapak, Blibli, Zalora
   serta software akuntansi / POS / ERP) dan aturan pola akar kata.
   ============================================================================ */

const PUNCTUATION_RE = /[_\-/\.:;#*\[\]()]/g

/* ---------- 1. Normalisasi Berlapis Sebelum Pencocokan ---------- */

/**
 * Kompatibilitas mundur: mengembalikan cleanFull (string).
 * Seluruh teks dibersihkan termasuk teks di dalam tanda kurung (ÔÇª).
 * @param {string} h
 */
function normalizeHeader(h) {
  return normalizeHeaderDeep(h).cleanFull
}

/**
 * Dual-version normalisasi.
 *   cleanFull : seluruh teks bersih, isi kurung (ÔÇª) dipertahankan.
 *   cleanBase : teks utama, seluruh isi kurung (ÔÇª) dihilangkan.
 *   original  : nama header asli (trim).
 * @param {string | null | undefined} h
 */
function normalizeHeaderDeep(h) {
  const original = String(h ?? '').trim()
  const lowered = original.toLowerCase()
  // cleanFull: tanda baca (termasuk kurung) -> spasi; isi kurung dipertahankan
  let cleanFull = lowered.replace(PUNCTUATION_RE, ' ').replace(/\s+/g, ' ').trim()
  // cleanBase: hapus isi kurung (ÔÇª), lalu bersihkan tanda baca sisa
  let cleanBase = lowered
    .replace(/\([^)]*\)/g, ' ')
    .replace(PUNCTUATION_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return { cleanFull, cleanBase, original }
}

/* ---------- 2. Skor pencocokan ---------- */

/**
 * Menghitung skor kecocokan antara header dan alias.
 * @param {string} header
 * @param {string} alias
 */
function scoreMatch(header, alias) {
  if (!header || !alias) return 0
  if (header === alias) return 100
  if (header.includes(alias)) return 85
  if (alias.includes(header)) return 70

  const hWords = header.split(' ').filter(Boolean)
  const aWords = alias.split(' ').filter(Boolean)

  const overlap = hWords.filter(w => aWords.includes(w)).length
  if (overlap > 0) return 60 + overlap * 5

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

/* ---------- 3. Kamus raksasa 10 generasi ---------- */

const ALIASES = {}

function _add(key, list) {
  if (!ALIASES[key]) ALIASES[key] = []
  for (const a of list) {
    const na = String(a).toLowerCase().replace(/\s+/g, ' ').trim()
    const alreadyExists = ALIASES[key].some(x => String(x).toLowerCase().replace(/\s+/g, ' ').trim() === na)
    if (!alreadyExists) ALIASES[key].push(a)
  }
}

// --- orderId (No. Pesanan / Transaksi) ---
_add('orderId', [
  'no pesanan', 'nomor pesanan', 'no order', 'nomor order', 'order id', 'order number',
  'order sn', 'order adjustment id', 'order/adjustment id', 'adjustment id', 'id pesanan',
  'id order', 'id transaksi', 'no transaksi', 'nomor transaksi', 'transaction id',
  'transaction number', 'trx id', 'no invoice', 'nomor invoice', 'invoice id',
  'invoice number', 'no faktur', 'nomor faktur', 'faktur id', 'no resi', 'nomor resi',
  'awb', 'tracking number', 'no airway bill', 'kode pesanan', 'kode order',
  'kode transaksi', 'kode invoice', 'reference id', 'no referensi', 'sub order id',
  'parent order id', 'package id', 'no. pesanan', 'nomer pesanan', 'orderid', 'invoice',
  'pesanan id', 'no pemesanan', 'order id shopee', 'order id tiktok', 'order id tokopedia',
  'order id lazada', 'order id bukalapak', 'invoice no', 'order reference', 'referensi pesanan',
  'id tagihan', 'nomor tagihan', 'total harga', 'harga total', 'grand total', 'total bayar',
  // Alias TikTok Shop (Order / Adjustment ID) - variasi tambahan
  'order / adjustment id', 'id pesanan/penyesuaian',
  // Alias Blibli (Nomor Pesanan / Paket)
  'nomor pesanan blibli', 'no. paket', 'package no', 'no paket', 'merchant code',
  // Alias Zalora (Order Number / No)
  'order number zalora', 'order no zalora',
  // Alias Lazada (Order ID)
  'order id lazada', 'order number lazada', 'order no lazada',
  // Alias Shopee (Order ID)
  'order id shopee', 'no. pesanan shopee', 'nomor pesanan shopee',
  // Alias Tokopedia (Order ID)
  'order id tokopedia', 'no. invoice tokopedia', 'nomor invoice tokopedia',
  'no invoice', 'nomor invoice', 'invoice', 'nomor inv', 'no inv',
  'nomor pesanan', 'no pesanan', 'order number', 'order no',
])

// --- status (Status Pesanan / Order Status) ---
_add('status', [
  'status pesanan', 'status order', 'status transaksi', 'status settlement',
  'status penyelesaian', 'status pengiriman', 'status pembayaran', 'order status',
  'transaction status', 'settlement status', 'delivery status',
  'keterangan pesanan', 'keterangan transaksi', 'kondisi pesanan', 'state', 'order state',
  // Alias Blibli Status (Sukses / Retur / Batal)
  'terkirim', 'selesai', 'delivered', 'completed', 'settled', 'dikembalikan', 'retur', 'returned', 'refunded', 'pengembalian', 'dibatalkan', 'batal', 'canceled', 'cancelled', 'failed',
  // Alias Zalora Status
  'completed', 'canceled'
])

// --- feeKeywords (Kata kunci potongan/beban per marketplace) ---
_add('feeKeywords', [
  // Blibli fee keywords
  'potongan komisi blibli', 'commission fee blibli', 'biaya layanan blibli',
  'fulfillment fee blibli', 'subsidi ongkir blibli', 'shipping subsidy blibli',
  // Zalora fee keywords
  'commission zalora', 'payment fee zalora', 'shipping fee zalora',
  'fulfillment fee zalora'
])

// --- transactionType (Tipe Transaksi / Type) ---
_add('transactionType', [
  'type', 'transaction type', 'order type', 'jenis transaksi', 'jenis pesanan', 'tipe transaksi'
])

// --- sku (SKU / Kode Barang / Variasi) ---
_add('sku', [
  'sku', 'seller sku', 'sku induk', 'parent sku', 'sku variasi', 'variation sku',
  'sku referensi', 'nomor referensi sku', 'kode sku', 'kode barang', 'kode produk',
  'kode item', 'kode artikel', 'item code', 'product code', 'article code',
  'merchant sku', 'shop sku', 'lazada sku', 'tiktok sku', 'shopee sku', 'barcode',
  'ean', 'upc', 'kode gudang', 'kodebarang', 'product sku', 'item sku', 'kode varian',
  'variant sku', 'sku id', 'nomor sku', 'sku toko',
  'nomor sku tokopedia', 'sku toko tokopedia',
  // Alias Blibli (Merchant SKU / Blibli SKU / SKU / Varian)
  'merchant sku blibli', 'blibli sku', 'sku', 'varian', 'variation', 'variant',
  // Alias Zalora (Seller SKU / Zalora SKU)
  'seller sku zalora', 'zalora sku'
])

// --- productName (Nama Produk / Barang) ---
_add('productName', [
  'nama produk', 'judul produk', 'nama barang', 'judul barang', 'nama item',
  'judul item', 'product name', 'item name', 'product title', 'item title',
  'goods name', 'merchandise name', 'nama artikel', 'deskripsi produk',
  'product description', 'nama variasi', 'variation', 'variant name', 'varian',
  'nama menu', 'nama paket', 'namaproduk', 'produk', 'item', 'barang',
  'nama item produk', 'nama barang terjual', 'sku produk', 'barang yang dijual',
  'nama produk shopee', 'nama produk tiktok', 'nama produk tokopedia',
  'nama produk lazada', 'nama produk bukalapak', 'judul barang', 'produk tokopedia',
  // Alias Blibli (Nama Produk)
  'nama produk blibli', 'nama produk', 'product name', 'item name',
  // Alias Zalora (Item Name / Product Name)
  'item name zalora',
  // Alias TikTok Shop (Nama Produk & SKU Name untuk Auto-Merge)
  'sku name', 'sku penjual',
  // Alias Lazada (Nama Produk)
  'item name lazada', 'product name lazada', 'nama barang lazada',
  // Alias Shopee (Nama Produk)
  'nama barang shopee', 'produk shopee', 'item shopee',
  // Alias Tokopedia (Nama Produk)
  'nama barang tokopedia', 'produk tokopedia', 'item tokopedia',
  'nama produk tokopedia', 'tipe produk tokopedia', 'varian tokopedia',
  // Alias Blibli (Nama Produk)
  'nama barang blibli', 'produk blibli', 'item blibli',
])

// --- quantity (Kuantitas / Jumlah Terjual) ---
_add('quantity', [
  'jumlah', 'qty', 'quantity', 'kuantitas', 'jumlah terjual', 'qty terjual',
  'unit terjual', 'total terjual', 'barang terjual', 'produk terjual',
  'sold qty', 'quantity sold', 'order qty', 'item qty', 'banyaknya',
  'jumlah barang', 'jumlah produk', 'jumlah item', 'total unit', 'total qty',
  'pcs', 'jumlah pcs', 'jumlah unit', 'pcs terjual', 'jumlah order',
  'jumlah pembelian', 'qty order', 'terjual',
  // Alias TikTok Shop (Kuantitas)
  'item quantity', 'sku quantity',
  // Alias Blibli (Jumlah / Qty)
  'jumlah blibli', 'qty blibli', 'jumlah', 'qty', 'quantity', 'kuantitas',
  // Alias Zalora (Quantity / Qty)
  'quantity zalora', 'qty zalora'
])

// --- productPrice / grossSales (Omzet Kotor / Harga Produk) ---
_add('productPrice', [
  'omzet kotor', 'omzet kotor produk', 'penjualan kotor', 'total penjualan',
  'total penjualan kotor', 'harga asli produk', 'harga jual produk', 'harga satuan',
  'harga produk', 'total harga produk', 'subtotal produk', 'subtotal sebelum diskon',
  'subtotal setelah diskon', 'subtotal pesanan', 'total pembayaran pembeli',
  'total dibayar pembeli', 'nilai pesanan', 'nominal pesanan', 'gross sales',
  'gross revenue', 'total revenue', 'product price', 'unit price', 'item price',
  'selling price', 'original price', 'subtotal before seller discounts',
  'subtotal after seller discounts', 'order amount', 'merchandise subtotal',
  'product subtotal', 'sales amount', 'gross product sales', 'total product sales',
  'unit retail price', 'retail price', 'paid price', 'harga jual', 'price', 'harga',
  'harga jual produk', 'harga jual satuan', 'harga unit', 'harga barang',
  'harga jual barang', 'harga bayar', 'harga pembeli', 'harga penjualan',
  'harga jual satuan produk', 'harga produkn', 'harga asli', 'total harga barang',
  'total harga jual', 'total belanja',
  // Alias TikTok Shop (Omzet Kotor / Gross Sales)
  'total pendapatan', 'sku subtotal before discount', 'sku unit original price', 'harga asli satuan sku',
  // Alias Blibli (Harga Jual / Gross Sales / Total Harga Jual / Harga Satuan)
  'harga jual blibli', 'gross sales blibli', 'total harga jual blibli',
  'harga satuan', 'harga satuan (rp)', 'unit price', 'item price',
  'total harga produk', 'total harga produk (rp)', 'total product price', 'gross amount',
  // Alias Zalora (Unit Price / Paid Price / Item Price)
  'unit price zalora', 'paid price zalora', 'item price zalora',
  // Alias Tokopedia (Harga Produk / Omzet Kotor)
  'harga awal', 'harga jual (rp)', 'total penjualan (rp)',
  'harga jual tokopedia', 'harga produk tokopedia', 'total penjualan tokopedia',
  'diskon produk', 'diskon produk tokopedia',
])

// --- settlementAmount (Dana Bersih Cair / Penghasilan) ---
_add('settlementAmount', [
  'total penghasilan', 'penghasilan bersih', 'penghasilan penjual', 'dana cair',
  'dana bersih', 'dana bersih cair', 'total dana cair', 'total dana cair bersih',
  'dana dilepas', 'total dana dilepas', 'dana masuk', 'dana masuk saldo',
  'dana masuk rekening', 'total pencairan', 'nilai pencairan', 'pembayaran bersih',
  'total diterima', 'diterima penjual', 'penerimaan', 'total penerimaan', 'diterima',
  'net sales', 'net revenue', 'net income', 'net profit', 'net settlement',
  'total settlement', 'total settlement amount', 'settlement amount',
  'release amount', 'payout amount', 'net payout', 'remittance', 'net remittance',
  'seller payout', 'final settlement', 'transfer amount', 'net settlement amount',
  'total payout amount', 'pendapatan marketplace', 'pendapatan toko',
  // Alias bahasa Indonesia TikTok Shop (Dana Cair / Penyelesaian)
  'total jumlah penyelesaian', 'jumlah penyelesaian',
  'penghasilan toko', 'total dana diterima', 'jumlah dana', 'dana remit',
  'dana remit seller', 'total remit', 'pencairan dana', 'uang masuk',
  'transfer ke rekening', 'saldo akhir', 'pendapatan akhir', 'pendapatan bersih',
  'pendapatan netto', 'estimated total income', 'est total income', 'total income',
  // Alias Blibli (Dana Diterima / Net Settlement / Total Diterima)
  'dana diterima blibli', 'net settlement blibli', 'total diterima blibli',
  'total dana diterima / settlement', 'total dana diterima', 'settlement amount', 'total settlement', 'net payout', 'pendapatan bersih',
  // Alias Zalora (Payout Amount / Net Payout / Settlement Amount)
  'payout amount zalora', 'net payout zalora', 'settlement amount zalora',
  // Alias TikTok Shop (Dana Bersih Cair)
  'jumlah cair',
  // Alias Lazada (Dana Cair / Settlement)
  'payout amount lazada', 'settlement amount lazada', 'total income lazada',
  // Alias Shopee (Dana Cair / Settlement)
  'total penghasilan shopee', 'total income shopee', 'settlement amount shopee',
  // Alias Tokopedia (Dana Cair / Settlement)
  'total pendapatan tokopedia', 'total income tokopedia', 'settlement amount tokopedia',
  // Alias Blibli (Dana Cair / Settlement)
  'total dana diterima blibli', 'settlement amount blibli',
])

// --- discount (Diskon Produk / Potongan Harga) ---
_add('discount', [
  'diskon', 'diskon produk', 'diskon penjualan', 'potongan diskon', 'diskon nominal',
  'diskon penjual', 'diskon seller', 'promo penjual', 'potongan harga',
  'harga setelah diskon', 'nominal diskon', 'diskon produk tokopedia',
  'diskon produk (rp)', 'total diskon produk', 'diskon dari penjual',
  'diskon dari shopee', 'paket diskon', 'bundle deal discount',
])

// --- voucherCode (Kode Voucher / Kupon) ---
_add('voucherCode', [
  'kode voucher', 'voucher code', 'kode kupon', 'kupon kode', 'kode kupon toko',
  'kode voucher toko', 'kode promo', 'kode voucher pembeli',
])

// --- voucherType (Jenis Voucher / Tipe Kupon) ---
_add('voucherType', [
  'jenis kupon', 'jenis kupon toko', 'tipe voucher', 'tipe kupon', 'voucher type',
  'jenis voucher', 'jenis voucher toko',
])

// --- buyer (Nama Pembeli / Pelanggan) ---
_add('buyer', [
  'nama pembeli', 'nama pelanggan', 'pembeli', 'customer', 'buyer',
  'nama customer', 'nama pembeli tokopedia',
])

// --- recipient (Nama Penerima) ---
_add('recipient', [
  'nama penerima', 'penerima', 'recipient', 'nama penerima tokopedia',
])

// --- address (Alamat Pengiriman) ---
_add('address', [
  'alamat pengiriman', 'alamat', 'alamat lengkap', 'alamat tujuan',
  'alamat penerima', 'alamat pembeli',
])

// --- city (Kota) ---
_add('city', [
  'kota', 'kabupaten', 'kota pembeli', 'kota penerima', 'city',
])

// --- province (Provinsi) ---
_add('province', [
  'provinsi', 'provinsi pembeli', 'provinsi penerima', 'province',
])

// --- courier (Nama Kurir / Ekspedisi) ---
_add('courier', [
  'nama kurir', 'kurir', 'ekspedisi', 'jasa kirim', 'courier',
  'nama kurir tokopedia', 'jasa pengiriman',
])

// --- variation (Tipe Produk / Varian) ---
_add('variation', [
  'tipe produk', 'varian', 'variasi', 'variation', 'variant', 'opsi',
  'option', 'sku variasi', 'varian produk', 'tipe produk tokopedia',
])

// --- orderDate (Tanggal / Waktu Pesanan) ---
_add('orderDate', [
  'tanggal', 'date', 'waktu', 'time', 'order created time', 'waktu pesanan dibuat',
  'order settled time', 'waktu penyelesaian', 'statement date', 'tanggal laporan',
  'paid time', 'tanggal pembayaran', 'waktu pembayaran', 'order creation date',
  'order complete time', 'release time'
])

// --- shippingBuyer (Ongkir dibayar pembeli) ---
_add('shippingBuyer', [
  'ongkir dibayar pembeli', 'ongkir pembeli', 'biaya kirim dibayar pembeli',
  'ongkos kirim pembeli', 'customer shipping fee', 'buyer shipping fee',
  'shipping fee paid by buyer', 'shipping paid by customer', 'pendapatan ongkir',
  // Alias bahasa Indonesia TikTok Shop (Customer Shipping Fee)
  'biaya pengiriman pembeli',
  // Alias TikTok Shop (Customer Shipping Fee)
  'customer shipping fee',
  // Alias TikTok Shop (Buyer Paid Shipping Fee / Shipping Fee Subsidy)
  'buyer paid shipping fee', 'shipping fee subsidy', 'subsidi ongkir'
])

// --- shippingActual (Ongkir aktual / ditanggung penjual) ---
_add('shippingActual', [
  'ongkir aktual', 'ongkir aktual ekspedisi', 'ongkir ekspedisi', 'ongkir kurir',
  'ongkir sesungguhnya', 'biaya kirim aktual', 'ongkos kirim dibebankan ke penjual',
  'ongkir ditanggung penjual', 'actual shipping fee', 'seller shipping fee',
  'shipping fee paid by seller', 'courier shipping fee', 'est shipping fee',
  'ongkir yang diteruskan oleh shopee ke jasa kirim', 'ongkir diteruskan',
  // Alias bahasa Indonesia TikTok Shop (Actual Shipping Fee)
  'biaya pengiriman atual', 'biaya pengiriman aktual',
  // Alias TikTok Shop (Actual Shipping Fee)
  'actual shipping fee'
])

// --- platform shipping fee discount (Diskon Ongkir Platform) ---
_add('platformShippingFeeDiscount', [
  'platform shipping fee discount', 'diskon ongkir platform', 'potongan ongkir platform',
  'platform shipping discount', 'ongkir platform diskon', 'biaya ongkir platform diskon',
  'platform fee shipping discount', 'shipping fee discount platform',
  // Alias bahasa Indonesia TikTok Shop (Platform Shipping Fee Discount)
  'diskon biaya pengiriman platform',
  // Alias TikTok Shop
  'platform shipping fee discount'
])

// --- seller shipping fee discount (Diskon Ongkir Penjual) ---
_add('sellerShippingFeeDiscount', [
  'seller shipping fee discount', 'diskon ongkir penjual', 'potongan ongkir penjual',
  'seller shipping discount', 'ongkir penjual diskon', 'biaya ongkir penjual diskon',
  'seller fee shipping discount', 'shipping fee discount seller',
  // Alias TikTok Shop
  'seller shipping fee discount'
])

// --- shippingDeduction (Potongan Ongkir / Subsidi Ongkir Platform) ---
_add('shippingDeduction', [
  'potongan ongkos kirim dari shopee', 'shipping deduction', 'potongan ongkir shopee',
  'deduksi ongkir', 'ongkir ditanggung shopee', 'potongan ongkir',
  // Alias bahasa Inggris TikTok Shop (Potongan Ongkir)
  'shipping fee deduction',
  // Alias TikTok Shop (Platform / Seller Shipping Fee Discount)
  'platform shipping fee discount', 'seller shipping fee discount',
  // Alias TikTok Shop (Adjustment Amount / Jumlah Penyesuaian)
  'adjustment amount', 'jumlah penyesuaian'
])

// --- returnShippingFee (Biaya Retur / Pengiriman Retur) ---
_add('returnShippingFee', [
  'return shipping fee', 'biaya retur', 'ongkir retur', 'biaya pengiriman retur',
  'ongkos kirim retur', 'shipping return fee', 'return shipment fee',
  // Alias bahasa Indonesia TikTok Shop (Return Shipping Fee)
  'biaya pengiriman pengembalian',
  // Alias TikTok Shop (Ongkir Pengembalian)
  'ongkir pengembalian'
])

// --- logisticsAdjustment (Logistics Adjustment / Penyesuaian Logistik) ---
_add('logisticsAdjustment', [
  'logistics adjustment', 'penyesuaian logistik',
  'adjustment logistics', 'penyesuaian pengiriman'
])

// --- refundAmount (Nominal Refund / Pengembalian) ---
_add('refundAmount', [
  'refund subtotal after seller discounts', 'refund subtotal before seller discounts',
  'refund amount', 'jumlah refund', 'nominal refund', 'pengembalian dana',
  'total refund', 'biaya pengembalian',
  // Alias TikTok Shop (Pengembalian Dana)
  'customer refund', 'pengembalian dana pembeli', 'order refund', 'return refund',
])

// === TikTok Shop fee columns (komponen potongan biaya deductionBreakdown) ===
_add('tiktokCommissionFee', [
  'tiktok shop commission fee', 'commission fee tiktok shop', 'platform commission tiktok',
  'biaya komisi tiktok shop', 'komisi tiktok shop', 'tiktok commission fee',
  // Alias TikTok Shop (Platform Commission Fee)
  'platform commission fee', 'biaya komisi platform', 'commission fee', 'biaya komisi'
])
_add('tiktokPaymentFee', [
  'payment fee', 'biaya pembayaran tiktok', 'payment fee tiktok', 'biaya pembayaran',
  // Alias TikTok Shop (Transaction Fee / Service Fee / Order Processing Fee)
  'transaction fee', 'biaya transaksi', 'service fee', 'biaya layanan',
  'order processing fee', 'biaya pemrosesan pesanan'
])
_add('tiktokAffiliateCommission', [
  'affiliate commission', 'komisi afiliasi tiktok', 'affiliate commission tiktok',
  // Alias TikTok Shop (Komisi Afiliasi)
  'komisi afiliasi'
])
_add('tiktokAffiliatePartnerCommission', [
  'affiliate partner commission', 'komisi mitra afiliasi tiktok', 'affiliate partner commission tiktok'
])
_add('tiktokDynamicCommission', [
  'dynamic commission', 'komisi dinamis tiktok', 'dynamic commission tiktok'
])
_add('tiktokSFPServiceFee', [
  'sfp service fee', 'biaya layanan sfp tiktok', 'sfp service fee tiktok'
])
_add('tiktokCashbackServiceFee', [
  'cashback service fee', 'biaya layanan cashback tiktok', 'cashback service fee tiktok'
])
_add('tiktokLiveSpecialsServiceFee', [
  'live specials service fee', 'biaya layanan live specials tiktok', 'live specials service fee tiktok'
])
_add('tiktokVoucherXtraServiceFee', [
  'voucher xtra service fee', 'biaya layanan voucher xtra tiktok', 'voucher xtra service fee tiktok'
])
_add('tiktokEAMSProgramServiceFee', [
  'eams program service fee', 'biaya layanan program eams tiktok', 'eams program service fee tiktok'
])
_add('tiktokFBTfulfillmentFee', [
  'fbt fulfillment fee', 'biaya pemenuhan fbt tiktok', 'fbt fulfillment fee tiktok'
])

// ---------- ALIAS ORDER ID TAMBAHAN (masa depan) ----------
_add('orderId', [
  'no pesanan baru', 'pesanan no', 'pesanan id baru', 'id pesanan baru',
  'nomor pesanan baru', 'referensi pesanan baru', 'kode pesanan baru',
  'no. order', 'no order baru', 'nomor order baru', 'order no baru',
  'order number baru', 'nomor transaksi baru', 'id transaksi baru',
  'no transaksi baru', 'transaction no', 'transaction no baru',
  'nomor invoice baru', 'no invoice baru', 'invoice no baru',
  'no faktur baru', 'nomor faktur baru', 'faktur no baru',
  'order #', 'order#', 'order id #', 'order id#', 'ord no', 'ord no.',
  'order num', 'order num.', 'ord num', 'ord id', 'ord id.',
  'order ref', 'order reference no', 'order reference number',
  'transaction ref', 'transaction reference', 'txn id', 'txn no',
  'txn reference', 'sales order', 'sales order id', 'so number',
  'so no', 'so id', 'po number', 'po no', 'po id',
  'consignment id', 'consignment no', 'consignment number',
  'waybill', 'waybill no', 'awb number', 'awb no',
  'tracking id', 'tracking no', 'shipment id', 'shipment no',
  'parcel id', 'parcel no', 'package id', 'package no',
  'shopee order no', 'shopee order id', 'shopee pesanan',
  'tiktok order no', 'tiktok order id', 'tiktok pesanan',
  'tokopedia order no', 'tokopedia order id', 'tokopedia pesanan',
  'lazada order no', 'lazada order id', 'lazada pesanan',
  'blibli order no', 'blibli order id', 'blibli pesanan',
  'bukalapak order no', 'bukalapak order id', 'bukalapak pesanan',
  'zalora order no', 'zalora order id', 'zalora pesanan',
  'marketplace order id', 'marketplace order no', 'marketplace pesanan',
  'toko order id', 'toko order no', 'toko pesanan'
])

// ---------- ALIAS STATUS TAMBAHAN (masa depan) ----------
_add('status', [
  'status pesanan baru', 'status order baru', 'kondisi pesanan baru',
  'keterangan pesanan baru', 'status transaksi baru', 'status pembayaran baru',
  'status pengiriman baru', 'kondisi order', 'keterangan order',
  'keterangan transaksi', 'order condition', 'payment condition',
  'shipping condition', 'kondisi pembayaran', 'kondisi pengiriman',
  'keterangan pembayaran', 'keterangan pengiriman',
  'order state baru', 'order status baru', 'transaction status baru',
  'settlement status baru', 'delivery status baru', 'fulfillment status baru',
  'item status baru', 'line status baru', 'payment state', 'transaction state',
  'baru', 'menunggu', 'diproses', 'dikonfirmasi', 'dipack', 'dipacking',
  'dikemas', 'dikirim', 'dalam pengiriman', 'dalam perjalanan',
  'sedang dikirim', 'sedang diproses', 'menunggu konfirmasi',
  'menunggu pembayaran', 'menunggu pengiriman', 'menunggu diterima',
  'sudah diterima', 'sudah diambil', 'selesai diterima',
  'selesai dibayar', 'lunas', 'belum lunas', 'partial', 'parsial',
  'tertunda', 'pending', 'hold', 'dihold', 'blokir', 'diblokir',
  'ditolak', 'rejected', 'rejected by system', 'system rejected',
  'tidak valid', 'invalid', 'expired', 'kadaluarsa', 'waktu habis',
  'timeout', 'waktu timeout', 'gagal', 'gagal pembayaran',
  'payment failed', 'transaksi gagal', 'transaction failed',
  'diubah', 'diedit', 'diedit oleh sistem', 'system edited',
  'disesuaikan', 'adjusted', 'adjusted by system', 'system adjusted',
  'shipped', 'delivering', 'in transit', 'out for delivery',
  'arrived', 'received', 'accepted', 'approved', 'confirmed',
  'verified', 'validated', 'authorized', 'captured', 'settled',
  'paid', 'unpaid', 'overpaid', 'underpaid', 'refunding',
  'returning', 'returned to sender', 'return to sender',
  'lost', 'hilang', 'terlewat', 'missed', 'bounced', 'kembali',
  'undelivered', 'tidak terkirim', 'tidak diterima', 'ditolak penerima'
])

// ---------- ALIAS PRODUCT NAME TAMBAHAN (masa depan) ----------
_add('productName', [
  'nama produk baru', 'nama barang baru', 'judul produk baru',
  'judul barang baru', 'nama item baru', 'judul item baru',
  'produk baru', 'barang baru', 'item baru', 'artikel baru',
  'deskripsi produk baru', 'deskripsi barang baru', 'deskripsi item baru',
  'nama variasi baru', 'varian baru', 'variant baru', 'variasi baru',
  'nama paket baru', 'nama menu baru', 'nama bundle baru',
  'nama set baru', 'nama variant produk', 'nama varian produk',
  'product name baru', 'item name baru', 'product title baru',
  'item title baru', 'goods name baru', 'merchandise name baru',
  'product baru', 'item baru', 'goods baru', 'merchandise baru',
  'full product name', 'product_full_name', 'full_item_name',
  'item_full_name', 'long product name', 'long item name',
  'display name', 'display product name', 'display item name',
  'listing name', 'listing title', 'listing product name',
  'catalog name', 'catalog title', 'catalog product name',
  'variant name baru', 'variant baru', 'variation baru',
  'product variant name', 'item variant name', 'sku name',
  'sku product name', 'sku item name', 'product sku name',
  'item sku name', 'marketplace product name', 'marketplace item name',
  'toko produk', 'toko barang', 'toko item', 'marketplace produk',
  'marketplace barang', 'marketplace item'
])

// ---------- ALIAS SKU TAMBAHAN (masa depan) ----------
_add('sku', [
  'kode sku baru', 'sku baru', 'kode barang baru', 'kode produk baru',
  'kode item baru', 'kode artikel baru', 'kode varian baru',
  'sku variasi baru', 'sku varian baru', 'sku induk baru',
  'parent sku baru', 'kode gudang baru', 'kodebarang baru',
  'product sku baru', 'item sku baru', 'seller sku baru',
  'merchant sku baru', 'shop sku baru', 'barcode baru', 'ean baru',
  'upc baru', 'product code baru', 'item code baru', 'article code baru',
  'variant code baru', 'variant sku baru', 'variation sku baru',
  'sku id baru', 'nomor sku baru', 'sku toko baru',
  'sku reference baru', 'nomor referensi sku baru',
  'global sku', 'universal sku', 'master sku', 'master sku baru',
  'base sku', 'base sku baru', 'root sku', 'root sku baru',
  'primary sku', 'primary sku baru', 'main sku', 'main sku baru',
  'default sku', 'default sku baru', 'standard sku', 'standard sku baru',
  'unique sku', 'unique sku baru', 'distinct sku', 'distinct sku baru',
  'variant sku code', 'variant product code', 'variant item code',
  'marketplace sku', 'marketplace sku baru', 'toko sku', 'toko sku baru'
])

// ---------- ALIAS QUANTITY TAMBAHAN (masa depan) ----------
_add('quantity', [
  'jumlah baru', 'qty baru', 'kuantitas baru', 'jumlah terjual baru',
  'qty terjual baru', 'unit terjual baru', 'total terjual baru',
  'barang terjual baru', 'produk terjual baru', 'item terjual baru',
  'jumlah barang baru', 'jumlah produk baru', 'jumlah item baru',
  'total unit baru', 'total qty baru', 'jumlah pcs baru',
  'jumlah unit baru', 'pcs terjual baru', 'jumlah order baru',
  'jumlah pembelian baru', 'qty order baru', 'terjual baru'
])

// ---------- ALIAS PRODUCT PRICE TAMBAHAN (masa depan) ----------
_add('productPrice', [
  'omzet kotor baru', 'penjualan kotor baru', 'total penjualan baru',
  'total penjualan kotor baru', 'harga asli produk baru',
  'harga jual produk baru', 'harga satuan baru', 'harga produk baru',
  'total harga produk baru', 'subtotal produk baru',
  'subtotal sebelum diskon baru', 'subtotal setelah diskon baru',
  'subtotal pesanan baru', 'total pembayaran pembeli baru',
  'total dibayar pembeli baru', 'nilai pesanan baru', 'nominal pesanan baru',
  'harga jual baru', 'harga baru', 'harga unit baru',
  'harga barang baru', 'harga jual barang baru', 'harga bayar baru',
  'harga pembeli baru', 'harga penjualan baru',
  'harga jual satuan produk baru', 'harga produkn baru', 'harga asli baru',
  'total harga barang baru', 'total harga jual baru', 'total belanja baru'
])

// ---------- ALIAS SETTLEMENT AMOUNT TAMBAHAN (masa depan) ----------
_add('settlementAmount', [
  'total penghasilan baru', 'penghasilan bersih baru',
  'penghasilan penjual baru', 'dana cair baru', 'dana bersih baru',
  'dana bersih cair baru', 'total dana cair baru',
  'total dana cair bersih baru', 'dana dilepas baru',
  'total dana dilepas baru', 'dana masuk baru', 'dana masuk saldo baru',
  'dana masuk rekening baru', 'total pencairan baru',
  'nilai pencairan baru', 'pembayaran bersih baru',
  'total diterima baru', 'diterima penjual baru', 'penerimaan baru',
  'total penerimaan baru', 'diterima baru'
])

// ---------- ALIAS SHIPPING BUYER TAMBAHAN (masa depan) ----------
_add('shippingBuyer', [
  'ongkir dibayar pembeli baru', 'ongkir pembeli baru',
  'biaya kirim dibayar pembeli baru', 'ongkos kirim pembeli baru',
  'customer shipping fee baru', 'buyer shipping fee baru',
  'shipping fee paid by buyer baru', 'shipping paid by customer baru',
  'pendapatan ongkir baru', 'biaya pengiriman pembeli baru'
])

// ---------- ALIAS SHIPPING ACTUAL TAMBAHAN (masa depan) ----------
_add('shippingActual', [
  'ongkir aktual baru', 'ongkir aktual ekspedisi baru',
  'ongkir ekspedisi baru', 'ongkir kurir baru', 'ongkir sesungguhnya baru',
  'biaya kirim aktual baru', 'ongkos kirim dibebankan ke penjual baru',
  'ongkir ditanggung penjual baru', 'actual shipping fee baru',
  'seller shipping fee baru', 'shipping fee paid by seller baru',
  'courier shipping fee baru', 'est shipping fee baru',
  'ongkir yang diteruskan oleh shopee ke jasa kirim baru',
  'ongkir diteruskan baru', 'biaya pengiriman atual baru',
  'biaya pengiriman aktual baru'
])

// ---------- ALIAS FEE SPESIFIK MARKETPLACE TAMBAHAN (masa depan) ----------
_add('blibliCommissionFee', [
  'commission fee blibli', 'biaya komisi blibli', 'komisi blibli',
  'blibli commission fee', 'blibli komisi', 'potongan komisi blibli'
])
_add('blibliServiceFee', [
  'biaya layanan blibli', 'service fee blibli', 'blibli service fee',
  'biaya layanan', 'service fee', 'layanan blibli'
])
_add('blibliFulfillmentFee', [
  'fulfillment fee blibli', 'biaya pemenuhan blibli', 'blibli fulfillment fee',
  'fulfillment fee', 'biaya pemenuhan', 'pemenuhan blibli'
])
_add('blibliShippingSubsidy', [
  'subsidi ongkir blibli', 'shipping subsidy blibli', 'blibli shipping subsidy',
  'subsidi ongkir', 'shipping subsidy', 'ongkir subsidi blibli'
])

_add('zaloraCommissionFee', [
  'commission zalora', 'komisi zalora', 'zalora commission fee',
  'zalora komisi', 'potongan komisi zalora'
])
_add('zaloraPaymentFee', [
  'payment fee zalora', 'biaya pembayaran zalora', 'zalora payment fee',
  'payment fee', 'biaya pembayaran'
])
_add('zaloraShippingFee', [
  'shipping fee zalora', 'biaya pengiriman zalora', 'zalora shipping fee',
  'shipping fee', 'biaya pengiriman'
])
_add('zaloraFulfillmentFee', [
  'fulfillment fee zalora', 'biaya pemenuhan zalora', 'zalora fulfillment fee',
  'fulfillment fee', 'biaya pemenuhan'
])

_add('lazadaCommissionFee', [
  'commission fee lazada', 'biaya komisi lazada', 'komisi lazada',
  'lazada commission fee', 'lazada komisi', 'potongan komisi lazada'
])
_add('lazadaServiceFee', [
  'biaya layanan lazada', 'service fee lazada', 'lazada service fee',
  'biaya layanan', 'service fee', 'layanan lazada'
])
_add('lazadaShippingFee', [
  'shipping fee lazada', 'biaya pengiriman lazada', 'lazada shipping fee',
  'shipping fee', 'biaya pengiriman'
])

_add('tokopediaCommissionFee', [
  'commission fee tokopedia', 'biaya komisi tokopedia', 'komisi tokopedia',
  'tokopedia commission fee', 'tokopedia komisi', 'potongan komisi tokopedia'
])
_add('tokopediaServiceFee', [
  'biaya layanan tokopedia', 'service fee tokopedia', 'tokopedia service fee',
  'biaya layanan', 'service fee', 'layanan tokopedia'
])

_add('shopeeCommissionFee', [
  'commission fee shopee', 'biaya komisi shopee', 'komisi shopee',
  'shopee commission fee', 'shopee komisi', 'potongan komisi shopee'
])
_add('shopeeServiceFee', [
  'biaya layanan shopee', 'service fee shopee', 'shopee service fee',
  'biaya layanan', 'service fee', 'layanan shopee'
])

// rincian potongan (cost_*) dan TIDAK pernah memicu kotak kuning.
const COST_KEYWORDS = [
  'biaya', 'potongan', 'fee', 'charge', 'komisi', 'commission', 'admin',
  'administrasi', 'layanan', 'service', 'afiliasi', 'affiliate', 'kreator',
  'creator', 'voucher', 'kupon', 'coupon', 'diskon', 'discount', 'subsidi',
  'subsidy', 'promo', 'promosi', 'kampanye', 'campaign', 'cashback', 'koin',
  'coin', 'premi', 'asuransi', 'insurance', 'pajak', 'tax', 'ppn', 'pph', 'vat',
  'transaksi', 'transaction fee', 'payment', 'mdr', 'penalti', 'penalty',
  'denda', 'fine', 'potongan', 'deduction', 'adjustment', 'penyesuaian',
  'iklan', 'ads', 'iklan toko', 'ongkir', 'ongkos', 'kirim', 'pengiriman',
  'retur', 'refund', 'pengembalian', 'cod', 'asuransi transport', 'kurs',
  'transfer', 'penarikan', 'saldo', 'langganan', 'listing', 'featured',
  'boost', 'top ads', 'search ads', 'impor', 'cukai', 'bea', 'gateway',
  'dompet', 'e-wallet', 'bank', 'va', 'kartu kredit', 'cicilan', 'bpnl',
  'shopeepay', 'gopay', 'ovo', 'dana', 'link aja', 'spaylater', 'akulaku',
  'atome', 'reimburse', 'poin', 'reward', 'bonus', 'insentif', 'konsinyasi',
  'deposit', 'penjaminan', 'garansi', 'operasional', 'overhead', 'paket',
  'tambahan', 'lainnya', 'lain-lain'
]

// ---------- 5. Daftar putih metadata non-keuangan ----------
// Diabaikan dari unrecognizedColumns dan tidak pernah memicu kotak kuning.
const METADATA_WHITELIST = [
  'tanggal', 'date', 'waktu', 'time', 'jam', 'created', 'completed', 'paid',
  'shipped', 'kurir', 'courier', 'ekspedisi', 'jasa kirim', 'metode',
  'payment method', 'catatan', 'note', 'remark', 'pembeli', 'buyer',
  'customer', 'username', 'penerima', 'recipient', 'telepon', 'phone', 'hp',
  'kota', 'city', 'provinsi', 'province', 'kecamatan', 'district', 'alamat',
  'address', 'kode pos', 'zip', 'gudang', 'warehouse', 'toko', 'shop', 'store',
  'cabang', 'branch', 'mata uang', 'currency', 'no', 'nomor urut', 'index'
]

// ---------- 5b. Blacklist mutlak kolom non-finansial ----------

const NON_FINANCIAL_KEYWORDS = [
  'waktu', 'tanggal', 'date', 'time', 'created', 'settled', 'completed',
  'paid', 'shipped', 'periode', 'no.', 'nomor', 'id', 'kode', 'code',
  'resi', 'awb', 'sku', 'metode', 'method', 'status', 'type', 'variasi',
  'variation', 'currency', 'mata uang'
];

/**
 * Cek apakah header adalah kolom non-finansial yang harus diblokir
 * dari ekstraksi angka Rupiah dan deductionBreakdown.
 */
function isNonFinancialColumn(header) {
  if (!header) return false
  const h = String(header).toLowerCase()
  // Jangan blokir kolom yang mengandung (idr) — itu sufiks mata uang Rupiah,
  // bukan kolom ID. Keyword 'id' dalam NON_FINANCIAL_KEYWORDS secara substring
  // match terhadap '(idr)' dan salah memblokir kolom biaya Tokopedia seperti
  // "Diskon Produk Penjual (IDR)", "Biaya Layanan Tokopedia (IDR)", dll.
  if (h.includes('(idr)')) {
    const keywordsWithoutId = NON_FINANCIAL_KEYWORDS.filter(kw => kw !== 'id')
    return keywordsWithoutId.some(kw => h.includes(kw.toLowerCase()))
  }
  return NON_FINANCIAL_KEYWORDS.some(kw => h.includes(kw.toLowerCase()))
}

// ---------- 6. Aturan pola akar kata (root word matching) ----------
const ROOT_RULES = {
  orderId: {
    kind: 'and',
    group1: ['order', 'pesanan', 'transaksi', 'transaction', 'invoice', 'faktur', 'resi', 'awb'],
    group2: ['id', 'no', 'nomor', 'kode', 'code', 'sn', 'number', 'ref'],
    score: 90
  },
  status: {
    kind: 'any',
    words: ['status', 'jenis transaksi', 'tipe transaksi', 'transaction type'],
    score: 90
  },
  sku: {
    kind: 'orCombo',
    alone: ['sku'],
    group1: ['kode', 'code', 'referensi'],
    group2: ['barang', 'produk', 'product', 'item', 'artikel', 'variasi', 'varian'],
    score: 90
  },
  productName: {
    kind: 'and',
    group1: ['produk', 'product', 'barang', 'item', 'goods', 'artikel'],
    group2: ['nama', 'judul', 'name', 'title', 'deskripsi'],
    score: 90
  },
  quantity: {
    kind: 'any',
    words: ['qty', 'quantity', 'kuantitas', 'terjual', 'banyaknya'],
    score: 90
  },
  productPrice: {
    kind: 'any',
    words: ['omzet', 'gross', 'revenue', 'penjualan kotor', 'harga produk',
      'harga jual', 'subtotal produk', 'merchandise subtotal', 'order amount'],
    score: 90
  },
  settlementAmount: {
    kind: 'any',
    words: ['dana cair', 'dana bersih', 'dana dilepas', 'penghasilan', 'pencairan',
      'settlement', 'payout', 'remittance', 'net sales', 'diterima penjual'],
    score: 90
  },
  transactionType: {
    kind: 'any',
    words: ['type', 'transaction type', 'order type', 'jenis transaksi', 'jenis pesanan', 'tipe transaksi'],
    score: 90
  },
  discount: {
    kind: 'any',
    words: ['diskon', 'discount', 'potongan diskon', 'potongan harga'],
    score: 90
  },
  buyer: {
    kind: 'any',
    words: ['pembeli', 'buyer', 'customer', 'pelanggan'],
    score: 90
  },
  recipient: {
    kind: 'any',
    words: ['penerima', 'recipient'],
    score: 90
  },
  address: {
    kind: 'any',
    words: ['alamat', 'address'],
    score: 90
  },
  city: {
    kind: 'any',
    words: ['kota', 'city', 'kabupaten'],
    score: 90
  },
  province: {
    kind: 'any',
    words: ['provinsi', 'province'],
    score: 90
  },
  courier: {
    kind: 'any',
    words: ['kurir', 'courier', 'ekspedisi', 'jasa kirim'],
    score: 90
  },
  variation: {
    kind: 'any',
    words: ['varian', 'variasi', 'variation', 'variant', 'tipe produk'],
    score: 90
  },
  voucherCode: {
    kind: 'any',
    words: ['kode voucher', 'voucher code', 'kode kupon', 'kode promo'],
    score: 90
  },
  voucherType: {
    kind: 'any',
    words: ['jenis voucher', 'jenis kupon', 'tipe voucher', 'tipe kupon'],
    score: 90
  }
}

/**
 * Evaluasi aturan pola akar kata terhadap teks yang sudah dinormalisasi.
 * Mengembalikan rule.score jika cocok, 0 jika tidak.
 */
function scoreRootRule(text, rule) {
  let matched = false
  if (rule.kind === 'any') {
    matched = rule.words.some(w => text.includes(w))
  } else if (rule.kind === 'and') {
    matched = rule.group1.some(w => text.includes(w)) && rule.group2.some(w => text.includes(w))
  } else if (rule.kind === 'orCombo') {
    matched = rule.alone.some(w => text.includes(w)) ||
      (rule.group1.some(w => text.includes(w)) && rule.group2.some(w => text.includes(w)))
  }
  return matched ? rule.score : 0
}

// ---------- 7. Gabungan kamus semua marketplace (Strict Platform Namespace) ----------

// Kata kunci khusus marketplace yang digunakan untuk mendeteksi alias milik marketplace tertentu.
// Alias yang mengandung kata kunci ini hanya berlaku untuk marketplace tersebut.
// Alias tanpa kata kunci marketplace dianggap "generic" dan berlaku untuk semua marketplace.
const MARKETPLACE_KEYWORDS = ['shopee', 'tokopedia', 'tiktok', 'lazada', 'blibli', 'zalora']

/**
 * Deteksi apakah alias milik marketplace tertentu.
 * Mengembalikan nama marketplace jika alias mengandung kata kunci marketplace,
 * null jika alias generic (tidak terbagi marketplace).
 */
function detectAliasMarketplace(alias) {
  const a = String(alias).toLowerCase()
  for (const mp of MARKETPLACE_KEYWORDS) {
    if (a.includes(mp)) return mp
  }
  return null
}

/**
 * Bangun kamus alias yang difilter berdasarkan namespace marketplace (Strict Platform Namespace).
 * Ketika marketplace spesifik (mis. 'shopee'), HANYA gunakan alias milik marketplace tersebut
 * beserta alias generic. Jangan campurkan alias Tokopedia/TikTok/Lazada/Blibli/Zalora saat memetakan Shopee.
 *
 * @param {string} marketplace - 'auto' | 'shopee' | 'tokopedia' | 'tiktok' | 'lazada' | 'blibli' | 'zalora'
 * @returns {Object} Kamus alias per field (orderId, productName, sku, dll.)
 */
function buildMergedAliases(marketplace = 'auto') {
  const merged = {}
  const targetMp = marketplace && marketplace !== 'auto' ? String(marketplace).toLowerCase() : null

  for (const [key, list] of Object.entries(ALIASES)) {
    merged[key] = []
    for (const alias of list) {
      const aMp = detectAliasMarketplace(alias)
      // Include alias jika:
      // 1. Generic (tidak ada kata kunci marketplace), atau
      // 2. Milik marketplace target yang sama
      // Exclude jika milik marketplace lain (cross-marketplace contamination)
      if (!aMp || (targetMp && aMp === targetMp)) {
        merged[key].push(alias)
      }
    }
  }
  return merged
}

/**
 * Cek apakah header mengandung kata kunci potongan/beban (biaya/fee/dll).
 */
function isCostHeader(header) {
  return COST_KEYWORDS.some(kw => header.includes(kw))
}

/**
 * Cek apakah header termasuk metadata non-keuangan (daftar putih).
 */
function isMetadataHeader(header) {
  const words = header.split(' ')
  for (const kw of METADATA_WHITELIST) {
    if (kw.includes(' ')) {
      if (header.includes(kw)) return true
    } else if (words.includes(kw)) {
      return true
    }
  }
  return false
}

// ---------- 8. Kata kunci untuk fallback deteksi kolom potongan baru ----------
const FALLBACK_COST_PROMO_KEYWORDS = [
  'fee', 'biaya', 'commission', 'komisi', 'service', 'layanan', 'voucher',
  'discount', 'diskon', 'promo', 'program', 'charge', 'tax', 'pajak', 'ads', 'iklan'
]

const FALLBACK_SUMMARY_TOTAL_KEYWORDS = [
  'total fees', 'total settlement', 'total revenue', 'subtotal', 'grand total',
  'total dana', 'total penghasilan', 'total order', 'total qty', 'total jumlah',
  'total nett', 'total net', 'jumlah total', 'total akhir'
]

/**
 * Cek apakah header adalah kolom ringkasan/total yang harus dikecualikan dari fallback deteksi.
 */
function isFallbackSummaryOrTotalHeader(header) {
  if (!header) return false
  const h = String(header).toLowerCase().trim()
  return FALLBACK_SUMMARY_TOTAL_KEYWORDS.some(kw => h.includes(kw))
}

// ---------- 9. Adaptive Fuzzy Matcher - 3 Lapis Pencocokan Kolom ----------

/**
 * Fungsi pencari kolom fleksibel dengan 3 lapis pencocokan:
 *   Lapis 1 (Exact/Alias Match): Kamus penamaan resmi & variasi bahasa Indonesia/Inggris.
 *   Lapis 2 (Keyword & Regex Pattern Match): Deteksi otomatis variasi nama kolom baru
 *   berdasarkan akar kata kunci fungsi kolom (contoh: "Biaya Layanan Xtra 2026").
 *   Lapis 3 (Blacklist Ketat): Blokir kolom non-finansial (tanggal, waktu, ID, resi,
 *   kode, status, variasi, tipe transaksi) agar tidak pernah terbaca sebagai Rupiah.
 *
 * @param {string[]} headers - Daftar nama kolom asli dari file Excel/CSV.
 * @param {string[]} exactAliases - Daftar alias resmi untuk kolom target.
 * @param {string[]} keywordPatterns - Kata kunci/fungsi kolom untuk deteksi lapis 2.
 * @param {string[]} excludePatterns - Kata kunci yang harus dihindari (blacklist).
 * @returns {{ column: string|null, score: number, layer: number }} Hasil pencocokan terbaik.
 */
function findBestColumn(headers, exactAliases = [], keywordPatterns = [], excludePatterns = []) {
  if (!headers || !Array.isArray(headers) || headers.length === 0) {
    return { column: null, score: 0, layer: 0 }
  }

  const excludeLower = excludePatterns.map(p => String(p).toLowerCase())
  const normHeaders = headers.map(h => normalizeHeaderDeep(String(h)))

  // ============================================================================
  // LAPIS 1: Exact/Alias Match
  // ============================================================================
  let best = { column: null, score: 0, layer: 1 }

  for (const alias of exactAliases) {
    const normAlias = normalizeHeader(alias)
    for (let i = 0; i < headers.length; i++) {
      const nh = normHeaders[i]
      // Cegah kolom yang terindikasi non-finansial
      if (excludeLower.some(kw => nh.cleanFull.includes(kw) || nh.cleanBase.includes(kw))) continue
      if (isNonFinancialColumn(nh.original)) continue

      let score = scoreMatch(nh.cleanFull, normAlias)
      const scoreBase = scoreMatch(nh.cleanBase, normAlias)
      if (scoreBase > score) score = scoreBase

      if (score > best.score) {
        best = { column: headers[i], score, layer: 1 }
      }
    }
  }

  if (best.score >= 90) return best

  // ============================================================================
  // LAPIS 2: Keyword & Regex Pattern Match
  // ============================================================================
  for (const kw of keywordPatterns) {
    const normKw = normalizeHeader(kw)
    for (let i = 0; i < headers.length; i++) {
      const nh = normHeaders[i]
      if (excludeLower.some(k => nh.cleanFull.includes(k) || nh.cleanBase.includes(k))) continue
      if (isNonFinancialColumn(nh.original)) continue

      let score = 0
      if (nh.cleanFull.includes(normKw) || nh.cleanBase.includes(normKw)) {
        score = 75 // Keyword match kuat
      } else {
        // Partial word overlap
        const hWords = nh.cleanFull.split(' ').filter(Boolean)
        const kWords = normKw.split(' ').filter(Boolean)
        const overlap = hWords.filter(w => kWords.includes(w)).length
        if (overlap > 0) score = 55 + overlap * 4
      }

      if (score > best.score) {
        best = { column: headers[i], score, layer: 2 }
      }
    }
  }

  if (best.score >= 60) return best

  // ============================================================================
  // LAPIS 3: Blacklist Ketat - Pastikan tidak ada kolom non-finansial yang lolos
  // ============================================================================
  // Jika best column masih ada, verifikasi ulang terhadap blacklist
  if (best.column) {
    const bh = normalizeHeaderDeep(best.column)
    const isBlacklisted = excludeLower.some(kw =>
      bh.cleanFull.includes(kw) || bh.cleanBase.includes(kw)
    ) || isNonFinancialColumn(bh.original)

    if (isBlacklisted) {
      return { column: null, score: 0, layer: 3 }
    }
  }

  return best
}

/**
 * Deteksi apakah baris adalah baris ringkasan (Total / Grand Total / Summary)
 * yang harus menghentikan loop pembacaan data.
 */
function isSummaryRow(row) {
  if (!row || !Array.isArray(row)) return false
  const firstCell = String(row[0] || '').trim().toUpperCase()
  return /^TOTAL|^GRAND TOTAL|^SETTLEMENT REPORT SUMMARY|^RINGKASAN|^TOTAL OMZET|^TOTAL PENDAPATAN/i.test(firstCell)
}

/**
 * Klasifikasi status pesanan berdasarkan teks status.
 * Mengembalikan: 'cancelled' | 'returned' | 'completed' | 'valid' | 'unknown'
 */
function classifyOrderStatusNative(statusStr) {
  if (!statusStr) return 'unknown'
  const s = String(statusStr).toLowerCase().trim()
  const cancelledWords = ['batal', 'dibatalkan', 'cancel', 'cancelled', 'canceled', 'void', 'failed', 'gagal', 'expired']
  const returnedWords = ['retur', 'return', 'returned', 'pengembalian', 'refund', 'refunded', 'dikembalikan', 'komplain', 'dispute']
  const completedWords = ['completed', 'selesai', 'terkirim', 'delivered', 'settled', 'selesai diproses']

  if (cancelledWords.some(w => s.includes(w))) return 'cancelled'
  if (returnedWords.some(w => s.includes(w))) return 'returned'
  if (completedWords.some(w => s.includes(w))) return 'completed'
  return 'valid'
}

module.exports = {
  PUNCTUATION_RE,
  normalizeHeader,
  normalizeHeaderDeep,
  scoreMatch,
  ALIASES,
  COST_KEYWORDS,
  METADATA_WHITELIST,
  NON_FINANCIAL_KEYWORDS,
  isNonFinancialColumn,
  ROOT_RULES,
  scoreRootRule,
  buildMergedAliases,
  isCostHeader,
  isMetadataHeader,
  FALLBACK_COST_PROMO_KEYWORDS,
  FALLBACK_SUMMARY_TOTAL_KEYWORDS,
  isFallbackSummaryOrTotalHeader,
  findBestColumn,
  isSummaryRow,
  classifyOrderStatusNative
};
