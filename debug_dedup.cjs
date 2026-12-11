const m = require('./app/lib/analysis.cjs');

// Check if dedupByOrderId is accessible
const fs = require('fs');
const code = fs.readFileSync('./app/lib/analysis.cjs', 'utf8');
const lines = code.split('\n');

// Print lines around dedupByOrderId definition and call
console.log('Lines 2794-2836:');
for (let i = 2793; i < 2836 && i < lines.length; i++) {
  console.log(`${i+1}: ${lines[i]}`);
}