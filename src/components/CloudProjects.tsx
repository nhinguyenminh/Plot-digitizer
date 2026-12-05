import { useEffect, useRef, useState } from 'react'
import { createClient } from '@supabase/supabase-js'
import type { Session } from '@supabase/supabase-js'
import { Trash2 } from 'lucide-react'
import { DEFAULT_HUB_API_URL, readOnlineLearningConfig } from '../lib/online-learning'
import { consumeSsoTicketFromUrl } from '../lib/sso-handoff'
import {
  deleteHubCloudProject,
  getHubCloudProject,
  listHubCloudProjects,
  writeHubCloudProject,
} from '../lib/cloud-projects'
import type { CloudProjectRow } from '../lib/cloud-projects'
import DeleteProjectDialog from './DeleteProjectDialog'

type Props = {
  open: boolean
  onClose: () => void
  name: string
  resetKey: number
  saveProject: (name: string, save: (project: object) => Promise<void>) => Promise<boolean>
  openProject: (project: unknown) => Promise<boolean>
  newProject: () => boolean
  onActiveProjectChange?: (project: CloudProjectRow | null) => void
  onActiveProjectDeleted?: (project: CloudProjectRow) => void
  registerDeleteActive?: (fn: ((target: CloudProjectRow) => Promise<void>) | null) => void
  registerQuickSave?: (fn: ((requestedName: string) => Promise<void>) | null) => void
  saveAsRequestKey?: number
  onUserChange?: (email: string | null) => void
  onImportLocal?: () => void
  onOpenRequested?: () => void
  onNotice?: (message: string) => void
}

const configuration = (() => {
  try {
    const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY || import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
    const hubUrl = import.meta.env.VITE_HUB_API_URL || DEFAULT_HUB_API_URL
    const config = readOnlineLearningConfig(import.meta.env.VITE_SUPABASE_URL, supabaseKey, hubUrl)
    return {
      client: config ? createClient(config.url, config.key) : null,
      hubUrl: config?.hubUrl ?? DEFAULT_HUB_API_URL,
      error: config ? '' : 'Configure the Supabase URL and key first.',
    }
  } catch (error) {
    return {
      client: null,
      hubUrl: DEFAULT_HUB_API_URL,
      error: error instanceof Error ? error.message : 'Invalid Supabase configuration.',
    }
  }
})()

