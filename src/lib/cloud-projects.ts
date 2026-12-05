import type { SupabaseClient } from '@supabase/supabase-js'

export type CloudProjectRow = { id: string; name: string; updated_at: string }

export const DELETE_CODE_LENGTH = 6

export function generateDeleteConfirmationCode(
  getRandomValues?: (target: Uint32Array) => Uint32Array,
): string {
  const randomSource = getRandomValues
    ?? (typeof globalThis.crypto?.getRandomValues === 'function'
      ? (target: Uint32Array) => globalThis.crypto.getRandomValues(target)
      : null)
  if (randomSource) {
    const limit = 4_294_000_000
    const buffer = new Uint32Array(1)
    let value = limit
    while (value >= limit) {
      randomSource(buffer)
      value = buffer[0]
    }
    return String(value % 1_000_000).padStart(DELETE_CODE_LENGTH, '0')
  }
  return String(Math.floor(Math.random() * 1_000_000)).padStart(DELETE_CODE_LENGTH, '0')
}

export function isValidDeleteConfirmationCode(input: string, expected: string): boolean {
  return /^\d{6}$/.test(expected) && input.replace(/\s+/g, '') === expected
}

export async function writeCloudProject(
  client: SupabaseClient, ownerId: string, name: string, project: object, target?: CloudProjectRow,
): Promise<CloudProjectRow> {
  if (target) {
    const { data, error } = await client.from('plotline_projects')
      .update({ name, project }).eq('id', target.id).eq('updated_at', target.updated_at)
      .select('id,name,updated_at').maybeSingle()
    if (error) throw error
    if (!data) throw new Error('This project changed or was deleted elsewhere. Reopen it before overwriting.')
    return data
  }
  const { data, error } = await client.from('plotline_projects')
    .insert({ name, project, owner_id: ownerId }).select('id,name,updated_at').single()
  if (error) throw error
  return data
}

export async function deleteCloudProject(
  client: SupabaseClient, target: Pick<CloudProjectRow, 'id'>,
): Promise<CloudProjectRow> {
  const { data, error } = await client.from('plotline_projects')
    .delete().eq('id', target.id)
    .select('id,name,updated_at').maybeSingle()
  if (error) throw error
  if (!data) throw new Error('This project was already deleted or could not be found.')
  return data
}

// --- Core Hub OneDrive Storage Helpers (authenticated via Supabase JWT) ---

export type CloudProjectRecord = CloudProjectRow & { project: unknown }

async function parseHubResponse<T>(response: Response, fallbackError: string): Promise<T> {
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
        ? payload.error
        : `${fallbackError} (HTTP ${response.status})`
    throw new Error(message)
  }
  return payload as T
}

function hubHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  }
}

export async function listHubCloudProjects(
  hubUrl: string,
  accessToken: string,
): Promise<CloudProjectRow[]> {
  const base = hubUrl.replace(/\/+$/, '')
  const response = await fetch(`${base}/api/apps-storage/plot-digitizer/projects`, {
    method: 'GET',
    headers: hubHeaders(accessToken),
  })
  const data = await parseHubResponse<{ projects?: CloudProjectRow[] }>(response, 'Could not load cloud projects')
  return Array.isArray(data.projects) ? data.projects : []
}

export async function getHubCloudProject(
  hubUrl: string,
  accessToken: string,
  projectId: string,
): Promise<CloudProjectRecord> {
  const base = hubUrl.replace(/\/+$/, '')
  const response = await fetch(`${base}/api/apps-storage/plot-digitizer/projects/${encodeURIComponent(projectId)}`, {
    method: 'GET',
    headers: hubHeaders(accessToken),
  })
  return parseHubResponse<CloudProjectRecord>(response, 'Could not open cloud project')
}

export async function writeHubCloudProject(
  hubUrl: string,
  accessToken: string,
  name: string,
  project: object,
  target?: CloudProjectRow,
): Promise<CloudProjectRow> {
  const base = hubUrl.replace(/\/+$/, '')
  if (target) {
    const response = await fetch(`${base}/api/apps-storage/plot-digitizer/projects/${encodeURIComponent(target.id)}`, {
      method: 'PATCH',
      headers: hubHeaders(accessToken),
      body: JSON.stringify({ name, project, expectedUpdatedAt: target.updated_at }),
    })
    return parseHubResponse<CloudProjectRow>(response, 'Could not overwrite cloud project')
  }
  const response = await fetch(`${base}/api/apps-storage/plot-digitizer/projects`, {
    method: 'POST',
    headers: hubHeaders(accessToken),
    body: JSON.stringify({ name, project }),
  })
  return parseHubResponse<CloudProjectRow>(response, 'Could not save cloud project')
}

export async function deleteHubCloudProject(
  hubUrl: string,
  accessToken: string,
  target: Pick<CloudProjectRow, 'id'>,
): Promise<CloudProjectRow> {
  const base = hubUrl.replace(/\/+$/, '')
  const response = await fetch(`${base}/api/apps-storage/plot-digitizer/projects/${encodeURIComponent(target.id)}`, {
    method: 'DELETE',
    headers: hubHeaders(accessToken),
  })
  return parseHubResponse<CloudProjectRow>(response, 'Could not delete cloud project')
}
