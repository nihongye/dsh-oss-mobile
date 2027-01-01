/**
 * Mobile-safe timeline projection.
 *
 * Only human user messages, final assistant replies, and aggregated process
 * cards leave the Host. Tool arguments/results and raw reasoning text are
 * deliberately never copied into the returned structure.
 */

function charCount(text) {
  return typeof text === 'string' ? [...text].length : 0
}

function limitText(text, max) {
  if (typeof text !== 'string') return ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function normalizeFailure(failure) {
  if (!failure || typeof failure !== 'object') {
    return typeof failure === 'string' && failure ? { message: limitText(failure, 8000) } : null
  }
  const code = typeof failure.code === 'string' && failure.code ? failure.code : undefined
  let message = typeof failure.message === 'string' ? failure.message : ''
  // Provider AUTH diagnostics may echo a masked credential; mirror DSH Web.
  if (code === 'AUTH') message = ''
  return {
    message: limitText(message, 8000),
    ...(code ? { code } : {}),
  }
}

function turnFailure(reason) {
  if (!reason || typeof reason !== 'object') return null
  if (reason.kind === 'error') return normalizeFailure(reason.error) || { message: '' }
  if (reason.kind === 'interrupted') return { code: 'INTERRUPTED', message: '' }
  if (reason.kind === 'aborted'
    && reason.reason && typeof reason.reason === 'object'
    && reason.reason.kind === 'hook'
    && reason.reason.reason === 'deepseek-account/signed-out') {
    return { code: 'ACCOUNT_SIGNED_OUT', message: '' }
  }
  return null
}

function textFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
}

function blocksFromMessage(blocks) {
  if (!Array.isArray(blocks)) return []
  return blocks
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
}

function noticeTextFromBlocks(blocks, summary) {
  const texts = blocksFromMessage(blocks)
  if (summary && texts.length > 0 && texts[0].trim() === summary) {
    texts.shift()
  }
  return limitText(texts.join('\n').trim(), 8000)
}

const SUBAGENT_STOP_REASONS = new Set(['completed', 'aborted', 'error', 'max-tokens', 'refusal'])

function subagentStopReason(value) {
  if (typeof value !== 'string' || value === '') return undefined
  return SUBAGENT_STOP_REASONS.has(value) ? value : 'unknown'
}

function filesFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return []
  const files = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'file') {
      files.push({
        type: 'file',
        name: block.attachment?.name || block.name || '文件',
        bytes: block.attachment?.bytes ?? block.bytes,
      })
    } else if (block.type === 'image') {
      files.push({
        type: 'image',
        name: block.attachment?.name || block.name || '图片',
        bytes: block.attachment?.bytes ?? block.bytes,
      })
    }
  }
  return files
}

function reasoningStatsFromMessage(blocks) {
  let segments = 0
  let chars = 0
  if (!Array.isArray(blocks)) return { segments, chars }
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'reasoning' && typeof block.text === 'string' && block.text.trim() !== '') {
      segments += 1
      chars += charCount(block.text)
    }
  }
  return { segments, chars }
}

function reasoningStatsFromStream(stream) {
  let segments = 0
  let chars = 0
  if (!Array.isArray(stream)) return { segments, chars }
  for (const record of stream) {
    if (!record || typeof record !== 'object') continue
    if (record.type === 'reasoning-chunks' && Array.isArray(record.texts)) {
      const text = record.texts.join('')
      if (text.trim() !== '') {
        segments += 1
        chars += charCount(text)
      }
    } else if (record.type === 'chunk' && record.chunk?.type === 'block-start' && record.chunk.blockType === 'reasoning') {
      // A reasoning block starts without text yet; the following chunks carry it.
    }
  }
  return { segments, chars }
}

function newActivity(event) {
  return {
    startSeq: event.seq,
    endSeq: event.seq,
    startedAt: event.time,
    endedAt: event.time,
    stepKeys: new Set(),
    toolCalls: 0,
    toolErrorCount: 0,
    toolErrors: [],
    thinkingSegments: 0,
    thinkingChars: 0,
    toolCounts: {},
    sawAssistant: false,
  }
}

