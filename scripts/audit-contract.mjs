// АУДИТ КОНТРАКТА: КЛИЕНТ ↔ БАЗА
//
// Ловит ошибки вида «клиент передаёт p_to_player, а функция ждёт p_to» —
// именно из-за такой опечатки в E-17/E-18 игроки видели ложные отказы.
//
// Работает БЕЗ базы и без сети: разбирает SQL-файлы проекта (в порядке
// применения) и вызовы `sb.rpc(...)` в клиенте, затем сверяет имена параметров.
//
// ЗАПУСК: node scripts/audit-contract.mjs

import fs from 'fs'
import path from 'path'

const SQL_ORDER = [
  'supabase-schema.sql',
  'supabase-setup-all.sql',
  'supabase-fix-economy.sql',
  'supabase-security.sql',
  'supabase-money-ops.sql',
  'supabase-admin.sql',
  'supabase-economy-business.sql',
  'supabase-economy-security.sql',
  'supabase-rooms.sql',
  'supabase-sync-contract.sql',
  'supabase-p0-complete.sql',
  'supabase-b-complete.sql',
  'supabase-c-complete.sql',
  'supabase-d-complete.sql',
  'supabase-e-complete.sql',
  'supabase-trade.sql',
  'supabase-fix-economy-tick.sql',
  'supabase-fix-market-trade.sql',
  'supabase-fix-privacy.sql',
  'supabase-admin-login.sql',
]

// допускаем отсутствие файла в рабочей копии
const root = process.cwd()
const files = SQL_ORDER.filter(f => fs.existsSync(path.join(root, f)))

/** Разбор аргументов функции: [{name, hasDefault}] */
function parseArgs(argText) {
  const out = []
  let depth = 0, cur = ''
  for (const ch of argText) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(cur); cur = '' } else cur += ch
  }
  if (cur.trim()) out.push(cur)
  return out.map(a => {
    const m = a.match(/([a-zA-Z_][a-zA-Z0-9_]*)\s+([\s\S]*)/)
    if (!m) return null
    return { name: m[1], hasDefault: /\bdefault\b/i.test(m[2]) }
  }).filter(Boolean)
}

/** Все определения функций: имя -> { params, file, line } */
const funcs = new Map()
for (const f of files) {
  const src = fs.readFileSync(path.join(root, f), 'utf8')
  const re = /create\s+or\s+replace\s+function\s+public\.([a-zA-Z0-9_]+)\s*\(([\s\S]*?)\)\s*returns/gi
  let m
  while ((m = re.exec(src))) {
    const name = m[1]
    const params = parseArgs(m[2])
    const line = src.slice(0, m.index).split('\n').length
    funcs.set(name, { params, file: f, line })
  }
}

/** Вызовы в клиенте: rpc('name', { p_x: ..., p_y }) */
const calls = []
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.next') continue
      walk(p)
    } else if (/\.(tsx?|jsx?)$/.test(entry.name)) {
      const src = fs.readFileSync(p, 'utf8')
      // ловим и прямой .rpc(...), и обёртку callRpc(...) из lib/dbw.ts
      const re = /(?:\brpc\(\s*|\bcallRpc\(\s*)'([a-zA-Z0-9_]+)'\s*(?:,\s*\{([\s\S]*?)\}\s*\)|\s*\))/g
      let m
      while ((m = re.exec(src))) {
        const name = m[1]
        const body = m[2] || ''
        // Ключи берём только на верхнем уровне объекта: иначе «a ? b : c»
        // и вложенные объекты дают ложные срабатывания.
        const parts = []
        let depth = 0, cur = ''
        for (const ch of body) {
          if (ch === '{' || ch === '(' || ch === '[') depth++
          if (ch === '}' || ch === ')' || ch === ']') depth--
          if (ch === ',' && depth === 0) { parts.push(cur); cur = '' } else cur += ch
        }
        if (cur.trim()) parts.push(cur)
        const keys = parts
          .map(p => p.match(/^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:/))
          .filter(Boolean)
          .map(m => m[1])
        const line = src.slice(0, m.index).split('\n').length
        calls.push({ name, keys, file: path.relative(root, p).replace(/\\/g, '/'), line })
      }
    }
  }
}
walk(path.join(root, 'app'))
walk(path.join(root, 'lib'))

const problems = []
for (const call of calls) {
  const fn = funcs.get(call.name)
  if (!fn) { problems.push({ kind: 'нет функции', call }); continue }
  const names = new Set(fn.params.map(p => p.name))
  const unknown = call.keys.filter(k => !names.has(k))
  const required = fn.params.filter(p => !p.hasDefault).map(p => p.name)
  const missing = required.filter(r => !call.keys.includes(r))
  if (unknown.length) problems.push({ kind: 'лишние параметры', call, fn, extra: unknown })
  if (missing.length) problems.push({ kind: 'не хватает параметров', call, fn, extra: missing })
}

console.log('='.repeat(64))
console.log('СВЕРКА КОНТРАКТА: КЛИЕНТ ↔ SQL')
console.log('='.repeat(64))
console.log(`SQL-файлов: ${files.length} · функций: ${funcs.size} · вызовов в клиенте: ${calls.length}`)

const used = new Set(calls.map(c => c.name))
const unused = [...funcs.keys()].filter(n => !used.has(n))
console.log(`\nФункции в базе, которые клиент не вызывает (${unused.length}):`)
console.log('  ' + unused.join(', '))

if (!problems.length) {
  console.log('\n✅ Расхождений в параметрах нет')
  process.exit(0)
}

console.log(`\n❌ Найдено расхождений: ${problems.length}\n`)
for (const p of problems) {
  const loc = `${p.call.file}:${p.call.line}`
  if (p.kind === 'нет функции') {
    console.log(`  [нет функции] ${loc} → rpc('${p.call.name}') — в SQL такой функции нет`)
  } else {
    console.log(`  [${p.kind}] ${loc} → rpc('${p.call.name}')`)
    console.log(`      клиент: ${p.call.keys.join(', ') || '(без параметров)'}`)
    console.log(`      SQL   : ${p.fn.params.map(x => x.name + (x.hasDefault ? '?' : '')).join(', ')}  (${p.fn.file}:${p.fn.line})`)
    console.log(`      лишние/недостающие: ${p.extra.join(', ')}`)
  }
}
process.exit(2)
