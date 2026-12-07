import sys

with open('c:/Users/ARIEZ/Desktop/shopee-profit-auditor/app/page.js', 'r') as f:
    content = f.read()

old = """          const normalizeOrderId = (id) => String(id || '').replace(/[#\\s\"'-]/g, '').toUpperCase()"""
new = """          const normalizeOrderId = (id) => {
            let s = String(id || '').trim()
            // Handle scientific notation from Excel (e.g., 5.7689E+17 -> 576890123456789001)
            const sciMatch = s.match(/^(\\d+\\.?\\d*)E([+-]?\\d+)$/i)
            if (sciMatch) {
              const [, mantissa, exp] = sciMatch
              const [intPart, fracPart = ''] = mantissa.split('.')
              let digits = intPart + fracPart
              const e = parseInt(exp)
              if (e >= 0) {
                const neededZeros = e - fracPart.length
                if (neededZeros > 0) digits += '0'.repeat(neededZeros)
                digits = digits.replace('.', '')
              } else {
                digits = '0.' + '0'.repeat(-e - 1) + digits
              }
              s = digits
            }
            return s.replace(/[#\\s\"'-]/g, '').toUpperCase()
          }"""

if old in content:
    content = content.replace(old, new, 1)
    with open('c:/Users/ARIEZ/Desktop/shopee-profit-auditor/app/page.js', 'w') as f:
        f.write(content)
    print('SUCCESS: normalizeOrderId updated')
else:
    print('FAILED: old text not found')
    idx = content.find('normalizeOrderId')
    if idx >= 0:
        print(f'Found at {idx}:')
        print(repr(content[idx:idx+120]))