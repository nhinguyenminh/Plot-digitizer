const { app, BrowserWindow, net, protocol, session } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')

protocol.registerSchemesAsPrivileged([{
  scheme: 'plotline',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}])

app.setName('Plot Digitizer')

app.whenReady().then(() => {
  const root = path.join(app.getAppPath(), 'dist')
  let cloudOrigin = null
  let hubOrigin = 'https://hcnl-admin-hub.vercel.app'
  const parseSafeOrigin = (raw, label) => {
    if (!raw) return null
    const parsed = new URL(raw)
    if ((parsed.protocol === 'https:' || (parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname)))
      && !parsed.username && !parsed.password && !parsed.search && !parsed.hash && parsed.pathname === '/') return parsed.origin
    console.error(`Invalid ${label} in desktop cloud configuration.`)
    return null
  }
  try {
    const { url, hubUrl } = JSON.parse(fs.readFileSync(path.join(root, 'desktop-cloud.json'), 'utf8'))
    cloudOrigin = parseSafeOrigin(url, 'Supabase URL')
    if (hubUrl) hubOrigin = parseSafeOrigin(hubUrl, 'Hub API URL') || hubOrigin
  } catch (error) {
    console.error('Could not read desktop cloud configuration:', error)
  }
  protocol.handle('plotline', (request) => {
    const url = new URL(request.url)
    if (url.hostname !== 'app') return new Response('Not found', { status: 404 })
    const relative = decodeURIComponent(url.pathname).replace(/^[/\\]+/, '') || 'index.html'
    const file = path.resolve(root, relative)
    const withinRoot = path.relative(root, file)
    if (withinRoot.startsWith('..') || path.isAbsolute(withinRoot)) return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(file).href)
  })

  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url)
    const local = ['plotline:', 'file:', 'data:', 'blob:', 'devtools:'].includes(url.protocol)
    const supabaseAuth = cloudOrigin && url.origin === cloudOrigin && details.resourceType === 'xhr'
      && (url.pathname.startsWith('/auth/v1/') || url.pathname === '/rest/v1/plotline_projects' || url.pathname.startsWith('/rest/v1/rpc/plotline_'))
    const hubStorage = hubOrigin && url.origin === hubOrigin && details.resourceType === 'xhr'
      && url.pathname.startsWith('/api/apps-storage/plot-digitizer/')
    callback({ cancel: !local && !supabaseAuth && !hubStorage })
  })

  const window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600,
    title: 'Plot Digitizer',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('plotline://app/')) event.preventDefault()
  })
  void window.loadURL('plotline://app/index.html')
})

app.on('window-all-closed', () => app.quit())
