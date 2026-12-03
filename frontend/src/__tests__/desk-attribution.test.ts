/**
 * 手机现场观察 · 定位归属单元测试
 *
 * 覆盖：换点后迟到回执的归属、同点位不同时间采样的取舍、换点清空旧坐标、
 * 定位失败仍可保存、同观察较新定位不被旧回调覆盖、本机日志待办续办。
 */
// @ts-nocheck -- 手机端脚本为纯 JS，测试内按动态形状断言
import { describe, it, expect } from 'vitest'
import {
  beginRequest,
  changeSite,
  claimPending,
  describeLocality,
  describeSample,
  emptyObservation,
  pendingSamples,
  receiveFailure,
  receiveReading,
  restoreDraft,
  samplesOf,
  saveSnapshot,
  siteOf,
} from '../../public/desk/attribution.js'

const EAST = '东垄'
const WEST = '西垄'
const eastCoords = { latitude: 30.1001, longitude: 120.2001, accuracy: 9 }
const westCoords = { latitude: 30.2002, longitude: 120.3002, accuracy: 5 }
const eastBetter = { latitude: 30.1003, longitude: 120.2003, accuracy: 3 }

function draftAt(site: string, id = 'obs-1') {
  return { ...emptyObservation(id), site }
}

function at(time: number) {
  return new Date(Date.UTC(2026, 11, 3, 8, 0, time))
}

describe('换点位后迟到的定位回执', () => {
  it('从东垄发起、改成西垄后，东垄回执不会写成西垄的坐标', () => {
    let draft = draftAt(EAST)
    const request = beginRequest(draft, at(0))
    draft.site = WEST
    const result = receiveReading(draft, request, eastCoords, at(10))

    expect(result.outcome.accepted).toBe(false)
    expect(result.outcome.reason).toBe('changed-site')
    expect(draft.point).toBeNull()
    expect(result.release.site).toBe(EAST)
    expect(result.release.status).toContain('尚未进入观察')
    expect(result.release).not.toHaveProperty('observationId', draft.id)
  })

  it('迟到回执的读数归属仍记在发起请求时的东垄', () => {
    let draft = draftAt(EAST)
    const request = beginRequest(draft, at(0))
    draft.site = WEST
    receiveReading(draft, request, eastCoords, at(10))
    expect(describeSample({
      ...request,
      lat: 30.1001, lon: 120.2001, accuracy: 9, site: EAST, status: '尚未进入观察',
      sampledAt: at(0).toISOString(),
    })).toContain(EAST)
  })

  it('回执到达前刚把输入框改成西垄，也按令牌里的东垄归属', () => {
    let draft = draftAt(EAST)
    const request = beginRequest(draft, at(0))
    draft.site = WEST // 输入框已改，尚未触发换点处理
    const result = receiveReading(draft, request, eastCoords, at(10))
    expect(result.outcome.reason).toBe('changed-site')
    expect(draft.point).toBeNull()
  })
})

describe('返回东垄后的两份采样', () => {
  it('精度 9 米与 3 米采样时间不同、都未确认时，只采用较新一份', () => {
    let draft = draftAt(EAST)
    const first = beginRequest(draft, at(0))
    let result = receiveReading(draft, first, eastCoords, at(1))
    expect(result.outcome.accepted).toBe(true)
    draft = result.record
    expect(draft.point?.accuracy).toBe(9)

    const second = beginRequest(draft, at(5))
    result = receiveReading(draft, second, eastBetter, at(6))
    expect(result.outcome.reason).toBe('newer')
    draft = result.record
    expect(draft.point?.accuracy).toBe(3)
    expect(draft.attribution?.accuracy).toBe(3)
    // 旧读数保留在日志里，标出未采用原因
    const older = draft.samples.find((s: any) => s.accuracy === 9)
    expect(older.status).toContain('未采用')
    expect(older.adopted).toBe(false)
  })

  it('较新的有效定位不会被旧请求的回调盖掉', () => {
    let draft = draftAt(EAST)
    const stale = beginRequest(draft, at(0))
    const fresh = beginRequest(draft, at(5))
    draft = receiveReading(draft, fresh, eastBetter, at(6)).record
    const late = receiveReading(draft, stale, eastCoords, at(7))
    expect(late.outcome.reason).toBe('older')
    expect(late.record.point.accuracy).toBe(3)
    expect(late.record.attribution.accuracy).toBe(3)
    expect(late.record.samples.find((s: any) => s.accuracy === 9).adopted).toBe(false)
  })

  it('同一定位重复回调按令牌幂等，不重复记采样', () => {
    let draft = draftAt(EAST)
    const request = beginRequest(draft, at(0))
    draft = receiveReading(draft, request, eastCoords, at(1)).record
    const again = receiveReading(draft, request, eastCoords, at(2))
    expect(again.outcome.reason).toBe('duplicate')
    expect(again.record.samples).toHaveLength(1)
    expect(again.record.point.accuracy).toBe(9)
  })
})

