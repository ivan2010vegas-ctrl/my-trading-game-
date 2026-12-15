// Проверка подключения к Supabase и наличия всех таблиц.
// Запуск:  node scripts/check-db.mjs
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()

const url = get('NEXT_PUBLIC_SUPABASE_URL')
const key = get('NEXT_PUBLIC_SUPABASE_ANON_KEY')

console.log('Адрес проекта :', url)
console.log('Ключ          :', key ? key.slice(0, 20) + '...' : '(не найден)')
console.log('')

const TABLES = [
  'game_sessions','players','territories','buildings','hex_resources',
  'map_terrain','map_tanks','diplomacy','event_log','notifications',
  'chat_messages','profiles','stocks','stock_price_history','user_stocks',
  'stock_transactions','dividend_rounds','dividend_payouts',
  'custom_currencies','currency_holdings','currency_transactions',
  'commodity_holdings','commodity_prices','commodity_current_prices',
  'commodity_transactions',
]

if (!url || !key) {
  console.log('❌ В .env.local нет NEXT_PUBLIC_SUPABASE_URL или NEXT_PUBLIC_SUPABASE_ANON_KEY')
  process.exit(1)
}

// 1. Доступен ли сам проект (DNS + HTTP)
try {
  const res = await fetch(url + '/rest/v1/', { headers: { apikey: key } })
  console.log('Связь с проектом: ✅ OK (HTTP ' + res.status + ')')
} catch (e) {
  console.log('❌ НЕТ СВЯЗИ С ПРОЕКТОМ: ' + e.message)
  console.log('')
  console.log('   Адрес "' + url + '" не отвечает.')
  console.log('   Скорее всего проект удалён или адрес указан неверно.')
  console.log('   Создайте новый проект на https://supabase.com и впишите его адрес')
  console.log('   и ключ (anon / publishable) в файл .env.local')
  process.exit(1)
}

// 2. Есть ли таблицы
const sb = createClient(url, key)
console.log('')
console.log('=== ТАБЛИЦЫ ===')

let ok = 0, bad = 0, noRows = []
for (const t of TABLES) {
  const { error, count } = await sb.from(t).select('*', { count: 'exact', head: true })
  if (error) {
    bad++
    let why = error.message
    if (error.code === '42P01') why = 'таблицы нет — выполните supabase-schema.sql'
    else if (error.code === '42501') why = 'запрещено политикой RLS'
    console.log(`❌ ${t.padEnd(26)} ${why}`)
  } else {
    ok++
    if (count === 0) noRows.push(t)
    console.log(`✅ ${t.padEnd(26)} строк: ${count}`)
  }
}

console.log('')
console.log(`Итого: ${ok} таблиц работает, ${bad} с проблемами`)

if (noRows.includes('commodity_current_prices')) {
  console.log('⚠ commodity_current_prices пуста — цены сырья не загружены (см. конец supabase-schema.sql)')
}
if (noRows.includes('profiles')) {
  console.log('⚠ profiles пуста — на бирже не будет игрока для торговли')
}
if (bad === 0) console.log('🎉 Всё готово, игра должна работать!')
