const m = require('./app/lib/analysis.cjs');
try {
  const r = m.calculateAnalysis([{ 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk A', 'SKU': 'SKU-001', 'Harga Jual': 100000, 'Qty': 1, 'Total Penghasilan': 100000, 'Status': 'Selesai' }], {
    orderId: 'No. Pesanan', productName: 'Nama Produk', sku: 'SKU', productPrice: 'Harga Jual', quantity: 'Qty', settlementAmount: 'Total Penghasilan', status: 'Status'
  }, {}, 'shopee');
  console.log('Simple test OK:', r.summary.totalGross);
} catch(e) {
  console.log('Simple test ERROR:', e.message);
}