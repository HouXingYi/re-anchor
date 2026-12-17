/**
 * 本文件职责：处理工作台账号恢复查询、昵称规范化校验与登录请求。
 * 在界面/业务链路中的位置：位于 src/features/studio/services/，由 AccountGate 登录门禁组件调用。
 */

import { invoke } from '../../../lib/bridge'

/** 已登录的工作台账号实体。 */
export type Account = { id: string; name: string }

/** 记录正在进行中的账号恢复请求，避免并发重复调用桌面端。 */
let restoring: Promise<Account | null> | undefined

/**
 * 查询桌面宿主中当前已登录的账号。
 * React 严格模式下挂载 effect 可能连续执行两次，因此仅复用在途 Promise，不缓存最终身份结果，
 * 以确保退出登录或会话失效后能重新读取最新状态。
 */
export function currentAccount() {
  return (restoring ??= invoke<Account | null>('account.current').finally(() => {
    restoring = undefined
  }))
}

/**
 * 校验昵称并向桌面端发起登录或自动注册请求。
 * 先做 NFKC 兼容归一化，再拒绝纯空白/格式控制字符、换行/控制/代理字符以及超过 32 个 Unicode 码点的输入。
 *
 * @param input 用户输入的原始昵称
 * @returns 服务端返回的标准账号对象（保留服务端原始大小写拼写）
 */
export async function login(input: string) {
  const name = input.normalize('NFKC').trim()
  if (!/[^\s\p{Cf}]/u.test(name)) throw Error('请输入昵称。')
  if (/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(name)) throw Error('昵称中不能包含换行或控制字符。')
  if ([...name].length > 32) throw Error('昵称最多可以输入 32 个字符。')
  // 大小写不敏感的唯一性约束与原始展示名称均由服务端负责维护
  return invoke<Account>('account.login', { name })
}
