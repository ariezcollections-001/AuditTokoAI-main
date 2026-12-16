const fs = require('fs');
const content = fs.readFileSync('app/page.js', 'utf8');
const lines = content.split('\n');
for (let i = 952; i <= 997; i++) {
  console.log(i+1 + ': ' + JSON.stringify(lines[i]));
}