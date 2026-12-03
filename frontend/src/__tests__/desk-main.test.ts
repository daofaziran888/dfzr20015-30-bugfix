/**
 * 手机现场观察主流程（main.js）在模拟浏览器中的回归测试。
 *
 * 用 fake-indexeddb + 可控的 geolocation 回放真实操作顺序：
 * 东垄记录位置后立刻改成西垄 → 东垄回执迟到 → 保存西垄 → 回到东垄续办。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'

const EAST = '东垄'
const WEST = '西垄'
const east = { latitude: 30.1001, longitude: 120.2001, accuracy: 9 }
const eastFine = { latitude: 30.1003, longitude: 120.2003, accuracy: 3 }
const west = { latitude: 30.2002, longitude: 120.3002, accuracy: 5 }

/** 手动驱动的 geolocation：每次记录一个待完成回调 */
const pending: Array<{ ok: (pos: any) => void; fail: (err: any) => void }> = []
const geolocation = {
  getCurrentPosition(ok: (pos: any) => void, fail: (err: any) => void) {
    pending.push({ ok, fail })
  },
  watchPosition() {
    return 1
  },
  clearWatch() {},
}

function respond(coords: any) {
  const next = pending.shift()
  if (!next) throw new Error('没有待完成的定位请求')
  next.ok({ coords, timestamp: Date.now() })
}

function fail(code: number) {
  const next = pending.shift()
  if (!next) throw new Error('没有待完成的定位请求')
  next.fail({ code, message: '定位失败' })
}

const flush = async () => {
  // fake-indexeddb 的事务在宏任务里完成，多等几轮定时器
  for (let round = 0; round < 6; round += 1) {
    for (let i = 0; i < 8; i += 1) await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

const ids = (id: string) => document.getElementById(id) as any

function setSite(value: string) {
  const input = ids('site')
  input.value = value
  input.dispatchEvent(new Event('input'))
  input.dispatchEvent(new Event('change'))
}

function setNote(value: string) {
  const note = ids('note')
  note.value = value
  note.dispatchEvent(new Event('input'))
}

async function click(id: string) {
  ids(id).dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
}

async function submit() {
  ids('form').dispatchEvent(new Event('submit', { cancelable: true }))
  await flush()
}

function articles(): HTMLElement[] {
  return Array.from(ids('items').querySelectorAll('article')) as HTMLElement[]
}

function entryText(site: string): string {
  return articles()
    .filter((el) => el.querySelector('strong')?.textContent === site)
    .map((el) => el.textContent || '')
    .join(' | ')
}

function articleWith(text: string): any {
  return articles().find((el) => el.textContent?.includes(text))
}

function clearDatabase() {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('field-notebook-v1', 1)
    request.onupgradeneeded = () =>
      request.result.createObjectStore('observations', { keyPath: 'id' })
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('observations', 'readwrite')
      tx.objectStore('observations').clear()
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onabort = () => reject(tx.error)
    }
    request.onerror = () => reject(request.error)
  })
}

/** 每个用例重新建 DOM 并重新加载入口，避免监听器与模块状态串场 */
async function boot() {
  pending.length = 0
  vi.resetModules()
  localStorage.clear()
  await clearDatabase()
  document.body.innerHTML = `
    <output id="status"></output>
    <form id="form">
      <input id="site" />
      <textarea id="note"></textarea>
      <button id="locate" type="button"></button>
      <p id="location"></p>
    </form>
    <button id="export" type="button"></button>
    <div id="items"></div>`
  Object.defineProperty(navigator, 'geolocation', {
    value: geolocation,
    configurable: true,
  })
  await import('../../public/desk/main.js')
  await flush()
  setSite(EAST)
  setNote('田间观察')
  await flush()
}

beforeEach(boot)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('东垄→西垄→东垄 现场流程', () => {
  it('定位后立刻改名，迟到回执不会写成西垄坐标；两份日志归属正确且可续办', async () => {
    // 1. 东垄记录当前位置，请求挂起
    await click('locate')
    expect(pending).toHaveLength(1)

    // 2. 马上把点位改成西垄、保存
    setSite(WEST)
    setNote('西垄观察')
    await submit()
    expect(entryText(WEST)).toContain('尚未定位')
    expect(entryText(WEST)).not.toContain('30.1001')

    // 3. 东垄的迟到回执到达
    respond(east)
    await flush()
    expect(ids('location').textContent).toContain('尚未定位')

    // 4. 回到东垄：本机日志能看到待续办采样，归属东垄
    setSite(EAST)
    await flush()
    const pendingText = entryText(`待续办 · ${EAST}`)
    expect(pendingText).toContain('±9 米')
    expect(pendingText).toContain('尚未进入观察')

    // 5. 办理东垄的第一次定位
    const resume = articleWith(`待续办 · ${EAST}`)?.querySelector('button')
    expect(resume).toBeTruthy()
    resume.click()
    await flush()
    expect(ids('location').textContent).toContain('±9 米')

    // 6. 再补采一次精度 3 米的读数
    await click('locate')
    respond(eastFine)
    await flush()
    expect(ids('location').textContent).toContain('±3 米')
    expect(ids('location').textContent).toContain('归属「东垄」')

    // 7. 保存东垄观察：归属确认与两份读数都在日志
    setNote('东垄复测')
    await flush()
    await submit()
    await flush()
    const eastText = entryText(EAST)
    expect(eastText).toContain('归属确认：实际绑定「东垄」')
    expect(eastText).toContain('±3 米')
    expect(eastText).toContain('±9 米')
    expect(eastText).toContain('未采用')

    // 两份日志各自归属正确，坐标不串门
    expect(entryText(WEST)).not.toContain('30.100')
    expect(entryText(EAST)).not.toContain('30.2002')
  })

  it('定位失败后仍可保存无定位观察，并可继续补定位', async () => {
    setSite(WEST)
    setNote('西垄观察')
    await click('locate')
    fail(3)
    await flush()
    expect(ids('status').textContent).toContain('仍可保存无定位的观察')

    await submit()
    expect(entryText(WEST)).toContain('尚未定位')

    // 打开日志里的“继续为这条观察补定位”
    const reopen = articles()
      .map((el) => el.querySelector('button'))
      .find((b: any) => b?.textContent === '继续为这条观察补定位') as any
    expect(reopen).toBeTruthy()
    reopen.click()
    await flush()
    setNote('西垄补定位')

    await click('locate')
    respond(west)
    await flush()
    await submit()
    expect(entryText(WEST)).toContain('归属确认：实际绑定「西垄」')
    expect(entryText(WEST)).toContain('±5 米')
  })

  it('已保存观察被载入后改名，不会把旧记录改姓', async () => {
    setSite(WEST)
    setNote('西垄观察')
    await click('locate')
    fail(3)
    await flush()
    await submit()
    expect(entryText(WEST)).toContain('尚未定位')

    const reopen = articles()
      .map((el) => el.querySelector('button'))
      .find((b: any) => b?.textContent === '继续为这条观察补定位') as any
    reopen.click()
    await flush()

    // 载入后再改名并保存：应另起一条观察，旧记录仍是西垄
    setSite(EAST)
    setNote('东垄观察')
    await submit()
    expect(entryText(WEST)).toContain('尚未定位')
    expect(entryText(EAST)).toContain('尚未定位')
    expect(entryText(WEST)).not.toContain('东垄')
  })
})
