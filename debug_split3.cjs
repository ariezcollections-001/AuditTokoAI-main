const m = require('./app/lib/analysis.cjs');

const rows = [
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk A', 'SKU': 'SKU-001', 'Harga Jual': 100000, 'Qty': 1, 'Total Penghasilan': 135000, 'Status': 'Selesai' },
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk B', 'SKU': 'SKU-002', 'Harga Jual': 50000, 'Qty': 1, 'Total Penghasilan': 135000, 'Status': 'Selesai' },
];

try {
  const r = m.calculateAnalysis(rows, { orderId: 'No. Pesanan', productName: 'Nama Produk', sku: 'SKU', productPrice: 'Harga Jual', quantity: 'Qty', settlementAmount: 'Total Penghasilan', status: 'Status' }, {}, 'shopee');
  const ord1 = r.products.filter(p => p.orderId === 'ORD-001');
  ord1.forEach(p => console.log(p.name, 'grossRevenue:', p.grossRevenue, 'settlementAmount:', p.settlementAmount));
  const sum = ord1.reduce((s, p) => s + p.settlementAmount, 0);
  console.log('Settlement sum:', sum, '(expected 135000)');
  console.log('Summary settlementAmount:', r.summary.settlementAmount);
} catch(e) {
  console.log('ERROR:', e.message);
  console.log(e.stack.split('\n').slice(0,5).join('\n'));
}