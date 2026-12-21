// ОБЩИЙ ХЕЛПЕР ДЛЯ АУДИТ-СКРИПТОВ
//
// Supabase ограничивает анонимные входы (≈30/час на IP, в реальности —
// 1-2 подряд, потом 429). Раньше скрипты падали на этом, и проверка
// обрывалась на первом же шаге. Теперь вход ждёт и повторяет.
//
// Использование:
//   import { mk, signIn } from './lib/supa.mjs'
//   const A = await signIn('A')   // уже вошедший клиент
//   const raw = mk()              // клиент без входа

import { createClient } from '@supabase/supabase-js'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const envPath = path.join(here, '..', '..', '.env.local')
const env = fs.readFileSync(envPath, 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()

export const SUPA_URL = get('NEXT_PUBLIC_SUPABASE_URL')
export const SUPA_KEY = get('NEXT_PUBLIC_SUPABASE_ANON_KEY')
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '12345'

export const sleep = (ms) => new Promise(r => setTimeout(r, ms))

/** Клиент без активного входа */
export function mk() {
  return createClient(SUPA_URL, SUPA_KEY, { auth: { persistSession: false } })
}

/**
 * Анонимный вход с ожиданием лимита: 429 → ждём и пробуем снова.
 * Возвращает уже вошедший клиент (или бросает исключение).
 */
export async function signIn(label = 'игрок', { tries = 16, waitMs = 25000 } = {}) {
  for (let i = 1; i <= tries; i++) {
    const sb = mk()
    const r = await sb.auth.signInAnonymously()
    if (!r.error) return sb
    const status = r.error.status
    if (status !== 429 && !/rate limit/i.test(r.error.message || '')) {
      throw new Error(`${label}: вход не удался — ${r.error.message}`)
    }
    if (i === 1) console.log(`  ·  ${label}: достигнут лимит входов, ждём (это норма для Supabase)`)
    await sleep(waitMs)
  }
  throw new Error(`${label}: лимит анонимных входов не отпустил за ${Math.round(tries * waitMs / 1000)} с`)
}
