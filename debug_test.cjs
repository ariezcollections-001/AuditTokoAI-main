const m = require('./app/lib/analysis.cjs');
try {
  const r = m.dispatchParseReport(
    [{'No. Pesanan':'ORD-001','Nama Produk':'Produk A','SKU':'SKU-001','Harga Jual':100000,'Qty':2,'Total Penghasilan':180000,'Status':'Selesai'}],
    {orderId:'No. Pesanan',productName:'Nama Produk',sku:'SKU',productPrice:'Harga Jual',quantity:'Qty',settlementAmount:'Total Penghasilan',status:'Status'},
    [],
    {},{},0,{},0
  );
  console.log('OK:', JSON.stringify({totalGross: r.summary.totalGross, settlementAmount: r.summary.settlementAmount, products: r.products.length}));
} catch(e) {
  console.log('ERROR:', e.message);
  console.log('Stack:', e.stack.split('\n').slice(0,3).join('\n'));
}