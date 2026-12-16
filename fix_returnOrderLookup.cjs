const fs = require('fs');
let content = fs.readFileSync('app/page.js', 'utf8');

// Remove lines 918-925 (the unused global variable declarations)
const lines = content.split('\n');
// Lines 918-925 are indices 917-924 (0-indexed)
const newLines = lines.filter((line, index) => {
  // Keep lines before 918 and after 925
  return index < 917 || index > 924;
});
fs.writeFileSync('app/page.js', newLines.join('\n'));
console.log('Removed unused global variable declarations');
console.log('Removed lines:', lines.slice(917, 925));