function touch(activity, event) {
  if (activity.startedAt === undefined || event.time < activity.startedAt) activity.startedAt = event.time
  if (activity.endedAt === undefined || event.time > activity.endedAt) activity.endedAt = event.time
  activity.endSeq = Math.max(activity.endSeq, event.seq)
}

function flushActivity(activity, items) {
  if (!activity) return
  const steps = activity.stepKeys.size
  const meaningful = steps > 0 || activity.toolCalls > 0
    || activity.thinkingSegments > 0 || activity.sawAssistant || activity.toolErrorCount > 0
  if (meaningful) {
    const item = {
      type: 'process',
      id: `process:${activity.startSeq}-${activity.endSeq}`,
      startSeq: activity.startSeq,
      endSeq: activity.endSeq,
      startedAt: activity.startedAt,
      endedAt: activity.endedAt,
      durationMs: Math.max(0, (activity.endedAt || 0) - (activity.startedAt || 0)),
      steps,
      toolCalls: activity.toolCalls,
      thinkingSegments: activity.thinkingSegments,
      thinkingChars: activity.thinkingChars,
      toolCounts: activity.toolCounts,
    }
    if (activity.toolErrorCount > 0) {
      item.toolErrorCount = activity.toolErrorCount
      item.toolErrors = activity.toolErrors
    }
    items.push(item)
  }
}

/**
 * Fold raw session events into the mobile timeline.
 * @param {readonly any[]} events chronological Session events.
 * @returns {{ items: any[], artifacts: Array<{path:string, description?:string}>, title: string|null, lastSeq: number }}
 */
