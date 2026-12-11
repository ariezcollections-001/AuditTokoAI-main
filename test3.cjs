const m = require('./app/lib/analysis.cjs');

console.log('=== Test: Proportional Multi-SKU Split ===');

const rows2 = [
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk A', 'SKU': 'SKU-001', 'Harga Jual': 100000, 'Qty': 2, 'Total Penghasilan': 180000, 'Status': 'Selesai' },
  { 'No. Pesanan': 'ORD-001', 'Nama Produk': 'Produk B', 'SKU': 'SKU-002', 'Harga Jual': 50000, 'Qty': 1, 'Total Penghasilan': 50000, 'Status': 'Selesai' },
];

try {
  const r2 = m.calculateAnalysis(rows2, {
    orderId: 'No. Pesanan',
    productName: 'Nama Produk',
    sku: 'SKU',
    productPrice: 'Harga Jual',
    quantity: 'Qty',
    settlementAmount: 'Total Penghasilan',
    status: 'Status',
  }, {}, 'shopee');
  const ord1Products = r2.products.filter(p => p.orderId === 'ORD-001');
  console.log('ORD-001 products:');
  ord1Products.forEach(p => console.log('  ', p.name, 'grossRevenue:', p.grossRevenue, 'settlementAmount:', p.settlementAmount, 'marketplaceFees:', p.marketplaceFees));
  
  const totalSettlement = ord1Products.reduce((s, p) => s + p.settlementAmount, 0);
  console.log('Total settlement sum:', totalSettlement);
  console.log('Summary settlementAmount:', r2.summary.settlementAmount);
  console.log('Summary totalGross:', r2.summary.totalGross);
  console.log('Summary totalGrossDeduction:', r2.summary.totalGrossDeduction);
  console.log('Summary labaBersihSesungguhnya:', r2.summary.labaBersihSesungguhnya);
  console.log('PASS');
} catch(e) {
  console.log('ERROR:', e.message);
  console.log('Stack:', e.stack.split('\n').slice(0,5).join('\n'));
}