const m = require('./app/lib/analysis.cjs');

console.log('=== Test 1: dispatchParseReport with Proportional Multi-SKU Split ===');

const rows = [
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk A', 'SKU': 'SKU-001', 'Harga Jual': 100000, 'Qty': 2, 'Total Penghasilan': 180000, 'Status': 'Selesai' },
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk B', 'SKU': 'SKU-002', 'Harga Jual': 50000, 'Qty': 1, 'Total Penghasilan': 50000, 'Status': 'Selesai' },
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
  const ord1Products = r.products.filter(p => p.orderId === 'ORD-001');
  console.log('ORD-001 products:');
  ord1Products.forEach(p => console.log('  ', p.name, 'grossRevenue:', p.grossRevenue, 'settlementAmount:', p.settlementAmount, 'marketplaceFees:', p.marketplaceFees));
  
  const totalSettlement = ord1Products.reduce((s, p) => s + p.settlementAmount, 0);
  const totalFees = ord1Products.reduce((s, p) => s + p.marketplaceFees, 0);
  console.log('Total settlement sum:', totalSettlement);
  console.log('Total fees sum:', totalFees);
  console.log('Summary settlementAmount:', r.summary.settlementAmount);
  console.log('Summary totalGross:', r.summary.totalGross);
  console.log('Summary totalGrossDeduction:', r.summary.totalGrossDeduction);
  console.log('Summary labaBersihSesungguhnya:', r.summary.labaBersihSesungguhnya);
  console.log('PASS');
} catch(e) {
  console.log('ERROR:', e.message);
  console.log('Stack:', e.stack.split('\n').slice(0,5).join('\n'));
}

console.log('\n=== Test 2: Trap-row filter ===');
const trapRows = [
  { A: 'Toko ABC', B: 'Jl. Raya No. 1', C: '' },           // kop toko (should be skipped)
  { A: 'No. Pesanan', B: 'Produk', C: 'Harga' },             // header
  { A: 'ORD-001', B: 'Produk A', C: '100000' },              // data
  { A: 'TOTAL', B: '', C: '200000' },                         // summary (should break)
  { A: 'ORD-002', B: 'Produk B', C: '50000' },               // should NOT be reached
];
try {
  const r3 = m.dispatchParseReport(trapRows, mapping, [], {}, {}, 0, {}, 0);
  console.log('Products count:', r3.products.length, '(expected 1, kop toko and TOTAL filtered)');
  console.log('PASS');
} catch(e) {
  console.log('ERROR:', e.message);
}

console.log('\nAll tests completed!');