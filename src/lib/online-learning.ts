import type { LearningModel } from './learning'
import type { LearningStore } from './learning-store'
import type { PointSpacingModel } from './point-spacing'
import { isValidInteractionModel, isValidInteractionUpdatePayload } from './interaction-learning.ts'
import type { InteractionModel } from './interaction-learning.ts'

export interface OnlineLearningConfig { url: string; key: string; hubUrl?: string }

export const DEFAULT_HUB_API_URL = 'https://hcnl-admin-hub.vercel.app'

function parseSafeOrigin(raw: string, label: string): string {
  const parsed = new URL(raw)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
    throw new Error(`The ${label} must use HTTPS.`)
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
    throw new Error(`Invalid ${label}.`)
  }
  return parsed.origin
}

export function readOnlineLearningConfig(
  url: string | undefined,
  key: string | undefined,
  hubUrl?: string | undefined,
): OnlineLearningConfig | null {
  const cleanUrl = url?.trim() ?? ''
  const cleanKey = key?.trim() ?? ''
  const cleanHub = hubUrl?.trim().replace(/\/+$/, '') ?? ''

  if (!cleanUrl && !cleanKey) return null
  if (!cleanUrl || !cleanKey) throw new Error('Both the Supabase URL and publishable key are required.')
  if (!cleanKey.startsWith('sb_publishable_') && !cleanKey.startsWith('eyJ')) {
    throw new Error('Use a Supabase publishable key, not a secret or legacy key.')
  }
  const origin = parseSafeOrigin(cleanUrl, 'Supabase URL')
  if (cleanHub) {
    const hubOrigin = parseSafeOrigin(cleanHub, 'Hub API URL')
    return { url: origin, key: cleanKey, hubUrl: hubOrigin }
  }
  return { url: origin, key: cleanKey }
}

function resolveRpcEndpoint(config: OnlineLearningConfig, name: string): { endpoint: string; headers: Record<string, string> } {
  if (config.hubUrl) {
    return {
      endpoint: `${config.hubUrl}/api/apps-storage/plot-digitizer/learning/${name}`,
      headers: { 'Content-Type': 'application/json' },
    }
  }
  return {
    endpoint: `${config.url}/rest/v1/rpc/${name}`,
    headers: { apikey: config.key, 'Content-Type': 'application/json' },
  }
}

function validModel(value: unknown): value is LearningModel {
  if (!value || typeof value !== 'object') return false
  const model = value as Partial<LearningModel>
  return model.version === 1 && Array.isArray(model.weights) && model.weights.length === 9
    && model.weights.every((weight) => Number.isFinite(weight) && Math.abs(weight) <= 16)
    && Number.isInteger(model.samples) && (model.samples ?? -1) >= 0
}

export async function callLearningRpc(config: OnlineLearningConfig, name: string, args: object): Promise<LearningModel> {
  const { endpoint, headers } = resolveRpcEndpoint(config, name)
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) throw new Error(`Supabase learning request failed (HTTP ${response.status}).${name === 'plotline_submit_curve_comparison' && response.status === 404 ? ' Apply supabase/curve-comparisons.sql in the Supabase SQL editor.' : ''}`)
  const model: unknown = await response.json()
  if (!validModel(model)) throw new Error('Supabase returned an invalid learning model.')
  return model
}

function validPointSpacingModel(value: unknown): value is PointSpacingModel {
  if (!value || typeof value !== 'object') return false
  const model = value as Partial<PointSpacingModel>
  return model.version === 1 && Number.isInteger(model.samples) && (model.samples ?? -1) >= 0
    && Number.isFinite(model.factor) && (model.factor ?? 0) >= 1 && (model.factor ?? 2) <= 1.2
}

export async function callPointSpacingRpc(config: OnlineLearningConfig, name: string, args: object): Promise<PointSpacingModel> {
  const { endpoint, headers } = resolveRpcEndpoint(config, name)
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) throw new Error(`Supabase point-spacing request failed (HTTP ${response.status}).${response.status === 404 ? ' Apply supabase/point-spacing-learning.sql in the Supabase SQL editor.' : ''}`)
  const model: unknown = await response.json()
  if (!validPointSpacingModel(model)) throw new Error('Supabase returned an invalid point-spacing model.')
  return model
}

export async function callInteractionRpc(config: OnlineLearningConfig, name: string, args: object): Promise<InteractionModel> {
  const { endpoint, headers } = resolveRpcEndpoint(config, name)
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) throw new Error(`Supabase interaction-learning request failed (HTTP ${response.status}).${response.status === 404 ? ' Apply supabase/interaction-learning.sql in the Supabase SQL editor.' : ''}`)
  const model: unknown = await response.json()
  if (!isValidInteractionModel(model)) throw new Error('Supabase returned an invalid interaction learning model.')
  return model
}

export async function syncOnlineLearning(store: LearningStore, config: OnlineLearningConfig): Promise<{ model: LearningModel; pointSpacingModel: PointSpacingModel; interactionModel: InteractionModel; pending: number }> {
  const pending = await store.pendingSamples()
  let model: LearningModel | null = null
  let pointSpacingModel: PointSpacingModel | null = null
  let interactionModel: InteractionModel | null = null
  for (const sample of pending) {
    if (!sample.updateId) throw new Error('Invalid queued learning update.')
    if (sample.target && sample.target !== config.url) throw new Error('A queued update belongs to a different Supabase project.')
    if (sample.interactionUpdate !== undefined) {
      if (!isValidInteractionUpdatePayload(sample.interactionUpdate)) throw new Error('Invalid queued interaction learning update.')
      interactionModel = await callInteractionRpc(config, 'plotline_submit_interaction_update', { p_id: sample.updateId, p_update: sample.interactionUpdate })
      await store.acknowledgeInteraction(sample.id, interactionModel)
    } else if (sample.spacingTarget !== undefined) {
      if (!Number.isFinite(sample.spacingTarget) || sample.spacingTarget < 1.05 || sample.spacingTarget > 1.2) throw new Error('Invalid queued point-spacing update.')
      pointSpacingModel = await callPointSpacingRpc(config, 'plotline_submit_point_spacing_update', { p_id: sample.updateId, p_target: sample.spacingTarget })
      await store.acknowledgePointSpacing(sample.id, pointSpacingModel)
    } else {
      if (sample.delta.length !== 9 || !sample.delta.every((n) => Number.isFinite(n) && Math.abs(n) <= 0.5)) throw new Error('Invalid queued learning update.')
      model = sample.comparison
        ? await callLearningRpc(config, 'plotline_submit_curve_comparison', { p_id: sample.updateId, p_delta: sample.delta, p_comparison: sample.comparison })
        : await callLearningRpc(config, 'plotline_submit_learning_update', { p_id: sample.updateId, p_delta: sample.delta })
      await store.acknowledge(sample.id, model)
    }
  }
  if (!model) {
    model = await callLearningRpc(config, 'plotline_get_learning_model', {})
    await store.cacheModel(model)
  }
  if (!pointSpacingModel) {
    pointSpacingModel = await callPointSpacingRpc(config, 'plotline_get_point_spacing_model', {})
    await store.savePointSpacingModel(pointSpacingModel)
  }
  if (!interactionModel) {
    interactionModel = await callInteractionRpc(config, 'plotline_get_interaction_model', {})
    await store.saveInteractionModel(interactionModel)
  }
  return { model, pointSpacingModel, interactionModel, pending: (await store.pendingSamples()).length }
}