export function buildTimeline(events) {
  const sorted = [...events].sort((left, right) => left.seq - right.seq)
  const items = []
  const artifacts = []
  const seenArtifacts = new Set()
  let activity = null
  let title = null
  let lastSeq = -1
  const approvalById = new Map()
  const retryById = new Map()
  const toolCallNames = new Map()

  const ensureActivity = (event) => {
    if (activity === null) activity = newActivity(event)
    return activity
  }

  for (const event of sorted) {
    lastSeq = Math.max(lastSeq, event.seq)
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    switch (event.type) {
      case 'session/title': {
        if (typeof data.title === 'string' && data.title.trim() !== '') title = data.title.trim()
        break
      }
      case 'step/start': {
        // Step boundaries are represented by the assistant/tool events that
        // actually happen inside them; a bare step/start is logged before the
        // user message of the same step and belongs to no process card yet.
        break
      }
      case 'tool/call': {
        const current = ensureActivity(event)
        touch(current, event)
        current.toolCalls += 1
        const name = typeof data.name === 'string' && data.name ? data.name : 'unknown'
        current.toolCounts[name] = (current.toolCounts[name] || 0) + 1
        if (typeof data.callId === 'string' && data.callId) toolCallNames.set(data.callId, name)
        break
      }
      case 'tool/result': {
        const failure = data.error && typeof data.error === 'object'
          ? data.error
          : (data.message?.isError === true ? { code: 'ERROR' } : null)
        const aborted = failure && failure.code === 'ABORTED'
        if (failure && !aborted && activity === null) activity = newActivity(event)
        if (activity !== null) {
          touch(activity, event)
          if (failure && !aborted) {
            activity.toolErrorCount += 1
            if (activity.toolErrors.length < 8) {
              const callId = data.message?.toolCallId
              const name = (typeof callId === 'string' && toolCallNames.get(callId)) || '工具'
              if (typeof callId === 'string') toolCallNames.delete(callId)
              activity.toolErrors.push({
                name,
                ...(typeof failure.code === 'string' && failure.code ? { code: failure.code } : {}),
                ...(typeof failure.reason === 'string' && failure.reason ? { reason: limitText(failure.reason, 2000) } : {}),
              })
            }
          }
        }
        break
      }
      case 'approval/asked': {
        const id = typeof data.id === 'string' ? data.id : ''
        if (!id) break
        approvalById.set(id, {
          toolName: typeof data.toolName === 'string' && data.toolName ? data.toolName : '工具',
          ...(typeof data.reason === 'string' && data.reason ? { reason: limitText(data.reason, 4000) } : {}),
        })
        // End the current process card before the approval row so timeline
        // order stays process -> approval -> later steps.
        flushActivity(activity, items)
        activity = null
        break
      }
      case 'approval/decided': {
        const id = typeof data.id === 'string' ? data.id : ''
        const asked = id ? approvalById.get(id) : null
        if (!asked) break
        approvalById.delete(id)
        items.push({
          type: 'approval',
          id,
          seq: event.seq,
          time: event.time,
          toolName: asked.toolName,
          outcome: typeof data.outcome === 'string' ? data.outcome : 'unavailable',
          ...(asked.reason ? { reason: asked.reason } : {}),
        })
        break
      }
      case 'llm/retry': {
        const retryId = typeof data.retryId === 'string' && data.retryId
          ? data.retryId
          : `turn:${data.turn}:step:${data.step}`
        const failure = normalizeFailure(data.failure)
        let item = retryById.get(retryId)
        if (!item) {
          flushActivity(activity, items)
          activity = null
          const maxRetries = typeof data.maxRetries === 'number'
            ? data.maxRetries
            : (data.mode === 'always' ? null : undefined)
          item = {
            type: 'retry',
            id: retryId,
            seq: event.seq,
            time: event.time,
            turn: data.turn,
            step: data.step,
            retry: typeof data.retry === 'number' ? data.retry : 0,
            ...(maxRetries !== undefined ? { maxRetries } : {}),
            ...(typeof data.delayMs === 'number' ? { delayMs: data.delayMs } : {}),
            state: 'scheduled',
            ...(failure ? { failure } : {}),
          }
          retryById.set(retryId, item)
          items.push(item)
        } else {
          if (typeof data.retry === 'number') item.retry = data.retry
          if (typeof data.maxRetries === 'number') item.maxRetries = data.maxRetries
          if (typeof data.turn === 'number') item.turn = data.turn
          if (typeof data.step === 'number') item.step = data.step
          if (failure) item.failure = failure
          item.state = 'scheduled'
          item.failed = false
        }
        break
      }
      case 'llm/retry-started': {
        const retryId = typeof data.retryId === 'string' ? data.retryId : ''
        const item = retryId ? retryById.get(retryId) : null
        if (item) item.state = 'started'
        break
      }
      case 'turn/end': {
        const reason = data.reason && typeof data.reason === 'object' ? data.reason : {}
        for (const item of retryById.values()) {
          if (item.turn !== data.turn) continue
          if (reason.kind === 'error') {
            if (item.state === 'scheduled') item.state = 'cancelled'
            item.failed = true
          } else if (item.state === 'scheduled') {
            item.state = 'cancelled'
          }
        }
        const failure = turnFailure(reason)
        if (failure) {
          flushActivity(activity, items)
          activity = null
          items.push({
            type: 'error',
            id: `error:${event.seq}`,
            seq: event.seq,
            time: event.time,
            turn: data.turn,
            message: failure.message,
            ...(failure.code ? { code: failure.code } : {}),
          })
        }
        break
      }
      case 'step/end': {
        if (activity !== null) touch(activity, event)
        break
      }
      case 'assistant/attempt': {
        const current = ensureActivity(event)
        touch(current, event)
        if (typeof data.turn === 'number' && typeof data.step === 'number') {
          current.stepKeys.add(`${data.turn}:${data.step}`)
        }
        const stats = reasoningStatsFromStream(data.stream)
        if (stats.segments > 0) {
          current.thinkingSegments += stats.segments
          current.thinkingChars += stats.chars
        }
        break
      }
      case 'assistant/message': {
        const blocks = data.message?.content
        const hasToolCall = Array.isArray(blocks) && blocks.some(block => block && block.type === 'tool-call')
        const text = textFromBlocks(blocks)
        const stats = reasoningStatsFromMessage(blocks)
        const addStats = (current) => {
          if (typeof data.turn === 'number' && typeof data.step === 'number') {
            current.stepKeys.add(`${data.turn}:${data.step}`)
          }
          if (stats.segments > 0) {
            current.thinkingSegments += stats.segments
            current.thinkingChars += stats.chars
          }
        }
        if (hasToolCall) {
          if (text !== '') {
            // A short narration can accompany tool calls in the same Assistant
            // message (for example an answer steered into a running turn).
            // Keep the visible text, then group the following tool calls under
            // a process card that comes after it.
            flushActivity(activity, items)
            activity = null
            items.push({
              type: 'assistant',
              seq: event.seq,
              time: event.time,
              text,
              interrupted: data.interrupted === true || undefined,
            })
            const current = ensureActivity(event)
            touch(current, event)
            addStats(current)
            current.sawAssistant = true
          } else {
            const current = ensureActivity(event)
            touch(current, event)
            addStats(current)
            current.sawAssistant = true
          }
        } else if (text !== '') {
          if (stats.segments > 0) {
            const current = ensureActivity(event)
            touch(current, event)
            addStats(current)
          }
          flushActivity(activity, items)
          activity = null
          items.push({
            type: 'assistant',
            seq: event.seq,
            time: event.time,
            text,
            interrupted: data.interrupted === true || undefined,
          })
        } else {
          const current = ensureActivity(event)
          touch(current, event)
          addStats(current)
          current.sawAssistant = true
        }
        break
      }
      case 'user/message': {
        const source = data.source && typeof data.source === 'object' ? data.source : {}
        const sourceKind = source.kind
        if (sourceKind === 'user') {
          const text = textFromBlocks(data.content)
          const files = filesFromBlocks(data.content)
          if (text === '' && files.length === 0) break
          flushActivity(activity, items)
          activity = null
          items.push({
            type: 'user',
            seq: event.seq,
            time: event.time,
            text,
            ...(files.length > 0 ? { files } : {}),
          })
          break
        }
        if (sourceKind !== 'subagent-settled' && sourceKind !== 'agent-message') break
        const senderSessionId = typeof source.senderSessionId === 'string' && source.senderSessionId
          ? limitText(source.senderSessionId, 200)
          : undefined
        if (sourceKind === 'subagent-settled') {
          const summary = typeof source.summary === 'string' && source.summary
            ? limitText(source.summary, 2000)
            : ''
          const stopReason = subagentStopReason(source.stopReason)
          const text = noticeTextFromBlocks(data.content, summary)
          if (!summary && !text && !stopReason && !senderSessionId) break
          flushActivity(activity, items)
          activity = null
          items.push({
            type: 'subagent',
            kind: 'settled',
            id: `subagent-settled:${event.seq}`,
            seq: event.seq,
            time: event.time,
            ...(stopReason ? { stopReason } : {}),
            ...(summary ? { summary } : {}),
            ...(senderSessionId ? { senderSessionId } : {}),
            ...(text ? { text } : {}),
          })
        } else {
          const text = limitText(textFromBlocks(data.content), 8000)
          if (!text && !senderSessionId) break
          flushActivity(activity, items)
          activity = null
          items.push({
            type: 'subagent',
            kind: 'message',
            id: `agent-message:${event.seq}`,
            seq: event.seq,
            time: event.time,
            ...(senderSessionId ? { senderSessionId } : {}),
            ...(text ? { text } : {}),
          })
        }
        break
      }
      case 'deliverables/presented': {
        if (activity !== null) touch(activity, event)
        for (const file of Array.isArray(data.files) ? data.files : []) {
          if (!file || typeof file.path !== 'string' || file.path === '') continue
          const key = file.path
          if (seenArtifacts.has(key)) continue
          seenArtifacts.add(key)
          artifacts.push({
            path: file.path,
            ...(typeof file.description === 'string' && file.description ? { description: file.description } : {}),
            turn: data.turn,
            seq: event.seq,
          })
        }
        break
      }
      default:
        break
    }
  }
  flushActivity(activity, items)
  return { items, artifacts, title, lastSeq }
}

