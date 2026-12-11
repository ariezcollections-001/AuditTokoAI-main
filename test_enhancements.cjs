const m = require('./app/lib/analysis.cjs');

let passed = 0;
let failed = 0;

function assert(condition, msg) {
  if (condition) { passed++; console.log('  PASS:', msg); }
  else { failed++; console.log('  FAIL:', msg); }
}

// ============================================================
// Test 1: Decimal.js Precision
// ============================================================
console.log('\n=== Test 1: Decimal.js Precision ===');
// 0.1 + 0.2 should equal 0.3 exactly (no floating point error)
const sum = m.$add(0.1, 0.2);
assert(Math.abs(sum - 0.3) < 0.0001, `$add(0.1, 0.2) = ${sum} ≈ 0.3`);

// 100 / 3 should be precise
const div = m.$div(100, 3);
assert(Math.abs(div - 33.3333333) < 0.0001, `$div(100, 3) = ${div} ≈ 33.333`);

// Large numbers (Indonesian format)
const big = m.$add(150000000, 25000000);
assert(big === 175000000, `$add(150000000, 25000000) = ${big} = 175000000`);

// ============================================================
// Test 2: Trap-Row Filter
// ============================================================
console.log('\n=== Test 2: Trap-Row Filter ===');

const mapping = {
  orderId: 'No. Pesanan',
  productName: 'Nama Produk',
  sku: 'SKU',
  productPrice: 'Harga Jual',
  quantity: 'Qty',
  settlementAmount: 'Total Penghasilan',
  status: 'Status',
};

// Test with kop toko row above table and TOTAL row below
const rowsWithTraps = [
  { A: 'Toko ABC', B: 'Jl. Raya No. 1', C: '' },           // kop toko (skip)
  { A: 'No. Pesanan', B: 'Nama Produk', C: 'Harga Jual' },   // header
  { A: 'ORD-001', B: 'Produk A', C: '100000', D: '1', E: '90000', F: 'Selesai' }, // data
  { A: 'TOTAL', B: '', C: '200000' },                         // summary (break)
  { A: 'ORD-002', B: 'Produk B', C: '50000', D: '1', E: '45000', F: 'Selesai' },   // should NOT be reached
];

try {
  const r = m.dispatchParseReport(
    rowsWithTraps,
    { orderId: 'No. Pesanan', productName: 'Nama Produk', sku: 'SKU', productPrice: 'Harga Jual', quantity: 'Qty', settlementAmount: 'Total Penghasilan', status: 'Status' },
    [], {}, {}, 0, {}, 0
  );
  console.log('  Products count:', r.products.length, '(expected 1)');
  assert(r.products.length === 1, 'Kop toko and TOTAL rows filtered correctly');
  
  if (r.products.length > 0) {
    assert(r.products[0].name === 'Produk A', 'Product name preserved: ' + r.products[0].name);
    assert(r.summary.totalGross === 100000, 'Gross revenue: ' + r.summary.totalGross);
  }
} catch(e) {
  console.log('  ERROR:', e.message);
  failed++;
}

// Test with Grand Total row
const rowsWithGrandTotal = [
  { A: 'No. Pesanan', B: 'Nama Produk', C: 'Harga Jual' },
  { A: 'ORD-001', B: 'Produk A', C: '100000', D: '1', E: '90000', F: 'Selesai' },
  { A: 'Grand Total', B: '', C: '100000' },                    // should break here
];

try {
  const r2 = m.dispatchParseReport(
    rowsWithGrandTotal,
    mapping, [], {}, {}, 0, {}, 0
  );
  assert(r2.products.length === 1, 'Grand Total row filtered correctly');
} catch(e) {
  console.log('  ERROR:', e.message);
  failed++;
}

// ============================================================
// Test 3: Proportional Multi-SKU Split
// ============================================================
console.log('\n=== Test 3: Proportional Multi-SKU Split ===');

// Order ORD-001 has 2 products:
// - Produk A: grossRevenue = 100000 (2/3 of total)
// - Produk B: grossRevenue = 50000  (1/3 of total)
// Total settlement = 135000
// Expected split:
// - Produk A: 135000 * 2/3 = 90000
// - Produk B: 135000 * 1/3 = 45000

const rowsMultiSku = [
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk A', 'SKU': 'SKU-001', 'Harga Jual': 100000, 'Qty': 2, 'Total Penghasilan': 135000, 'Status': 'Selesai' },
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk B', 'SKU': 'SKU-002', 'Harga Jual': 50000, 'Qty': 1, 'Total Penghasilan': 0, 'Status': 'Selesai' },
];

try {
  const r3 = m.calculateAnalysis(
    rowsMultiSku,
    { orderId: 'No. Pesanan', productName: 'Nama Produk', sku: 'SKU', productPrice: 'Harga Jual', quantity: 'Qty', settlementAmount: 'Total Penghasilan', status: 'Status' },
    {}, 'shopee'
  );
  
  const ord1Products = r3.products.filter(p => p.orderId === 'ORD-001');
  console.log('  ORD-001 products:');
  ord1Products.forEach(p => console.log('    ', p.name, 'grossRevenue:', p.grossRevenue, 'settlementAmount:', p.settlementAmount));
  
  const totalSettlement = ord1Products.reduce((s, p) => s + p.settlementAmount, 0);
  console.log('  Total settlement sum:', totalSettlement);
  assert(Math.abs(totalSettlement - 135000) < 0.01, 'Settlement split sums to original: ' + totalSettlement);
  
  const pA = ord1Products.find(p => p.name === 'Produk A');
  const pB = ord1Products.find(p => p.name === 'Produk B');
  if (pA && pB) {
    assert(Math.abs(pA.settlementAmount - 90000) < 1, 'Produk A settlement: ' + pA.settlementAmount + ' ≈ 90000');
    assert(Math.abs(pB.settlementAmount - 45000) < 1, 'Produk B settlement: ' + pB.settlementAmount + ' ≈ 45000');
  }
} catch(e) {
  console.log('  ERROR:', e.message);
  failed++;
}

// ============================================================
// Summary
// ============================================================
console.log('\n========================================');
console.log('Results: ' + passed + ' passed, ' + failed + ' failed');
if (failed > 0) process.exit(1);
else console.log('All tests passed!');