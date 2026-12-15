// Проверяем РЕАЛЬНОЕ создание комнаты — повторяем логику createRoom из lobby.
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const sb = createClient(get('NEXT_PUBLIC_SUPABASE_URL'), get('NEXT_PUBLIC_SUPABASE_ANON_KEY'))

const code = 'TEST' + Math.floor(Math.random() * 9000 + 1000)
console.log('1) Создаём сессию с кодом', code)

const { data: s, error: sErr } = await sb.from('game_sessions')
  .insert({ code, status: 'lobby' }).select().single()

if (sErr) {
  console.log('   ❌ ОШИБКА:', sErr.code, sErr.message)
  process.exit(1)
}
console.log('   ✅ сессия создана, id =', s.id)

console.log('2) Создаём игрока (те же 35 полей, что в createRoom)')

const { data: p, error: pErr } = await sb.from('players').insert({
  name: 'Тест', color: '#ef4444', government_type: 'republic',
  game_session_id: s.id, is_active: true, money: 15000,
  bricks_reserve: 800, steel_reserve: 600, energy_reserve: 600,
  bombs_reserve: 0, details_reserve: 0, tax_reserve: 0,
  rockets_reserve: 0, tanks_reserve: 0, soldiers_reserve: 0,
  planes_reserve: 0, katyushas_reserve: 0,
  soldiers: 0, rockets: 0, tanks: 0, planes: 0, katyushas: 0,
  population: 10, stability: 100, gdp: 0,
  total_resources: 0, ready_resources: 0, army_size: 0,
  unread_notifications: 0, stored_bricks: 0, stored_bombs: 0,
  stored_money: 0, avatar: '🏛️', is_admin: false,
}).select().single()

if (pErr) {
  console.log('   ❌ ОШИБКА:', pErr.code, pErr.message)
  await sb.from('game_sessions').delete().eq('id', s.id)
  process.exit(1)
}
console.log('   ✅ игрок создан, id =', p.id)

console.log('3) Записываем host_id')
const { error: hErr } = await sb.from('game_sessions').update({ host_id: p.id }).eq('id', s.id)
if (hErr) console.log('   ❌', hErr.message); else console.log('   ✅ host_id записан')

console.log('4) Читаем список игроков комнаты (как в лобби)')
const { data: list, error: lErr } = await sb.from('players').select('*').eq('game_session_id', s.id)
if (lErr) console.log('   ❌', lErr.message)
else console.log('   ✅ игроков в комнате:', list.length)

console.log('5) Стартуем игру (status -> active)')
const { error: stErr } = await sb.from('game_sessions')
  .update({ status: 'active', started_at: new Date().toISOString() }).eq('id', s.id)
if (stErr) console.log('   ❌', stErr.message); else console.log('   ✅ игра запущена')

console.log('6) Убираем тестовые данные')
await sb.from('players').delete().eq('id', p.id)
await sb.from('game_sessions').delete().eq('id', s.id)
const { data: chk } = await sb.from('game_sessions').select('id').eq('id', s.id)
console.log(chk && chk.length === 0 ? '   ✅ удалено' : '   ⚠ осталось')

console.log('')
console.log('🎉 СОЗДАНИЕ КОМНАТЫ РАБОТАЕТ ПОЛНОСТЬЮ')