describe('换实际点位与保存', () => {
  it('东垄已有坐标时改成西垄，前一个点位坐标不能写进新观察', () => {
    let draft = draftAt(EAST)
    draft = receiveReading(draft, beginRequest(draft, at(0)), eastCoords, at(1)).record
    expect(draft.point.lat).toBe(30.1001)
    draft.site = WEST
    const changed = changeSite(draft, EAST)
    expect(changed.record.point).toBeNull()
    expect(changed.record.attribution).toBeNull()
    expect(changed.release).toHaveLength(1)
    expect(changed.release[0].site).toBe(EAST)
    // 保存西垄时归属确认里不能出现东垄坐标
    const row = saveSnapshot(changed.record, at(2))
    expect(row.point).toBeNull()
    expect(row.attribution.observed).toBe(false)
    expect(row.attribution.note).toContain('尚未定位')
    expect(row.samples.every((s: any) => s.site === WEST)).toBe(true)
  })

  it('保存时归属确认只收下当前点位的采样', () => {
    let draft = draftAt(EAST)
    draft = receiveReading(draft, beginRequest(draft, at(0)), eastCoords, at(1)).record
    const row = saveSnapshot(draft, at(2))
    expect(row.point.lat).toBeCloseTo(30.1001, 4)
    expect(row.attribution).toMatchObject({ observed: true, boundSite: EAST })
    expect(row.binding.site).toBe(EAST)
    expect(describeLocality(row)).toContain(EAST)
    expect(describeLocality(row)).toContain('9')
  })
})

describe('定位失败', () => {
  it('失败后仍可保存无定位的观察', () => {
    let draft = draftAt(EAST)
    const request = beginRequest(draft, at(0))
    draft = receiveFailure(draft, request, new Error('GPS定位超时'), at(1)).record
    const row = saveSnapshot(draft, at(2))
    expect(row.point).toBeNull()
    expect(row.attribution.observed).toBe(false)
    expect(row.attribution.note).toContain('尚未定位')
    expect(row.samples.some((s: any) => s.source === 'failed')).toBe(true)
  })

  it('失败记录不会成为可采用的坐标', () => {
    let draft = draftAt(EAST)
    draft = receiveFailure(draft, beginRequest(draft, at(0)), new Error('拒绝'), at(1)).record
    expect(draft.point).toBeNull()
    const ready = pendingSamples(draft.samples, EAST)
    expect(ready).toHaveLength(0)
  })

  it('失败后仍可为原观察补定位', () => {
    let draft = draftAt(EAST)
    draft = receiveFailure(draft, beginRequest(draft, at(0)), new Error('超时'), at(1)).record
    const retry = beginRequest(draft, at(5))
    const result = receiveReading(draft, retry, eastCoords, at(6))
    expect(result.outcome.accepted).toBe(true)
    expect(result.record.point.accuracy).toBe(9)
    expect(result.record.attribution.observed).toBe(true)
  })
})

describe('本机日志续办', () => {
  it('本机日志能找到同点位尚未进入观察的采样', () => {
    const pool = [
      { readingId: 'r1', site: EAST, observationId: '', adopted: false, lat: 30.1, lon: 120.2, accuracy: 9, status: '尚未进入观察' },
      { readingId: 'r2', site: WEST, observationId: '', adopted: false, lat: 30.2, lon: 120.3, accuracy: 5, status: '尚未进入观察' },
      { readingId: 'r3', site: EAST, observationId: 'saved', adopted: true, lat: 30.1, lon: 120.2, accuracy: 3, status: '已采用' },
    ]
    expect(pendingSamples(pool, EAST).map((s: any) => s.readingId)).toEqual(['r1'])
    expect(pendingSamples(pool, null)).toHaveLength(2)
  })

  it('办理补定位能核对并采用哪个读数', () => {
    let draft = draftAt(EAST)
    const sample = { readingId: 'late-east', site: EAST, observationId: '', adopted: false, lat: 30.1003, lon: 120.2003, accuracy: 3, sampledAt: at(0).toISOString(), status: '尚未进入观察' }
    draft.samples.push(sample)
    const result = claimPending(draft, sample, at(5))
    expect(result.outcome.accepted).toBe(true)
    expect(result.record.point.accuracy).toBe(3)
    expect(result.record.attribution.boundSite).toBe(EAST)
    expect(describeSample(draft.samples[0])).toContain('±3 米')
    expect(describeSample(draft.samples[0])).toContain('尚未进入观察')
  })

  it('办理补定位时旧读数不会盖掉较新的有效定位', () => {
    let draft = draftAt(EAST)
    draft = receiveReading(draft, beginRequest(draft, at(10)), eastBetter, at(11)).record
    const old = { readingId: 'old-east', site: EAST, observationId: '', adopted: false, lat: 30.1001, lon: 120.2001, accuracy: 9, sampledAt: at(0).toISOString(), status: '尚未进入观察' }
    draft.samples.push(old)
    const result = claimPending(draft, old, at(12))
    expect(result.outcome.accepted).toBe(false)
    expect(draft.point.accuracy).toBe(3)
  })

  it('保存后的观察只显示自己的采样，换点退回的不再跟着走', () => {
    let draft = draftAt(EAST)
    draft = receiveReading(draft, beginRequest(draft, at(0)), eastCoords, at(1)).record
    draft.site = WEST
    const changed = changeSite(draft, EAST)
    const row = saveSnapshot(changed.record, at(2))
    expect(samplesOf(row)).toHaveLength(0)
    expect(pendingSamples(changed.release, EAST)).toHaveLength(1)
  })
})

