import { Buffer } from "node:buffer"
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto"

const KEY_LENGTH = 32

/** 会话表: token -> userId */
const sessions = new Map<string, number>()

/** 生成密码哈希 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex")
  const hash = scryptSync(password, salt, KEY_LENGTH).toString("hex")
  return `${salt}:${hash}`
}

/** 校验密码 */
export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":")
  if (!salt || !hash)
    return false
  const expected = Buffer.from(hash, "hex")
  const actual = scryptSync(password, salt, KEY_LENGTH)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

/** 签发 token */
export function issueToken(userId: number): string {
  const token = randomBytes(24).toString("hex")
  sessions.set(token, userId)
  return token
}

/** 由 token 取用户 id */
export function resolveToken(token: string): number | undefined {
  return sessions.get(token)
}

/** 注销 token */
export function revokeToken(token: string): void {
  sessions.delete(token)
}