function tokenCount(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0
}

/**
 * Normalize one token-usage projection/bucket object into the shape the PWA
 * displays, matching DSH Web's UsagePill total (prompt-side buckets + output).
 * @param {any} value raw buckets or already-normalized usage
 * @returns {{uncachedInputTokens:number,outputTokens:number,cacheReadTokens:number,cacheWriteTokens:number,totalTokens:number,cacheHitPercent:number|null}|null}
 */
export function normalizeTokenUsage(value) {
  if (!value || typeof value !== 'object') return null
  const uncachedInputTokens = tokenCount(value.uncachedInputTokens)
  const outputTokens = tokenCount(value.outputTokens)
  const cacheReadTokens = tokenCount(value.cacheReadTokens)
  const cacheWriteTokens = tokenCount(value.cacheWriteTokens)
  const totalTokens = uncachedInputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
  if (totalTokens <= 0) return null
  const billed = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
  return {
    uncachedInputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    cacheHitPercent: billed > 0 ? Math.round((cacheReadTokens / billed) * 100) : null,
  }
}

function usageFromStream(stream) {
  if (!Array.isArray(stream)) return null
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]
    if (!record || typeof record !== 'object') continue
    if (record.chunk?.type === 'usage' && record.chunk.usage) return record.chunk.usage
    if (record.chunk?.type === 'finish' && record.chunk.usage) return record.chunk.usage
    if (record.type === 'usage' && record.usage) return record.usage
  }
  return null
}