describe('完整现场过程', () => {
  it('东垄发起→保存西垄→返回东垄：两份日志各自归属正确，续办能找到来源', () => {
    let current = draftAt(EAST)
    const eastRequest = beginRequest(current, at(0))
    current.site = WEST
    const westChanged = changeSite(current, EAST)
    current = westChanged.record
    const eastLate = receiveReading(current, eastRequest, eastCoords, at(10))
    // 西垄的观察保存，不带东垄坐标
    current.site = WEST
    const westRow = saveSnapshot(current, at(11))
    expect(westRow.point).toBeNull()
    expect(westRow.attribution.observed).toBe(false)

    // 回到东垄，继续同一观察，收到补采
    current = { ...emptyObservation('obs-east'), site: EAST }
    current.samples.push(eastLate.release)
    const better = receiveReading(current, beginRequest(current, at(20)), eastBetter, at(21))
    current = better.record
    expect(current.point.accuracy).toBe(3)
    expect(current.attribution.boundSite).toBe(EAST)
    const eastRow = saveSnapshot(current, at(22))

    // 两份日志各自归属正确
    expect(describeLocality(westRow)).toContain('尚未定位')
    expect(eastRow.point.accuracy).toBe(3)
    expect(describeLocality(eastRow)).toContain(EAST)
    expect(samplesOf(eastRow).every((s: any) => s.site === EAST)).toBe(true)
    expect(westRow.samples.every((s: any) => s.site === WEST)).toBe(true)

    // 东垄日志：本观察采用 3 米读数，实际绑定东垄
    const eastSamples = eastRow.samples.map((s: any) => describeSample(s))
    expect(eastSamples.some((line: string) => line.includes('±3 米'))).toBe(true)
    expect(eastSamples.some((line: string) => line.includes('±9 米'))).toBe(false)
    expect(describeSample(current.samples.find((s: any) => s.accuracy === 9))).toContain('±9 米')
    expect(describeSample(current.samples.find((s: any) => s.accuracy === 9))).toContain('尚未进入观察')

    // 仍可办理的来源：迟到的东垄采样留在待办池里，归属为东垄
    const pendingEast = pendingSamples([eastLate.release], EAST)
    expect(pendingEast).toHaveLength(1)
    expect(pendingEast[0]).toMatchObject({ site: EAST })
  })

  it('恢复草稿会按当时点位补归属确认，旧格式不丢坐标', () => {
    const legacy = { id: 'old', site: EAST, note: '补', point: { lat: 30.1, lon: 120.2, accuracy: 9 } }
    const restored = restoreDraft(legacy)
    const row = saveSnapshot(restored, at(1))
    expect(row.point).not.toBeNull()
    expect(row.attribution.observed).toBe(true)
    expect(row.attribution.boundSite).toBe(EAST)
  })

  it('点位名首尾空白不当作两个点', () => {
    let draft = draftAt(EAST)
    draft = receiveReading(draft, beginRequest(draft, at(0)), eastCoords, at(1)).record
    draft.site = `${EAST} `
    const changed = changeSite(draft, EAST)
    expect(changed.record.point).not.toBeNull()
    expect(siteOf(draft)).toBe(EAST)
  })
})

describe('reopenObservation', () => {
  it('已保存的无定位观察可以重新载入同一条记录补定位', async () => {
    const { reopenObservation } = await import('../../public/desk/attribution.js')
    const saved = {
      id: 'obs-saved',
      site: EAST,
      note: '补定位',
      point: null,
      attribution: { observed: false, note: '尚未定位' },
      binding: null,
      samples: [{ readingId: 'f1', observationId: 'obs-saved', site: EAST, source: 'failed', status: '定位失败' }],
      created: at(0).toISOString(),
    }
    let draft = reopenObservation(saved)
    expect(draft.id).toBe('obs-saved')
    expect(draft.site).toBe(EAST)
    const result = receiveReading(draft, beginRequest(draft, at(5)), eastCoords, at(6))
    draft = result.record
    expect(result.outcome.accepted).toBe(true)
    const row = saveSnapshot(draft, at(7))
    expect(row.id).toBe('obs-saved')
    expect(row.created).toBe(at(0).toISOString())
    expect(row.point.accuracy).toBe(9)
    expect(row.attribution.observed).toBe(true)
  })
})
