// АУДИТ МИГРАЦИЙ: «а не откатит ли файл то, что уже исправлено?»
//
// В проекте много точечных SQL-файлов, и в них одни и те же функции
// переопределяются по нескольку раз. Главная ловушка: повторно запустить
// старый файл (например, supabase-p0-complete.sql) — и он молча вернёт
// старую версию функции, откатив ботов, длительность матча, починку тика.
//
// Скрипт ничего не меняет: он читает все SQL-файлы в КАНОНИЧЕСКОМ порядке
// (scripts/lib/sql-order.mjs) и показывает:
//   1. какие функции определены в нескольких файлах и какая версия «живая»;
//   2. какие файлы опасны при повторном запуске (сколько функций откатят);
//   3. где DDL без `if not exists` (повторный запуск упадёт);
//   4. битые `$$`-блоки и отсутствующие из порядка файлы.
//
// ЗАПУСК: node scripts/audit-migrations.mjs

import fs from 'fs'
import path from 'path'
import { SQL_ORDER } from './lib/sql-order.mjs'

const root = process.cwd()
let problems = 0, warnings = 0
const ok = (m) => console.log('  ✅ ' + m)
const warn = (m) => { console.log('  ⚠  ' + m); warnings++ }
const bad = (m) => { console.log('  ❌ ' + m); problems++ }
const note = (m) => console.log('     · ' + m)
const step = (m) => console.log('\n' + '─'.repeat(66) + '\n' + m + '\n' + '─'.repeat(66))

// ── 0. Файлы на месте и блоки $$ закрыты ──
step('0. ЦЕЛОСТНОСТЬ ФАЙЛОВ')
const present = []
for (const f of SQL_ORDER) {
  if (!fs.existsSync(path.join(root, f))) { bad(`нет файла из порядка: ${f}`); continue }
  present.push(f)
  const src = fs.readFileSync(path.join(root, f), 'utf8')
  const dollars = (src.match(/\$\$/g) || []).length
  if (dollars % 2 !== 0) bad(`${f}: непарные $$ (${dollars}) — PL/pgSQL не скомпилируется`)
}
ok(`${present.length} файлов из ${SQL_ORDER.length} на месте, $$ парные`)

// ── 1. Кто определяет функции ──
step('1. КТО ОПРЕДЕЛЯЕТ ФУНКЦИИ (последний файл = живая версия)')
const defs = new Map() // fn -> [{ file, idx }]
for (let idx = 0; idx < present.length; idx++) {
  const f = present[idx]
  const src = fs.readFileSync(path.join(root, f), 'utf8')
  const re = /create\s+or\s+replace\s+function\s+public\.([a-zA-Z0-9_]+)\s*\(/gi
  let m
  while ((m = re.exec(src))) {
    const fn = m[1]
    if (!defs.has(fn)) defs.set(fn, [])
    defs.get(fn).push({ file: f, idx })
  }
}
const multi = [...defs.entries()].filter(([, v]) => v.length > 1)
ok(`функций: ${defs.size}, из них переопределяются: ${multi.length}`)

// ── 2. Опасность повторного запуска старых файлов ──
step('2. ОПАСНЫЕ ПОВТОРНЫЕ ЗАПУСКИ')
const danger = new Map() // file -> Set(fn)
for (const [fn, list] of multi) {
  const final = list[list.length - 1]
  for (const d of list.slice(0, -1)) {
    if (!danger.has(d.file)) danger.set(d.file, new Set())
    danger.get(d.file).add(fn)
  }
}
// файл с защитой сам откажется запускаться — это нормально
const guarded = (file) => fs.readFileSync(path.join(root, file), 'utf8').includes('ФАЙЛ УСТАРЕЛ')
if (danger.size === 0) ok('нет файлов, которые откатывали бы чужие правки')
else {
  for (const [file, fns] of [...danger.entries()].sort((a, b) => b[1].size - a[1].size)) {
    if (fns.size < 3) continue
    if (guarded(file)) {
      note(`${file}: переопределяет ${fns.size} функций, но ЗАЩИЩЁН — сам откажется запускаться`)
    } else {
      warn(`${file}: при повторном запуске откатит ${fns.size} функций`)
      note([...fns].slice(0, 8).join(', ') + (fns.size > 8 ? ' …' : ''))
    }
  }
  const small = [...danger.entries()].filter(([, st]) => st.size < 3)
  if (small.length) note(`ещё ${small.length} файлов переопределяют по 1–2 функции (обычно безопасно)`)
}

// ── 3. Идемпотентность DDL ──
step('3. ИДЕМПОТЕНТНОСТЬ (повторный запуск не должен падать)')
let ddlWarn = 0
for (const f of present) {
  const src = fs.readFileSync(path.join(root, f), 'utf8')
  const noIfNotExists = [...src.matchAll(/create\s+(?:unique\s+)?(?:index|table)\s+(?!if\s+not\s+exists)/gi)]
  if (noIfNotExists.length) { warn(`${f}: ${noIfNotExists.length}× CREATE без "if not exists"`); ddlWarn++ }
}
if (!ddlWarn) ok('все CREATE INDEX/TABLE с if not exists')

// ── 4. Сиды и удаления, которые могут сломать данные ──
step('4. ОПАСНЫЕ ПАТТЕРНЫ (просмотреть глазами)')
const risky = []
for (const f of present) {
  const src = fs.readFileSync(path.join(root, f), 'utf8')
  const truncates = (src.match(/truncate\s+public\./gi) || []).length
  const drops = (src.match(/drop\s+table\s+(?!if\s+exists)/gi) || []).length
  if (truncates || drops) risky.push(`${f}: truncate ${truncates}, drop table ${drops}`)
}
if (risky.length === 0) ok('нет truncate / drop table без if exists')
else risky.forEach(warn)

// ── 5. Сводка ──
step('ИТОГ')
console.log(`  проблем: ${problems} · предупреждений: ${warnings}`)
if (problems === 0) {
  console.log('\n  Порядок применения — scripts/lib/sql-order.mjs и SQL-ПОРЯДОК.md.')
  console.log('  Главное правило: после точечных миграций НЕ запускать старые файлы повторно.')
}
process.exit(problems === 0 ? 0 : 2)
