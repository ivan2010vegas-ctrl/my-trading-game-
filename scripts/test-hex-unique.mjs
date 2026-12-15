// Проверка защиты от гонки на одном гексе.
// Пытаемся дважды занять один и тот же гекс — второй раз должен упасть
// с кодом 23505 (нарушение уникальности), если SQL-миграция применена.
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const sb = createClient(get('NEXT_PUBLIC_SUPABASE_URL'), get('NEXT_PUBLIC_SUPABASE_ANON_KEY'))

// Свободный гекс (заведомо не занятый)
const X = 0, Y = 0
const { data: busy } = await sb.from('territories').select('id').eq('x', X).eq('y', Y)
if (busy?.length) { console.log(`гекс (${X},${Y}) занят, тест пропущен`); process.exit(0) }

console.log(`Пробуем дважды занять гекс (${X},${Y})...\n`)

const first = await sb.from('territories')
  .insert([{ x: X, y: Y, owner_id: null, base_income: 100, stability: 0, has_capital: false }])
  .select().single()

if (first.error) { console.log('первый insert не удался:', first.error.message); process.exit(1) }
console.log('  1-й insert: ✅ успешно')

const second = await sb.from('territories')
  .insert([{ x: X, y: Y, owner_id: null, base_income: 100, stability: 0, has_capital: false }])
  .select().single()

if (second.error) {
  console.log(`  2-й insert: заблокирован, код ${second.error.code}`)
  if (second.error.code === '23505') {
    console.log('  ✅ ЗАЩИТА РАБОТАЕТ — гонка на гексе невозможна')
  } else {
    console.log('  ⚠ другая ошибка:', second.error.message)
  }
} else {
  console.log('  ❌ ВТОРОЙ INSERT ПРОШЁЛ — уникальность НЕ настроена!')
  console.log('     Нужно выполнить supabase-fix-buildings-hex.sql')
  await sb.from('territories').delete().eq('id', second.data.id)
}

// Уборка
await sb.from('territories').delete().eq('x', X).eq('y', Y)
console.log('\nтестовые данные удалены')
process.exit(0)
