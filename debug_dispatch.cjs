const m = require('./app/lib/analysis.cjs');

// Test original dispatchParseReport directly (before my override shadows it)
// Actually, we can't access the original directly anymore. Let's just test with data.
const rows = [
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk A', 'SKU': 'SKU-001', 'Harga Jual': 100000, 'Qty': 2, 'Total Penghasilan': 180000, 'Status': 'Selesai' },
];

const mapping = {
  orderId: 'No. Pesanan',
  productName: 'Nama Produk',
  sku: 'SKU',
  productPrice: 'Harga Jual',
  quantity: 'Qty',
  settlementAmount: 'Total Penghasilan',
  status: 'Status',
};

try {
  const r = m.dispatchParseReport(rows, mapping, [], {}, {}, 0, {}, 0);
  console.log('Result:', JSON.stringify(r, null, 2).substring(0, 500));
} catch(e) {
  console.log('ERROR:', e.message);
  console.log('Stack:', e.stack.split('\n').slice(0,3).join('\n'));
}