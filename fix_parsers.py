import re

with open('app\\lib\\analysis.cjs', 'r') as f:
    content = f.read()

old = 'totalOrders, deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0)'
new = 'totalOrders, returnedOrders: returnedOrders || [], deductionBreakdown: Object.values(deductionBreakdownMap).filter(d => d.amount > 0)'

count = content.count(old)
content = content.replace(old, new)

with open('app\\lib\\analysis.cjs', 'w') as f:
    f.write(content)

print(f'Replaced {count} occurrences')