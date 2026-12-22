import { describe, expect, it } from 'vitest'
import { pagePattern } from './pageCapture'

describe('整页采集', () => {
  const url = 'https://shop.test/item+(1)?id=3#price'
  it('仅当前网址保留参数和锚点，转义正则字符', () => {
    const match = new RegExp(pagePattern(url, 'exact'))
    expect(match.test(url)).toBe(true)
    expect(match.test(url + '2')).toBe(false)
    expect(match.test('https://shop.test/item+(1)')).toBe(false)
  })
  it('同路径忽略参数和锚点，不误拦相邻页面或其他站点', () => {
    const match = new RegExp(pagePattern(url, 'path'))
    for (const suffix of ['', '?id=5', '#a', '?x=1#more']) {
      expect(match.test('https://shop.test/item+(1)' + suffix)).toBe(true)
    }
    expect(match.test(url.replace('shop.', 'shopx'))).toBe(false)
    expect(match.test(url.replace('?', '/edit?'))).toBe(false)
  })
})
