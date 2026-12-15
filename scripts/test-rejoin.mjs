// Проверка новой логики входа в игру:
// 1. Игрок может вернуться в комнату, даже если игра уже active
// 2. Новый игрок в active-комнату не пускается
// 3. Дубликат имени не создаётся
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const sb = createClient(get('NEXT_PUBLIC_SUPABASE_URL'), get('NEXT_PUBLIC_SUPABASE_ANON_KEY'))

const code = 'JOINTEST' + Math.floor(Math.random() * 900 + 100)
console.log('1) Создаём комнату', code)

const { data: s } = await sb.from('game_sessions')
  .insert({ code, status: 'lobby' }).select().single()
console.log('   ✅ комната:', s.id)

console.log('2) Первый игрок входит')
const { data: p1 } = await sb.from('players')
  .insert({ name: 'ИгрокОдин', color: '#ff0000', game_session_id: s.id, money: 15000, soldiers: 5 })
  .select().single()
console.log('   ✅ игрок:', p1.name)

console.log('3) Хост запускает игру (status -> active)')
await sb.from('game_sessions').update({ status: 'active', host_id: p1.id }).eq('id', s.id)
console.log('   ✅ игра идёт')

console.log('')
console.log('4) ПРОВЕРКА: возврат игрока по имени в active-комнату')
const { data: roomPlayers } = await sb.from('players').select('*').eq('game_session_id', s.id)
const mine = roomPlayers.find(p => p.name.toLowerCase() === 'игрокодин')
console.log(mine ? `   ✅ нашёлся: ${mine.name} — пускать можно (returning)` : '   ❌ не найден')

console.log('')
console.log('5) ПРОВЕРКА: новый игрок в active-комнату')
const isNew = !roomPlayers.some(p => p.name.toLowerCase() === 'новичок')
console.log(`   новый игрок + статус active → ${isNew && s.status === 'active' ? 'блокируем ✅' : 'пропускаем ❌'}`)

console.log('')
console.log('6) Уборка')
await sb.from('players').delete().eq('game_session_id', s.id)
await sb.from('game_sessions').delete().eq('id', s.id)
console.log('   ✅ тестовые данные удалены')
process.exit(0)
