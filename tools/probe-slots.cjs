const fs = require('node:fs')
const p = 'D:\\deepseek\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-client-ui-plugin-manager\\lib\\client.js'
const s = fs.readFileSync(p, 'utf8')
for (const term of ['slots.inject(`main`', 'slots.inject(\'main\'', 'name:`main`', 'name:\'main\'', 'key:`plugins`', 'key:\'plugins\'', 'sidebar.panellist']) {
  let from = 0
  let count = 0
  while (count < 3) {
    const i = s.indexOf(term, from)
    if (i < 0) break
    console.log('TERM', term, 'AT', i)
    console.log(s.slice(Math.max(0, i - 350), i + 650))
    from = i + term.length
    count += 1
  }
}
