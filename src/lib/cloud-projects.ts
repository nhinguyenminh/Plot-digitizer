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
  onProgress?: (percent: number) => void,
): Promise<CloudProjectRecord> {
  const base = hubUrl.replace(/\/+$/, '')
  const urlBase = `${base}/api/apps-storage/plot-digitizer/projects/${encodeURIComponent(projectId)}`
  const response = await fetch(urlBase, {
    method: 'GET',
    headers: hubHeaders(accessToken),
  })
  const payload = await parseHubResponse<
    | CloudProjectRecord
    | { chunked: true; size: number; chunkSize: number; downloadToken: string }
  >(response, 'Could not open cloud project')

  if ('chunked' in payload && payload.chunked) {
    const total = payload.size
    const step = payload.chunkSize || 2_097_152
    const combined = new Uint8Array(total)
    let offset = 0
    while (offset < total) {
      const end = Math.min(offset + step - 1, total - 1)
      const chunkUrl = `${urlBase}?downloadToken=${encodeURIComponent(payload.downloadToken)}&start=${offset}&end=${end}`
      const chunkResp = await fetch(chunkUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      if (!chunkResp.ok) {
        const errPayload = await chunkResp.json().catch(() => ({}))
        const msg =
          errPayload && typeof errPayload === 'object' && 'error' in errPayload && typeof errPayload.error === 'string'
            ? errPayload.error
            : `Could not download project chunk (HTTP ${chunkResp.status})`
        throw new Error(msg)
      }
      const chunkBytes = new Uint8Array(await chunkResp.arrayBuffer())
      combined.set(chunkBytes, offset)
      offset += chunkBytes.byteLength
      onProgress?.(Math.min(100, Math.round((offset / total) * 100)))
    }
    const decoded = new TextDecoder('utf-8').decode(combined)
    return JSON.parse(decoded.replace(/^\uFEFF/, '')) as CloudProjectRecord
  }

  return payload as CloudProjectRecord
}

const DIRECT_UPLOAD_MAX_BYTES = 1_500_000

export async function writeHubCloudProject(
  hubUrl: string,
  accessToken: string,
  name: string,
  project: object,
  target?: CloudProjectRow,
  onProgress?: (percent: number) => void,
): Promise<CloudProjectRow> {
  const base = hubUrl.replace(/\/+$/, '')
  const probeBody = JSON.stringify({ name, project })

  // Small projects (<= 1.5 MB): single fast request
  if (new TextEncoder().encode(probeBody).byteLength <= DIRECT_UPLOAD_MAX_BYTES) {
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
      body: probeBody,
    })
    return parseHubResponse<CloudProjectRow>(response, 'Could not save cloud project')
  }

  // Large projects (> 1.5 MB): resumable chunked upload to OneDrive via Core Hub
  const sessionResp = await fetch(`${base}/api/apps-storage/plot-digitizer/projects/upload-session`, {
    method: 'POST',
    headers: hubHeaders(accessToken),
    body: JSON.stringify({
      projectId: target?.id,
      name,
      expectedUpdatedAt: target?.updated_at,
    }),
  })
  const session = await parseHubResponse<{
    projectId: string
    name: string
    updated_at: string
    uploadToken: string
    chunkSize: number
    isUpdate: boolean
  }>(sessionResp, 'Could not start OneDrive upload')

  const fullFileJson = JSON.stringify({
    id: session.projectId,
    name: session.name,
    updated_at: session.updated_at,
    project,
  })
  const bytes = new TextEncoder().encode(fullFileJson)
  const total = bytes.byteLength
  const chunkSize = session.chunkSize || 1_966_080

  let offset = 0
  while (offset < total) {
    const end = Math.min(offset + chunkSize, total)
    const slice = bytes.subarray(offset, end)
    const contentRange = `bytes ${offset}-${end - 1}/${total}`

    const chunkResp = await fetch(`${base}/api/apps-storage/plot-digitizer/projects/upload-chunk`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/octet-stream',
        'X-Upload-Token': session.uploadToken,
        'X-Content-Range': contentRange,
      },
      body: slice,
    })
    await parseHubResponse<{ status: number; completed: boolean }>(chunkResp, 'Could not upload project chunk')
    offset = end
    onProgress?.(Math.min(99, Math.round((offset / total) * 100)))
  }

  const commitResp = await fetch(`${base}/api/apps-storage/plot-digitizer/projects/commit`, {
    method: 'POST',
    headers: hubHeaders(accessToken),
    body: JSON.stringify({
      projectId: session.projectId,
      name: session.name,
      updated_at: session.updated_at,
      isUpdate: session.isUpdate,
      expectedUpdatedAt: target?.updated_at,
    }),
  })
  const committed = await parseHubResponse<CloudProjectRow>(commitResp, 'Could not finalize cloud project')
  onProgress?.(100)
  return committed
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
