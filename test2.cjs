const m = require('./app/lib/analysis.cjs');
const test = { a: 1, b: 2 };
const result = Object.keys(test).map(k => k);
console.log('Object.keys().map() works:', JSON.stringify(result));
console.log('Module loaded OK');