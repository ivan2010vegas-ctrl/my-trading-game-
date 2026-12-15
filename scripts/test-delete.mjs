// ТОЧНАЯ проверка удаления: RLS может вернуть «успех», удалив 0 строк.
// Поэтому проверяем не ошибку, а СУЩЕСТВУЕТ ЛИ СТРОКА ПОСЛЕ ЗАПРОСА.
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const sb = createClient(get('NEXT_PUBLIC_SUPABASE_URL'), get('NEXT_PUBLIC_SUPABASE_ANON_KEY'))

const { data: auth } = await sb.auth.signInAnonymously()
const uid = auth.user.id
console.log('uid =', uid.slice(0, 8) + '...\n')

// Создаём комнату и игрока (свои, чтобы RLS точно позволил их видеть)
const sid = crypto.randomUUID()
const code = 'DEL' + Math.floor(Math.random() * 9000 + 1000)
const { error: sErr } = await sb.from('game_sessions').insert({ id: sid, code, status: 'lobby' })
if (sErr) { console.log('не создал сессию:', sErr.message); process.exit(1) }
console.log('создана сессия', code)

const { data: me } = await sb.from('players').insert({
  name: 'ТЕСТ-УДАЛ', color: '#00f', game_session_id: sid,
  owner_user_id: uid,
}).select().single()
console.log('создан игрок, id =', me.id.slice(0, 8) + '...')

let holes = 0

// ── 1. УДАЛЕНИЕ ЧУЖОЙ/СВОЕЙ СЕССИИ ──
console.log('\n--- 1. Удаление игровой сессии ---')
{
  const { error } = await sb.from('game_sessions').delete().eq('id', sid)
  const { data: still } = await sb.from('game_sessions').select('id').eq('id', sid).maybeSingle()
  if (still) {
    console.log('✅ сессия НЕ удалена (RLS отфильтровал)')
    if (error) console.log('   ответ:', error.message.slice(0, 60))
  } else {
    console.log('❌ ДЫРА: сессия реально УДАЛЕНА')
    holes++
  }
}

// ── 2. УДАЛЕНИЕ ТЕРРИТОРИИ ──
console.log('\n--- 2. Удаление территории ---')
{
  const { data: terr } = await sb.from('territories').insert({
    x: 17, y: 11, owner_id: me.id, base_income: 100, stability: 0,
  }).select().single()

  if (!terr) {
    console.log('⚠ не удалось создать территорию (возможно, гекс занят)')
  } else {
    const { error } = await sb.from('territories').delete().eq('id', terr.id)
    const { data: still } = await sb.from('territories').select('id').eq('id', terr.id).maybeSingle()
    if (still) {
      console.log('✅ территория НЕ удалена (RLS отфильтровал)')
      if (error) console.log('   ответ:', error.message.slice(0, 60))
    } else {
      console.log('❌ ДЫРА: территория реально УДАЛЕНА любым игроком')
      holes++
    }
  }
}

// ── 3. ПОДМЕНА ВЛАДЕЛЬЦА ТЕРРИТОРИИ ──
console.log('\n--- 3. Перехват чужой территории ---')
{
  const { data: terr } = await sb.from('territories').select('id, owner_id').eq('owner_id', me.id).maybeSingle()
  if (terr) {
    const fakeOwner = crypto.randomUUID()
    const { error } = await sb.from('territories').update({ owner_id: fakeOwner }).eq('id', terr.id)
    const { data: after } = await sb.from('territories').select('owner_id').eq('id', terr.id).single()
    if (after?.owner_id === fakeOwner) {
      console.log('❌ ДЫРА: владельца территории можно подменить')
      holes++
    } else {
      console.log('✅ владелец защищён', error ? '— ' + error.message.slice(0, 50) : '')
    }
  } else {
    console.log('⏭ территории нет — пропуск')
  }
}

// ── Уборка ──
await sb.from('players').delete().eq('id', me.id)
await sb.from('game_sessions').delete().eq('id', sid)

console.log('\n' + '='.repeat(52))
console.log(holes === 0 ? '🎉 Реальных дыр нет' : `⚠ РЕАЛЬНЫХ ДЫР: ${holes}`)
process.exit(0)
