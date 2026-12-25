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

function textFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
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
    || activity.thinkingSegments > 0 || activity.sawAssistant
  if (meaningful) {
    items.push({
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
    })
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
        break
      }
      case 'tool/result': {
        if (activity !== null) touch(activity, event)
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
        const sourceKind = data.source?.kind
        if (sourceKind !== 'user') break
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
  for (const event of sorted) {
    lastSeq = Math.max(lastSeq, event.seq)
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
    tokenUsage: tokenUsageFromEvents(sorted), firstUserText, lastSeq,
  }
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
