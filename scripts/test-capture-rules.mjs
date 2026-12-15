// Проверяем правила захвата на реальных данных из базы.
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const sb = createClient(get('NEXT_PUBLIC_SUPABASE_URL'), get('NEXT_PUBLIC_SUPABASE_ANON_KEY'))

// Те же константы, что в app/map/page.tsx
const CAPTURE_MIN_SOLDIERS = 3
const EXPAND_MIN_SOLDIERS = 1
const CAPTURE_RADIUS = 2
const EXPAND_RADIUS = 2

function hexDistance(c1, r1, c2, r2) {
  return Math.max(Math.abs(c1 - c2), Math.abs(r1 - r2), Math.abs((c1 - r1) - (c2 - r2)))
}

const { data: players } = await sb.from('players').select('*')
const { data: territories } = await sb.from('territories').select('*')

console.log(`Игроков: ${players?.length}, территорий: ${territories?.length}`)
console.log('')

for (const me of players || []) {
  const myTerrs = (territories || []).filter(t => t.owner_id === me.id)
  console.log(`── ${me.name} ──`)
  console.log(`   деньги: $${me.money}, солдат: ${me.soldiers}, территорий: ${myTerrs.length}`)

  // Проверяем правило "сначала поселение"
  if (myTerrs.length === 0) {
    console.log('   ⛔ захват запрещён: нет своих территорий (нужно основать поселение)')
    console.log('')
    continue
  }

  // Ищем чужую территорию рядом
  const enemyTerrs = (territories || []).filter(t => t.owner_id !== me.id)
  let reachable = 0, tooFar = 0
  for (const e of enemyTerrs) {
    const near = myTerrs.some(t => hexDistance(t.x, t.y, e.x, e.y) <= CAPTURE_RADIUS)
    if (near) reachable++; else tooFar++
  }
  console.log(`   чужих территорий: ${enemyTerrs.length} (в радиусе ${CAPTURE_RADIUS}: ${reachable}, далеко: ${tooFar})`)

  if ((me.soldiers || 0) < CAPTURE_MIN_SOLDIERS) {
    console.log(`   ⛔ захват запрещён: нужно ${CAPTURE_MIN_SOLDIERS} солдат, есть ${Math.floor(me.soldiers || 0)}`)
  } else {
    console.log(`   ✅ солдат достаточно (${Math.floor(me.soldiers || 0)} >= ${CAPTURE_MIN_SOLDIERS})`)
  }

  // Проверяем пустые гексы рядом (расширение)
  const emptyNear = []
  for (let c = 0; c < 18; c++) for (let r = 0; r < 12; r++) {
    const occupied = (territories || []).some(t => t.x === c && t.y === r)
    if (occupied) continue
    if (myTerrs.some(t => hexDistance(t.x, t.y, c, r) <= EXPAND_RADIUS)) emptyNear.push(`${c},${r}`)
  }
  console.log(`   свободных гексов в радиусе ${EXPAND_RADIUS}: ${emptyNear.length}`)
  console.log('')
}
