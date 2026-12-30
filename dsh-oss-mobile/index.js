/**
 * DSH Web Host plugin for the OSS phone bridge.
 * Mounts the authenticated settings/status routes and owns the bridge runtime.
 */
import { Bridge } from './lib/bridge.js'
import { ensureState } from './lib/credential.js'
import { readBody } from './lib/util.js'

export const name = 'dsh-oss-mobile'

export const inject = [
  'webServer',
  'sessionController',
  'sessionQuery',
  'sessions',
  'agents',
  'commands',
  'fileUploads',
  'modelController',
  'permissionPresets',
  'sessionProjections',
  'fs',
  'workingDirectory',
  'workspaceRegistry',
]

export const API_PREFIX = '/dsh-oss-mobile/api'

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

export function apply(ctx, config = {}) {
  const state = ensureState()
  const bridge = new Bridge(ctx, config || {}, state)

  const markDirty = () => bridge.markDirty()
  const markCatalogs = () => {
    if (bridge.current) bridge.current.catalogsDirty = true
    bridge.markDirty()
  }
  ctx.on('session/event', (session, event) => bridge.handleSessionEvent(session, event))
  ctx.on('domain/changed', (change) => {
    if (change && change.domain === 'workspace') markDirty()
  })
  ctx.on('agent/assistant-stream', (payload) => bridge.handleAssistantStream(payload))
  ctx.on('api-session/status', markDirty)
  ctx.on('api-session/added', markDirty)
  ctx.on('api-session/removed', markDirty)
  ctx.on('session/created', markDirty)
  ctx.on('session/disposed', markDirty)
  ctx.on('agent/status', markDirty)
  ctx.on('commands/change', markCatalogs)
  ctx.on('llm/models-updated', markCatalogs)
  ctx.on('llm/adapters-updated', markCatalogs)
  ctx.on('permission-presets/catalog-changed', markCatalogs)
  // These are agent-scoped waterfalls. The bridge is a root-level answerer, so
  // it must receive requests for every agent/session, not only contexts that
  // happen to match the plugin's own scope filter.
  ctx.on('approval/request', (request, next) => bridge.handleApproval(request, next), { global: true, prepend: true })
  ctx.on('user-questions/request', (request, next) => bridge.handleQuestion(request, next), { global: true, prepend: true })

  ctx.effect(() => {
    const dispose = ctx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: async (req, res) => {
        try {
          const url = new URL(req.url || '/', 'http://localhost')
          const sub = url.pathname.slice(API_PREFIX.length) || '/'
          if (req.method === 'GET' && (sub === '/' || sub === '/status')) {
            sendJson(res, 200, bridge.status())
            return
          }
          if (req.method === 'GET' && sub === '/resolutions') {
            sendJson(res, 200, bridge.getResolutions(url.searchParams.get('since') || 0))
            return
          }
          if (req.method === 'POST' && sub === '/config') {
            const text = await readBody(req, 512 * 1024)
            let body = {}
            try { body = text ? JSON.parse(text) : {} } catch { throw new Error('配置 JSON 无效') }
            const status = await bridge.updateConfig(body)
            sendJson(res, 200, status)
            return
          }
          if (req.method === 'POST' && sub === '/test') {
            const result = await bridge.testConnection()
            sendJson(res, 200, result)
            return
          }
          if (req.method === 'POST' && sub === '/rotate') {
            const status = await bridge.rotateKey()
            sendJson(res, 200, status)
            return
          }
          sendJson(res, 404, { error: 'not found' })
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    })
    return dispose
  }, 'dsh-oss-mobile: HTTP routes')

  ctx.effect(() => {
    void bridge.start().catch(error => {
      try { ctx.logger?.warn?.('[dsh-oss-mobile] start failed:', error) } catch { /* ignore */ }
    })
    return () => { void bridge.stop() }
  }, 'dsh-oss-mobile: bridge runtime')
}
