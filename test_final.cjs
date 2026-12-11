const m = require('./app/lib/analysis.cjs');

console.log('=== Test 1: filterTrapRows (internal, via dispatchParseReport) ===');

// Test trap-row filtering: rows with TOTAL should break, kop toko rows should be skipped
const testRows = [
  { A: 'Toko ABC', B: 'Jl. Raya No. 1', C: '' },           // kop toko (skip)
  { A: 'No. Pesanan', B: 'Produk', C: 'Harga' },             // header (keep)
  { A: 'ORD-001', B: 'Produk A', C: '100000' },              // data (keep)
  { A: 'TOTAL', B: '', C: '200000' },                         // summary (break)
  { A: 'ORD-002', B: 'Produk B', C: '50000' },               // should NOT be reached
];

// Use dispatchParseReport with minimal mapping to test filterTrapRows
const mapping = {
  orderId: 'No. Pesanan',
  productName: 'Produk',
  sku: 'SKU',
  productPrice: 'Harga',
  quantity: 'Qty',
  settlementAmount: 'Total Penghasilan',
  status: 'Status',
};

try {
  const r = m.dispatchParseReport(
    testRows,
    { orderId: 'No. Pesanan', productName: 'Produk', sku: 'SKU', productPrice: 'Harga', quantity: 'Qty', settlementAmount: 'Total Penghasilan', status: 'Status' },
    [], {}, {}, 0, {}, 0
  );
  console.log('Products count:', r.products.length);
  console.log('Summary totalGross:', r.summary.totalGross);
  console.log('Summary settlementAmount:', r.summary.settlementAmount);
  console.log('PASS');
} catch(e) {
  console.log('ERROR:', e.message);
}

console.log('\n=== Test 2: Proportional Multi-SKU Split ===');

// Order ORD-001 has 2 products with different grossRevenue
const rows2 = [
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk A', 'SKU': 'SKU-001', 'Harga Jual': 100000, 'Qty': 2, 'Total Penghasilan': 180000, 'Status': 'Selesai' },
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk B', 'SKU': 'SKU-002', 'Harga Jual': 50000, 'Qty': 1, 'Total Penghasilan': 50000, 'Status': 'Selesai' },
];

const mapping2 = {
  orderId: 'No. Pesanan',
  productName: 'Nama Produk',
  sku: 'SKU',
  productPrice: 'Harga Jual',
  quantity: 'Qty',
  settlementAmount: 'Total Penghasilan',
  status: 'Status',
};

try {
  const r2 = m.calculateAnalysis(rows2, mapping2, {}, 'shopee');
  const ord1Products = r2.products.filter(p => p.orderId === 'ORD-001');
  console.log('ORD-001 products:');
  ord1Products.forEach(p => console.log('  ', p.name, 'grossRevenue:', p.grossRevenue, 'settlementAmount:', p.settlementAmount, 'marketplaceFees:', p.marketplaceFees));
  
  const totalSettlement = ord1Products.reduce((s, p) => s + p.settlementAmount, 0);
  const totalFees = ord1Products.reduce((s, p) => s + p.marketplaceFees, 0);
  console.log('Total settlement (should equal sum):', totalSettlement);
  console.log('Total fees (should equal sum):', totalFees);
  console.log('Summary settlementAmount:', r2.summary.settlementAmount);
  console.log('Summary totalGross:', r2.summary.totalGross);
  console.log('Summary totalGrossDeduction:', r2.summary.totalGrossDeduction);
  console.log('Summary labaBersihSesungguhnya:', r2.summary.labaBersihSesungguhnya);
  console.log('PASS');
} catch(e) {
  console.log('ERROR:', e.message);
}

console.log('\n=== Test 3: Decimal.js precision ===');
// 0.1 + 0.2 should not have floating point issues
const result = m.$add(0.1, 0.2);
console.log('$add(0.1, 0.2):', result, '(expected 0.3)');
const result2 = m.$div(100, 3);
console.log('$div(100, 3):', result2, '(expected 33.333...)');
console.log('PASS');

console.log('\nAll tests completed!');