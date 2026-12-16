import { invoke } from '../bridge'

export type Account = { id: string; name: string }

let restoring: Promise<Account | null> | undefined

// React may restart the mount effect. Share only the in-flight lookup, never cache an identity.
export function currentAccount() {
  return (restoring ??= invoke<Account | null>('account.current').finally(() => {
    restoring = undefined
  }))
}

export async function login(input: string) {
  const name = input.normalize('NFKC').trim()
  if (!/[^\s\p{Cf}]/u.test(name)) throw Error('请输入昵称。')
  if (/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(name)) throw Error('昵称中不能包含换行或控制字符。')
  if ([...name].length > 32) throw Error('昵称最多可以输入 32 个字符。')
  // The server owns case-insensitive uniqueness and the original display spelling.
  return invoke<Account>('account.login', { name })
}
