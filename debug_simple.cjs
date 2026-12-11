const m = require('./app/lib/analysis.cjs');
console.log('Module loaded');

// Test simple single product
const rows = [
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk A', 'SKU': 'SKU-001', 'Harga Jual': 100000, 'Qty': 1, 'Total Penghasilan': 100000, 'Status': 'Selesai' },
];
try {
  const r = m.calculateAnalysis(rows, { orderId: 'No. Pesanan', productName: 'Nama Produk', sku: 'SKU', productPrice: 'Harga Jual', quantity: 'Qty', settlementAmount: 'Total Penghasilan', status: 'Status' }, {}, 'shopee');
  console.log('Simple test passed:', r.summary.totalGross);
} catch(e) {
  console.log('ERROR:', e.message);
}