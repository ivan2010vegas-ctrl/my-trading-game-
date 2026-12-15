// Проверка realtime на временных данных: создаём → проверяем события → удаляем.
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const sb = createClient(get('NEXT_PUBLIC_SUPABASE_URL'), get('NEXT_PUBLIC_SUPABASE_ANON_KEY'))
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

console.log('Realtime: проверяю на временных данных\n')

// Создаём тестового игрока
const { data: p, error: pe } = await sb.from('players')
  .insert({ name: 'REALTIME-TEST', color: '#000000', money: 1000, soldiers: 0 })
  .select().single()
if (pe) { console.log('не удалось создать тестового игрока:', pe.message); process.exit(1) }
console.log(`создан тестовый игрок id=${p.id}`)
await sleep(1000)

// Тест 1: событие INSERT в players
const r1 = { v: null }
const ch1 = sb.channel('t1-' + Math.random().toString(36).slice(2))
ch1.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'players' }, (x) => { r1.v = x })
await new Promise((r) => { const to = setTimeout(r, 10000); ch1.subscribe((s) => { if (s === 'SUBSCRIBED' || s === 'CHANNEL_ERROR') { clearTimeout(to); r() } }) })

const { data: p2 } = await sb.from('players')
  .insert({ name: 'REALTIME-TEST-2', color: '#111111', money: 2000, soldiers: 0 })
  .select().single()

const ms1 = await new Promise((res) => {
  const t0 = Date.now(); const iv = setInterval(() => {
    if (r1.v) { clearInterval(iv); res(Date.now() - t0) }
    if (Date.now() - t0 > 12000) { clearInterval(iv); res(null) }
  }, 150)
})
console.log(`  ${ms1 !== null ? '✅' : '❌'} players INSERT   ${ms1 !== null ? `за ${ms1} мс` : 'НЕ пришло'}`)
await sb.removeChannel(ch1); await sleep(1500)

// Тест 2: событие UPDATE в players
const r2 = { v: null }
const ch2 = sb.channel('t2-' + Math.random().toString(36).slice(2))
ch2.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'players' }, (x) => { r2.v = x })
await new Promise((r) => { const to = setTimeout(r, 10000); ch2.subscribe((s) => { if (s === 'SUBSCRIBED' || s === 'CHANNEL_ERROR') { clearTimeout(to); r() } }) })

await sb.from('players').update({ money: 5000 }).eq('id', p.id)
const ms2 = await new Promise((res) => {
  const t0 = Date.now(); const iv = setInterval(() => {
    if (r2.v) { clearInterval(iv); res(Date.now() - t0) }
    if (Date.now() - t0 > 12000) { clearInterval(iv); res(null) }
  }, 150)
})
console.log(`  ${ms2 !== null ? '✅' : '❌'} players UPDATE   ${ms2 !== null ? `за ${ms2} мс` : 'НЕ пришло'}`)
await sb.removeChannel(ch2); await sleep(1500)

// Тест 3: чат INSERT
const r3 = { v: null }
const ch3 = sb.channel('t3-' + Math.random().toString(36).slice(2))
ch3.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, (x) => { r3.v = x })
await new Promise((r) => { const to = setTimeout(r, 10000); ch3.subscribe((s) => { if (s === 'SUBSCRIBED' || s === 'CHANNEL_ERROR') { clearTimeout(to); r() } }) })

const { data: m } = await sb.from('chat_messages').insert({ player_id: p.id, message: 'probe' }).select().single()
const ms3 = await new Promise((res) => {
  const t0 = Date.now(); const iv = setInterval(() => {
    if (r3.v) { clearInterval(iv); res(Date.now() - t0) }
    if (Date.now() - t0 > 12000) { clearInterval(iv); res(null) }
  }, 150)
})
console.log(`  ${ms3 !== null ? '✅' : '❌'} chat INSERT      ${ms3 !== null ? `за ${ms3} мс` : 'НЕ пришло'}`)
await sb.removeChannel(ch3)

// Уборка
await sb.from('chat_messages').delete().eq('id', m?.id)
await sb.from('players').delete().eq('id', p.id)
await sb.from('players').delete().eq('id', p2?.id)
console.log('\nтестовые данные удалены')
process.exit(0)
