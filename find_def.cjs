const fs = require('fs');
const p = 'node_modules/@future-agi/omega-core/dist/types.d.ts';
const c = fs.readFileSync(p, 'utf8');
const i = c.indexOf('RuntimeJournalOptions');
console.log(c.slice(i - 200, i + 2500));
