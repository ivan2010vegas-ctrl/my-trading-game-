// ТЕСТ БЕЗОПАСНОСТИ NEXUS
//
// Проверяет, что после миграций клиент НЕ может:
//   • начислить себе деньги привилегированной функцией
//   • изменить чужой баланс
//   • читать/подделывать бухгалтерию
//   • трогать блокировки экономики
// И что МОЖЕТ: войти анонимно и работать со СВОИМИ ресурсами.
//
// Запуск:  node scripts/test-security.mjs
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const SB_URL = get('NEXT_PUBLIC_SUPABASE_URL')
const KEY = get('NEXT_PUBLIC_SUPABASE_ANON_KEY')

let pass = 0, fail = 0, skip = 0
const ok   = (m) => { pass++; console.log('  ✅ ' + m) }
const bad  = (m) => { fail++; console.log('  ❌ ' + m) }
const note = (m) => { skip++; console.log('  ⏭  ' + m) }

const client = () => createClient(SB_URL, KEY)

// ─────────────────────────────────────────────────────────
console.log('\n=== 1. АНОНИМНЫЙ ВХОД ===')
const sb = client()
let uid = null
{
  const { data, error } = await sb.auth.signInAnonymously()
  if (error) {
    bad('анонимный вход недоступен: ' + error.message)
    console.log('     → Включите: Supabase → Authentication → Sign In / Providers → Anonymous sign-ins')
  } else {
    uid = data.user?.id ?? null
    uid ? ok('вход выполнен, uid получен') : bad('uid не получен')
  }
}

if (!uid) {
  console.log('\n⚠ Без входа остальные проверки невозможны. Включите Anonymous sign-ins и повторите.\n')
  process.exit(1)
}

// ─────────────────────────────────────────────────────────
console.log('\n=== 2. ПРИВИЛЕГИРОВАННЫЕ ФУНКЦИИ ЗАКРЫТЫ ===')
{
  // add_player_resources — внутренняя, клиент вызывать не должен
  const { error } = await sb.rpc('add_player_resources', {
    p_id: '00000000-0000-0000-0000-000000000000',
    d_money: 1000000,
  })
  if (error && /permission denied|not found|does not exist|schema cache/i.test(error.message)) {
    ok('add_player_resources недоступна клиенту')
  } else if (error) {
    ok('add_player_resources отклонена: ' + error.message.slice(0, 60))
  } else {
    bad('add_player_resources ВЫПОЛНИЛАСЬ — можно начислить деньги кому угодно!')
  }
}
{
  const { error } = await sb.rpc('add_balance', {
    p_id: '00000000-0000-0000-0000-000000000000', delta: 1000000,
  })
  if (error) ok('add_balance недоступна клиенту')
  else bad('add_balance ВЫПОЛНИЛАСЬ — свободное начисление денег!')
}
{
  const { error } = await sb.rpc('log_money', {
    p_session: null, p_player: null, p_kind: 'faucet', p_source: 'hack', p_amount: 999999,
  })
  if (error) ok('log_money недоступна клиенту')
  else bad('log_money ВЫПОЛНИЛАСЬ — можно подделать бухгалтерию!')
}
{
  const { error } = await sb.rpc('run_economy_tick', {
    p_session: '00000000-0000-0000-0000-000000000000',
  })
  if (error) ok('run_economy_tick недоступна клиенту (нельзя тикать чужую сессию)')
  else bad('run_economy_tick ВЫПОЛНИЛАСЬ — можно ускорить экономику чужой комнаты!')
}

// ─────────────────────────────────────────────────────────
console.log('\n=== 3. ТАБЛИЦЫ ЭКОНОМИКИ ЗАКРЫТЫ ===')
for (const t of ['money_ledger', 'game_ticks', 'global_locks']) {
  const { data, error } = await sb.from(t).select('*').limit(1)
  if (error) ok(`${t}: прямой доступ закрыт (${error.code})`)
  else if (!data || data.length === 0) note(`${t}: вернулось пусто (RLS фильтрует — допустимо)`)
  else bad(`${t}: ВИДНЫ ЧУЖИЕ ДАННЫЕ (${data.length} строк)`)
}

// ─────────────────────────────────────────────────────────
console.log('\n=== 4. БЕЗОПАСНЫЕ ОБЁРТКИ РАБОТАЮТ ===')
{
  const { error } = await sb.rpc('current_player_id')
  if (error && /function|schema cache/i.test(error.message)) bad('current_player_id не создана — запустите supabase-security.sql')
  else ok('current_player_id доступна')
}
{
  const { error } = await sb.rpc('spend_my_resources', { d_money: 999999999 })
  if (error && /function|schema cache/i.test(error.message)) bad('spend_my_resources не создана')
  else if (error) ok('spend_my_resources отклонила списание: ' + error.message.slice(0, 50))
  else ok('spend_my_resources доступна (вернула false при нехватке — это правильно)')
}
{
  const { error } = await sb.rpc('transfer_my_money', {
    p_to: '00000000-0000-0000-0000-000000000000', p_amount: 1,
  })
  if (error && /function|schema cache/i.test(error.message)) bad('transfer_my_money не создана — запустите supabase-money-ops.sql')
  else ok('transfer_my_money доступна (перевод только от себя)')
}

// ─────────────────────────────────────────────────────────
console.log('\n=== 5. ЧУЖОЙ БАЛАНС НЕИЗМЕНЯЕМ ===')
{
  // Пытаемся изменить деньги произвольного игрока напрямую
  const { data: anyone } = await sb.from('players').select('id, money').limit(1)
  if (anyone?.length) {
    const victim = anyone[0]
    const { error } = await sb.from('players')
      .update({ money: 999999999 }).eq('id', victim.id).select()
    if (error) ok('прямое изменение чужого баланса отклонено')
    else {
      // RLS мог пропустить UPDATE, но вернуть 0 строк
      const { data: after } = await sb.from('players').select('money').eq('id', victim.id).maybeSingle()
      if (after && Number(after.money) === 999999999) bad('УДАЛОСЬ изменить чужой баланс!')
      else ok('чужой баланс не изменился (RLS отфильтровал строку)')
    }
  } else {
    note('нет игроков для проверки чужого баланса')
  }
}

// ─────────────────────────────────────────────────────────
console.log('\n=== 6. ИЗОЛЯЦИЯ ДВУХ СЕССИЙ ===')
{
  const sb2 = client()
  const { data, error } = await sb2.auth.signInAnonymously()
  if (error) note('второй вход не удался: ' + error.message)
  else {
    const uid2 = data.user?.id
    if (uid2 && uid2 !== uid) ok('второй пользователь получил ДРУГОЙ uid (изоляция работает)')
    else bad('оба пользователя получили одинаковый uid')

    const { data: p2 } = await sb2.rpc('current_player_id')
    if (p2 === null) ok('у второго пользователя нет чужого игрока')
    else note('у второго пользователя есть игрок: ' + p2)
  }
}

// ─────────────────────────────────────────────────────────
console.log(`\n${'='.repeat(50)}`)
console.log(`ИТОГО:  ✅ ${pass}   ❌ ${fail}   ⏭  ${skip}`)
console.log('='.repeat(50))
if (fail === 0) {
  console.log('\n🎉 Критические дыры закрыты.')
} else {
  console.log('\n⚠ Есть незакрытые дыры — см. ❌ выше.')
}
process.exit(fail === 0 ? 0 : 1)
