// Состояние базы: что реально есть сейчас (для планирования теста)
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const sb = createClient(get('NEXT_PUBLIC_SUPABASE_URL'), get('NEXT_PUBLIC_SUPABASE_ANON_KEY'))

await sb.auth.signInAnonymously()

const tables = [
  'game_sessions','players','territories','buildings','map_tanks',
  'hex_resources','map_terrain','stocks','user_stocks','profiles',
  'custom_currencies','currency_holdings','commodity_holdings',
  'notifications','event_log','chat_messages','diplomacy',
]

console.log('=== СОДЕРЖИМОЕ БАЗЫ ===')
for (const t of tables) {
  const { count, error } = await sb.from(t).select('*', { count: 'exact', head: true })
  if (error) console.log(`  ${t.padEnd(22)} ошибка ${error.code}`)
  else console.log(`  ${t.padEnd(22)} ${count}`)
}

console.log('\n=== СЕССИИ ===')
const { data: s } = await sb.from('game_sessions').select('*')
for (const sess of s || []) {
  const { data: p } = await sb.from('players').select('id,name,money,owner_user_id').eq('game_session_id', sess.id)
  console.log(`  ${sess.code} [${sess.status}] игроков: ${(p || []).length}`)
  for (const pl of p || []) {
    console.log(`     ${pl.name.padEnd(12)} $${Math.round(pl.money || 0).toString().padEnd(8)} owner=${pl.owner_user_id ? 'привязан' : 'НЕ привязан'}`)
  }
}

console.log('\n=== ПРОВЕРКА: есть ли непривязанные игроки ===')
const { data: unclaimed } = await sb.from('players').select('id,name').is('owner_user_id', null)
console.log(`  без владельца: ${(unclaimed || []).length}`)
for (const p of unclaimed || []) console.log(`     ${p.name}`)

console.log('\n=== ДЕНЕЖНАЯ МАССА ===')
const { data: ms, error: mse } = await sb.from('money_supply').select('*')
if (mse) console.log('  money_supply:', mse.code, mse.message)
else console.log('  ', JSON.stringify(ms))

process.exit(0)