function usageOfEvent(event) {
  if (event.type === 'assistant/message' && event.data?.usage && typeof event.data.usage === 'object') {
    return event.data.usage
  }
  if (event.type === 'assistant/attempt') return usageFromStream(event.data?.stream)
  return null
}

/**
 * Fold provider-reported token usage from session events, mirroring the
 * Host's tokenUsage projection including retry replacement.
 * @param {readonly any[]} events chronological session events
 * @returns normalized cumulative usage or null
 */
export function tokenUsageFromEvents(events) {
  const totals = { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  let last = null
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    if (event.type === 'llm/retry-started') {
      if (last && last.turn === data.turn && last.step === data.step) last = null
      continue
    }
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue
    const usage = usageOfEvent(event)
    if (!usage) continue
    const buckets = {
      uncachedInputTokens: tokenCount(usage.inputTokens),
      outputTokens: tokenCount(usage.outputTokens),
      cacheReadTokens: tokenCount(usage.cacheReadTokens),
      cacheWriteTokens: tokenCount(usage.cacheWriteTokens),
    }
    const sameSlot = last && last.turn === data.turn && last.step === data.step
    const previous = sameSlot ? last.buckets : null
    if (previous
      && previous.uncachedInputTokens === buckets.uncachedInputTokens
      && previous.outputTokens === buckets.outputTokens
      && previous.cacheReadTokens === buckets.cacheReadTokens
      && previous.cacheWriteTokens === buckets.cacheWriteTokens) continue
    for (const key of Object.keys(totals)) {
      totals[key] = totals[key] - (previous?.[key] || 0) + buckets[key]
    }
    last = { turn: data.turn, step: data.step, buckets }
  }
  return normalizeTokenUsage(totals)
}

/**
 * Derive the session metadata the mobile index needs from its event log.
 * @param {readonly any[]} events chronological Session events.
 */