export default function CloudProjects({
  open, onClose, name, resetKey, saveProject, openProject, newProject,
  onActiveProjectChange, onActiveProjectDeleted, registerDeleteActive, registerQuickSave, saveAsRequestKey, onUserChange, onImportLocal, onOpenRequested, onNotice,
}: Props) {
  const client = configuration.client
  const [session, setSession] = useState<Session | null>(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [projects, setProjects] = useState<CloudProjectRow[]>([])
  const [current, setCurrent] = useState<CloudProjectRow | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [copyName, setCopyName] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CloudProjectRow | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const dialog = useRef<HTMLElement>(null)
  const onActiveProjectChangeRef = useRef(onActiveProjectChange)
  const onActiveProjectDeletedRef = useRef(onActiveProjectDeleted)
  const onUserChangeRef = useRef(onUserChange)
  onActiveProjectChangeRef.current = onActiveProjectChange
  onActiveProjectDeletedRef.current = onActiveProjectDeleted
  onUserChangeRef.current = onUserChange

  useEffect(() => {
    if (!open) {
      setDeleteTarget(null)
      setDeleteError('')
      return
    }
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus()
    return () => { previous?.focus() }
  }, [open])

  useEffect(() => {
    if (!client) return
    let active = true
    const initAuth = async () => {
      try {
        const sso = await consumeSsoTicketFromUrl(configuration.hubUrl)
        if (!active) return
        if (sso) {
          const { data, error } = await client.auth.setSession({
            access_token: sso.access_token,
            refresh_token: sso.refresh_token,
          })
          if (!active) return
          if (error) {
            setMessage(error.message)
          } else {
            setSession(data.session)
            setMessage(`Signed in via HCNL Admin Hub (${sso.user.email}).`)
            return
          }
        }
      } catch (error) {
        if (active) {
          setMessage(error instanceof Error ? error.message : 'HCNL SSO login failed.')
        }
      }

      const { data, error } = await client.auth.getSession()
      if (!active) return
      if (error) setMessage(error.message)
      else setSession(data.session)
    }

    void initAuth()
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, next) => {
      if (active) setSession(next)
    })
    return () => { active = false; subscription.unsubscribe() }
  }, [client])

  useEffect(() => {
    setCurrent(null)
    setProjects([])
    setDeleteTarget(null)
    setDeleteError('')
    onUserChangeRef.current?.(session?.user.email ?? null)
  }, [session?.user.id, session?.user.email])

  useEffect(() => {
    if (open && saveAsRequestKey && session) {
      setCopyName(name)
    }
  }, [open, saveAsRequestKey, session, name])

  useEffect(() => { setCurrent(null) }, [resetKey])

  useEffect(() => { onActiveProjectChangeRef.current?.(current) }, [current])

  const getAccessToken = async () => {
    if (!client) throw new Error('Supabase is not configured.')
    const { data, error } = await client.auth.getSession()
    if (error) throw error
    const token = data.session?.access_token
    if (!token) throw new Error('Sign in first.')
    return token
  }

  const listProjects = async () => {
    const token = await getAccessToken()
    const data = await listHubCloudProjects(configuration.hubUrl, token)
    setProjects(data)
    return data
  }

  useEffect(() => {
    if (!open || !session || !client) return
    let active = true
    void listHubCloudProjects(configuration.hubUrl, session.access_token)
      .then((data) => { if (active) setProjects(data) })
      .catch((error) => {
        if (active) setMessage(error instanceof Error ? error.message : 'Could not load cloud projects.')
      })
    return () => { active = false }
  }, [open, session?.user.id, session?.access_token, client])

  const removeCloudProject = async (target: CloudProjectRow) => {
    if (!client || !session) throw new Error('Sign in before deleting a cloud project.')
    const token = await getAccessToken()
    await deleteHubCloudProject(configuration.hubUrl, token, target)
    const wasCurrent = current?.id === target.id
    setProjects((rows) => rows.filter((row) => row.id !== target.id))
    if (wasCurrent) setCurrent(null)
    try { await listProjects() } catch { /* local list already updated */ }
    if (wasCurrent) onActiveProjectDeletedRef.current?.(target)
  }

  const removeCloudProjectRef = useRef(removeCloudProject)
  removeCloudProjectRef.current = removeCloudProject

  useEffect(() => {
    if (!registerDeleteActive) return
    registerDeleteActive((target) => removeCloudProjectRef.current(target))
    return () => { registerDeleteActive(null) }
  }, [registerDeleteActive])

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setMessage('')
    try { await action() }
    catch (error) {
      const errMsg = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
        ? error.message : 'Cloud operation failed.'
      setMessage(errMsg)
      if (!open) onNotice?.(errMsg)
    }
    finally { setBusy(false) }
  }

  const authenticate = (signup: boolean) => run(async () => {
    if (!client) throw new Error('Supabase is not configured.')
    const { data, error } = signup
      ? await client.auth.signUp({ email, password })
      : await client.auth.signInWithPassword({ email, password })
    if (error) throw error
    setPassword('')
    if (signup && !data.session) setMessage('Check your email to confirm your account, then sign in.')
  })

  const save = (saveAs: boolean, requested: string) => run(async () => {
    if (!client || !session) {
      setMessage('Sign in to save this project to your OneDrive profile.')
      onOpenRequested?.()
      return
    }
    const projectName = requested.trim()
    if (!projectName || projectName.length > 200) throw new Error('Project name must contain 1–200 characters.')
    const rows = await listProjects()
    const target = saveAs || !current ? rows.find((row) => row.name === projectName) : current
    if (target && !window.confirm(`Overwrite cloud project "${target.name}" on OneDrive? This replaces its saved data.`)) return
    setMessage('Uploading project to OneDrive…')
    onNotice?.(`Saving "${projectName}" to OneDrive…`)
    const saved = await saveProject(projectName, async (project) => {
      const token = await getAccessToken()
      setCurrent(await writeHubCloudProject(configuration.hubUrl, token, projectName, project, target, (pct) => {
        setMessage(`Uploading "${projectName}" to OneDrive… ${pct}%`)
      }))
    })
    if (saved) {
      setCopyName(null)
      const doneMsg = `Saved "${projectName}" to OneDrive.`
      setMessage(doneMsg)
      onNotice?.(doneMsg)
      try { await listProjects() }
      catch (error) {
        const detail = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : 'Unknown error'
        setMessage(`Saved "${projectName}", but could not refresh the project list: ${detail}`)
      }
    }
  })

  const quickSaveRef = useRef<(requestedName: string) => Promise<void>>(async () => {})
  quickSaveRef.current = async (requestedName: string) => {
    if (!client || !session) {
      setMessage('Sign in to save this project to your OneDrive profile.')
      onOpenRequested?.()
      return
    }
    await save(false, requestedName)
  }

  useEffect(() => {
    if (!registerQuickSave) return
    registerQuickSave((requestedName) => quickSaveRef.current(requestedName))
    return () => { registerQuickSave(null) }
  }, [registerQuickSave])

  const load = (row: CloudProjectRow) => run(async () => {
    if (!client) throw new Error('Supabase is not configured.')
    if (!window.confirm(`Open "${row.name}"? The current workspace will be replaced; save it first if needed.`)) return
    setMessage(`Downloading "${row.name}" from OneDrive…`)
    const token = await getAccessToken()
    const data = await getHubCloudProject(configuration.hubUrl, token, row.id, (pct) => {
      setMessage(`Downloading "${row.name}" from OneDrive… ${pct}%`)
    })
    if (await openProject(data.project)) {
      setCurrent({ id: data.id, name: data.name, updated_at: data.updated_at })
      const doneMsg = `Opened "${data.name}" from OneDrive.`
      setMessage(doneMsg)
      onNotice?.(doneMsg)
      onClose()
    }
  })

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setBusy(true)
    setDeleteError('')
    setMessage('')
    try {
      const target = deleteTarget
      const wasCurrent = current?.id === target.id
      await removeCloudProject(target)
      setDeleteTarget(null)
      setMessage(`Deleted "${target.name}".`)
      if (wasCurrent) onClose()
    } catch (error) {
      setDeleteError(error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
        ? error.message : 'Could not delete the project.')
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null
  return <>
    <div className="cloud-overlay">
      <section ref={dialog} className="cloud-dialog" role="dialog" aria-modal="true" aria-labelledby="cloud-title" onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy && !deleteTarget) { event.stopPropagation(); onClose() }
        if (event.key !== 'Tab' || deleteTarget) return
        const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'))
        if (!focusable.length) { event.preventDefault(); return }
        const index = focusable.indexOf(document.activeElement as HTMLElement)
        if (event.shiftKey && index <= 0) { event.preventDefault(); focusable[focusable.length - 1].focus() }
        else if (!event.shiftKey && (index === -1 || index === focusable.length - 1)) { event.preventDefault(); focusable[0].focus() }
      }}>
        <div className="cloud-heading"><h2 id="cloud-title">OneDrive projects</h2><button onClick={onClose} disabled={busy} aria-label="Close OneDrive projects">×</button></div>
        {configuration.error && <p role="alert">{configuration.error}</p>}
        {client && !session && <form onSubmit={(event) => { event.preventDefault(); void authenticate(false) }}>
          <p>Sign in with your HCNL account to open and save projects on OneDrive.</p>
          <label>Email<input type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label>Password<input type="password" required autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          <div className="cloud-actions"><button disabled={busy} type="submit">Sign in</button><button disabled={busy || !email || !password} type="button" onClick={() => void authenticate(true)}>Create account</button>{onImportLocal && <button disabled={busy} type="button" onClick={onImportLocal}>Import .json</button>}</div>
        </form>}
        {client && session && <>
          <p>Signed in as {session.user.email} · OneDrive</p>
          <div className="cloud-actions">
            <button disabled={busy} onClick={() => { if (newProject()) { setCurrent(null); setCopyName(null); setDeleteTarget(null); onClose() } }}>New</button>
            <button disabled={busy} onClick={() => void save(false, name)}>Save{current ? `: ${current.name}` : ''}</button>
            <button disabled={busy} onClick={() => setCopyName(name)}>Save as</button>
            {onImportLocal && <button disabled={busy} type="button" onClick={onImportLocal}>Import .json</button>}
            <button disabled={busy} onClick={() => void run(async () => { const { error } = await client.auth.signOut(); if (error) throw error })}>Sign out</button>
          </div>
          {copyName !== null && <form onSubmit={(event) => { event.preventDefault(); void save(true, copyName) }}>
            <label>New project name<input autoFocus maxLength={200} required value={copyName} onChange={(event) => setCopyName(event.target.value)} /></label>
            <div className="cloud-actions"><button disabled={busy} type="submit">Save copy</button><button disabled={busy} type="button" onClick={() => setCopyName(null)}>Cancel</button></div>
          </form>}
          <h3>Saved on OneDrive</h3>
          <div className="cloud-list">
            {projects.length ? projects.map((project) => (
              <div key={project.id} className={`cloud-project-row ${current?.id === project.id ? 'active' : ''}`}>
                <button className="cloud-project-open" disabled={busy} onClick={() => void load(project)}>
                  <span className="cloud-project-name">
                    <span>{project.name}</span>
                    {current?.id === project.id && <em className="cloud-current-badge">Open</em>}
                  </span>
                  <small>{new Date(project.updated_at).toLocaleString()}</small>
                </button>
                <button
                  type="button"
                  className="cloud-project-delete"
                  disabled={busy}
                  title={`Delete ${project.name}`}
                  aria-label={`Delete project ${project.name}`}
                  onClick={() => { setDeleteError(''); setDeleteTarget(project) }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            )) : <p>No saved projects.</p>}
          </div>
        </>}
        {message && <p role="status" className="cloud-message">{message}</p>}
      </section>
    </div>
    <DeleteProjectDialog
      open={Boolean(deleteTarget)}
      projectName={deleteTarget?.name ?? ''}
      description={deleteTarget && current?.id === deleteTarget.id
        ? 'Permanently delete this cloud project from your account? Because it is currently open, your workspace will also be cleared. This action cannot be undone.'
        : 'Permanently delete this cloud project from your account? This action cannot be undone.'}
      busy={busy}
      error={deleteError}
      onCancel={() => { if (!busy) { setDeleteTarget(null); setDeleteError('') } }}
      onConfirm={confirmDelete}
    />
  </>
}
