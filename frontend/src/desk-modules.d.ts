/**
 * 手机端原生脚本（public/desk/*.js）没有类型声明文件；
 * 这里给出测试用到的导出形状，避免 `noImplicitAny` 报错。
 */

declare module '*/attribution.js' {
  export interface Reading {
    lat: number
    lon: number
    accuracy: number
    sampledAt: string
    requestedAt: string
    receivedAt: string
    readingId: string
    site: string
    source: string
  }

  export interface Sample extends Reading {
    observationId: string
    adopted: boolean
    status: string
    note: string
  }

  export interface Request {
    token: string
    observationId: string
    bindingSite: string
    requestedAt: string
  }

  export interface Observation {
    id: string
    site: string
    note: string
    point: Reading | null
    reading: Sample | null
    attribution: Record<string, unknown> | null
    binding: { site: string; observed: boolean; note: string } | null
    samples: Sample[]
  }

  export interface Outcome {
    accepted: boolean
    reason: string
    site?: string
    sample?: Sample
    note?: string
  }

  export const READINGS: Record<string, string>
  export function siteOf(record: unknown): string
  export function hasCoords(sample: unknown): boolean
  export function emptyObservation(id?: string): Observation
  export function restoreDraft(raw: unknown): Observation
  export function beginRequest(record: unknown, now?: Date): Request
  export function receiveReading(
    record: Observation,
    request: Request,
    coords: { latitude: number; longitude: number; accuracy: number; timestamp?: number },
    now?: Date,
  ): { record: Observation; release: Sample | null; outcome: Outcome }
  export function receiveFailure(
    record: Observation,
    request: Request,
    error: Error,
    now?: Date,
  ): { record: Observation; outcome: Outcome }
  export function changeSite(
    record: Observation,
    previousSite: string,
  ): { record: Observation; release: Sample[] }
  export function claimPending(
    record: Observation,
    sample: Sample,
    now?: Date,
  ): { record: Observation; outcome: Outcome }
  export function pendingSamples(samples: Sample[], site?: string | null): Sample[]
  export function samplesOf(record: unknown): Sample[]
  export function boundSite(record: unknown): string
  export function saveSnapshot(record: Observation, now?: Date): Record<string, unknown>
  export function reopenObservation(row: Record<string, unknown>): Observation
  export function describeLocality(record: unknown): string
  export function describeSample(sample: unknown): string
}

declare module '*/main.js' {}
