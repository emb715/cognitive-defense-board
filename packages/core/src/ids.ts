import { randomBytes } from 'node:crypto'

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'

/** A short random id with a readable prefix: `b_` board, `i_` item, `p_` proposal, `pi_` proposal item. */
export function uid(prefix: string, length = 10): string {
  const bytes = randomBytes(length)
  let out = ''
  for (const byte of bytes) out += ALPHABET[byte % ALPHABET.length]
  return `${prefix}_${out}`
}

export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
