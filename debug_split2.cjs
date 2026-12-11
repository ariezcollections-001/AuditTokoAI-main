const m = require('./app/lib/analysis.cjs');

// Both rows in same order have SAME order-level settlement amount
const rows = [
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk A', 'SKU': 'SKU-001', 'Harga Jual': 100000, 'Qty': 1, 'Total Penghasilan': 135000, 'Status': 'Selesai' },
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk B', 'SKU': 'SKU-002', 'Harga Jual': 50000, 'Qty': 1, 'Total Penghasilan': 135000, 'Status': 'Selesai' },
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
  const r = m.calculateAnalysis(rows, mapping, {}, 'shopee');
  console.log('All products:');
  r.products.forEach(p => console.log('  ', p.name, '| orderId:', p.orderId, '| grossRevenue:', p.grossRevenue, '| settlementAmount:', p.settlementAmount));
  console.log('Summary settlementAmount:', r.summary.settlementAmount);
  console.log('Summary totalGross:', r.summary.totalGross);
  
  const ord1 = r.products.filter(p => p.orderId === 'ORD-001');
  const sum = ord1.reduce((s, p) => s + p.settlementAmount, 0);
  console.log('ORD-001 settlement sum:', sum, '(expected 135000)');
  
  const pA = ord1.find(p => p.name === 'Produk A');
  const pB = ord1.find(p => p.name === 'Produk B');
  if (pA && pB) {
    console.log('Produk A settlement:', pA.settlementAmount, '(expected ~90000)');
    console.log('Produk B settlement:', pB.settlementAmount, '(expected ~45000)');
  }
} catch(e) {
  console.log('ERROR:', e.message);
  console.log(e.stack.split('\n').slice(0,3).join('\n'));
}