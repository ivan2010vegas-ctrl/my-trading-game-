// Проверка ДВУХ оставшихся дыр:
//  1. Отрицательная сумма в spend_my_resources → начисление вместо списания
//  2. Правка своего profiles.balance напрямую
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const sb = createClient(get('NEXT_PUBLIC_SUPABASE_URL'), get('NEXT_PUBLIC_SUPABASE_ANON_KEY'))

const { data: auth } = await sb.auth.signInAnonymously()
const uid = auth.user.id
console.log('вошли, uid =', uid.slice(0, 8) + '...\n')

// Создаём игрока
const sid = crypto.randomUUID()
await sb.from('game_sessions').insert({ id: sid, code: 'NEG' + Math.floor(Math.random()*9000+1000), status: 'lobby' })
const { data: me } = await sb.from('players').insert({
  name: 'ТЕСТ-ОТРИЦ', color: '#0f0', game_session_id: sid,
  owner_user_id: uid, money: 1000,
}).select().single()

const before = Number((await sb.from('players').select('money').eq('id', me.id).single()).data.money)
console.log('стартовый баланс:', before)

let holes = 0

// ── ДЫРА A: отрицательное списание ──
console.log('\n--- A. spend_my_resources с ОТРИЦАТЕЛЬНОЙ суммой ---')
{
  const { data, error } = await sb.rpc('spend_my_resources', { d_money: -100000 })
  const after = Number((await sb.from('players').select('money').eq('id', me.id).single()).data.money)
  if (after > before) {
    console.log(`❌ ДЫРА A: списание -100000 дало +${after - before} (стало ${after})`)
    holes++
  } else {
    console.log(`✅ отрицательная сумма отклонена (${error?.message?.slice(0,70) || 'баланс не изменился'})`)
  }
}

// ── ДЫРА B: отрицательные ресурсы ──
console.log('\n--- B. spend_my_resources с отрицательными РЕСУРСАМИ ---')
{
  const b0 = Number((await sb.from('players').select('bricks_reserve').eq('id', me.id).single()).data.bricks_reserve)
  await sb.rpc('spend_my_resources', { d_bricks: -5000 })
  const b1 = Number((await sb.from('players').select('bricks_reserve').eq('id', me.id).single()).data.bricks_reserve)
  if (b1 > b0) { console.log(`❌ ДЫРА B: бетон вырос с ${b0} до ${b1}`); holes++ }
  else console.log(`✅ ресурсы защищены (${b0} → ${b1})`)
}

// ── ДЫРА C: profiles.balance напрямую ──
console.log('\n--- C. прямая правка profiles.balance ---')
{
  // Создаём себе профиль
  await sb.from('profiles').insert({ id: me.id, username: 'ТЕСТ-ОТРИЦ', balance: 100, owner_user_id: uid })
  const p0 = Number((await sb.from('profiles').select('balance').eq('id', me.id).maybeSingle()).data?.balance ?? 0)

  const { error } = await sb.from('profiles').update({ balance: 999999999 }).eq('id', me.id)
  const p1 = Number((await sb.from('profiles').select('balance').eq('id', me.id).maybeSingle()).data?.balance ?? 0)

  if (p1 > p0) { console.log(`❌ ДЫРА C: профиль изменён ${p0} → ${p1}`); holes++ }
  else console.log(`✅ профиль защищён (${p0} → ${p1})${error ? ' — ' + error.message.slice(0,50) : ''}`)
}

// ── ДЫРА D: add_my_resources с отрицательным (должна быть закрыта) ──
console.log('\n--- D. add_my_resources с отрицательным (контроль) ---')
{
  const { error } = await sb.rpc('add_my_resources', { d_money: -50000 })
  const after = Number((await sb.from('players').select('money').eq('id', me.id).single()).data.money)
  if (error) console.log('✅ отклонено:', error.message.slice(0, 60))
  else if (after < 1000) { console.log(`❌ ДЫРА D: add_my_resources списал до ${after}`); holes++ }
  else console.log('✅ безопасно')
}

// Уборка
await sb.from('profiles').delete().eq('id', me.id)
await sb.from('players').delete().eq('id', me.id)
await sb.from('game_sessions').delete().eq('id', sid)

console.log('\n' + '='.repeat(52))
console.log(holes === 0 ? '🎉 Денежные операции защищены' : `⚠ НАЙДЕНО ДЫР: ${holes}`)
process.exit(0)