export function summarizeEvents(events) {
  const sorted = [...events].sort((left, right) => left.seq - right.seq)
  let title = null
  let model = null
  let permission = null
  let goal = null
  let context = null
  let firstUserText = null
  let lastSeq = -1
  let lastActivityAt = 0
  for (const event of sorted) {
    lastSeq = Math.max(lastSeq, event.seq)
    if (typeof event.time === 'number' && Number.isFinite(event.time)) {
      lastActivityAt = Math.max(lastActivityAt, event.time)
    }
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    if (event.type === 'session/title' && typeof data.title === 'string' && data.title.trim() !== '') {
      title = data.title.trim()
    } else if (event.type === 'model/selection' && data.provider && data.model) {
      model = {
        provider: data.provider,
        model: data.model,
        ...(data.reasoningEffort !== undefined ? { reasoningEffort: data.reasoningEffort } : {}),
      }
    } else if (event.type === 'request/header' && data.header?.config?.provider && data.header?.config?.model) {
      const config = data.header.config
      if (model === null) {
        model = {
          provider: config.provider,
          model: config.model,
          ...(config.reasoningEffort !== undefined ? { reasoningEffort: config.reasoningEffort } : {}),
        }
      }
    } else if (event.type === 'permission/preset' && typeof data.preset === 'string') {
      permission = { currentValue: data.preset }
    } else if (event.type === 'goal/change' && data.goal && typeof data.goal === 'object') {
      const goalData = data.goal
      if (data.operation === 'clear') goal = null
      else {
        goal = {
          id: goalData.id,
          objective: goalData.objective,
          phase: goalData.phase,
          revision: goalData.revision,
          roundsStarted: data.roundsStarted,
          maxGoalRounds: goalData.maxGoalRounds,
          updatedAt: data.updatedAt || event.time,
        }
      }
    } else if (event.type === 'assistant/message' && data.usage && typeof data.usage === 'object') {
      const usage = data.usage
      const pressureTokens = typeof usage.inputTokens === 'number'
        ? usage.inputTokens + (usage.cacheReadTokens || 0) + (usage.cacheWriteTokens || 0)
        : (typeof usage.totalTokens === 'number' ? usage.totalTokens : undefined)
      if (pressureTokens !== undefined) {
        context = { ...(context || {}), pressureTokens, updatedAt: event.time }
      }
    } else if (event.type === 'user/message' && data.source?.kind === 'user' && firstUserText === null) {
      const text = textFromBlocks(data.content)
      if (text) firstUserText = text
    }
  }
  let derivedContext = context
  if (derivedContext === null) derivedContext = null
  return {
    title, model, permission, goal, context: derivedContext,
    tokenUsage: tokenUsageFromEvents(sorted), firstUserText, lastSeq, lastActivityAt,
  }
}

/**
 * Fold the parent-owned durable direct-child catalog from raw events.
 * This mirrors the DSH `subagentCatalog` projection without requiring a live
 * Session and exposes only child identity/discovery fields.
 * @param {readonly any[]} events chronological Session events.
 * @returns {Array<{id:string, createdAt:number, mode:string, label?:string, name?:string}>}
 */
export function subagentCatalogFromEvents(events) {
  const catalog = []
  const indexById = new Map()
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (event.type !== 'subagent/catalog') continue
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    const id = typeof data.childId === 'string' && data.childId ? limitText(data.childId, 200) : ''
    if (!id) continue
    const mode = data.mode === 'one-shot' || data.mode === 'continuable' || data.mode === 'external'
      ? data.mode
      : 'unknown'
    const entry = {
      id,
      createdAt: typeof data.childCreatedAt === 'number' && Number.isFinite(data.childCreatedAt)
        ? data.childCreatedAt
        : 0,
      mode,
      ...(typeof data.label === 'string' && data.label ? { label: limitText(data.label, 500) } : {}),
      ...(typeof data.name === 'string' && data.name ? { name: limitText(data.name, 120) } : {}),
    }
    const existing = indexById.get(id)
    if (existing === undefined) {
      indexById.set(id, catalog.length)
      catalog.push(entry)
    } else {
      catalog[existing] = entry
    }
  }
  return catalog
}

/**
 * Read the child's own durable descriptor identity, last-wins.
 * @param {readonly any[]} events chronological Session events.
 * @returns {{mode:'one-shot'|'continuable', label?:string}|null}
 */
export function subagentIdentityFromEvents(events) {
  let identity = null
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (event.type !== 'subagent/descriptor') continue
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    if (data.mode !== 'one-shot' && data.mode !== 'continuable') {
      identity = null
      continue
    }
    identity = {
      mode: data.mode,
      ...(typeof data.label === 'string' && data.label ? { label: limitText(data.label, 500) } : {}),
    }
  }
  return identity
}

/** Fallback title from the first human prompt. */
export function fallbackTitle(events) {
  const summary = summarizeEvents(events)
  if (summary.title) return summary.title
  if (!summary.firstUserText) return '新会话'
  const firstLine = summary.firstUserText.split(/\r?\n/).find(line => line.trim() !== '') || ''
  const compact = firstLine.replace(/\s+/g, ' ').trim()
  return compact.length > 36 ? `${[...compact].slice(0, 36).join('')}…` : compact || '新会话'
}
