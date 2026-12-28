window.__ModuleLoader__.load({
  id: 'dsh-oss-mobile',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React
    const API = '/dsh-oss-mobile/api'
    const NS = 'ossMobile'

    const en = {
      nav: 'OSS Mobile Bridge',
      heading: 'OSS Mobile Bridge',
      intro: 'Bridge this DSH Web Host with a phone PWA through an encrypted Aliyun OSS channel.',
      status: 'Status',
      running: 'Running',
      stopped: 'Stopped',
      configured: 'Configured',
      notConfigured: 'Not configured',
      device: 'Device',
      lastSync: 'Last sync',
      stsExpires: 'STS expires',
      sessions: 'Sessions',
      pending: 'Pending requests',
      error: 'Last error',
      never: 'Never',
      config: 'OSS configuration',
      credentialFile: 'Credential file',
      oneClickCredential: 'One-click credential JSON',
      oneClickHint: 'Recommended: run scripts/aliyun-oneclick.sh in Aliyun Cloud Shell, paste its JSON output here, then click Save and apply. The JSON is stored in a private credential file and RoleArn/Bucket/Region/Endpoint/Prefix are filled automatically.',
      oneClickPlaceholder: '{ "accessKeyId": "...", "accessKeySecret": "...", "roleArn": "...", "bucket": "...", "endpoint": "...", "region": "cn-shanghai", "prefix": "dsh-oss-mobile" }',
      credentialHint: 'Text file with RAM AccessKeyId, AccessKeySecret, RoleArn, bucket and endpoint (or a JSON file).',
      roleArn: 'RoleArn',
      bucket: 'Bucket',
      region: 'Region',
      endpoint: 'Endpoint (optional)',
      endpointHint: 'Leave empty to derive oss-<Region>.aliyuncs.com.',
      prefix: 'Prefix',
      prefixHint: 'Per-device prefix is Prefix/<deviceId>/ on OSS.',
      pwaPort: 'PWA port',
      pwaUrl: 'PWA URL (optional)',
      pwaUrlHint: 'Leave empty to use the first LAN IPv4 address and the PWA port.',
      stsDurationHours: 'STS validity (hours)',
      stsDurationHint: 'Default 12 hours; allowed 0.25–12 hours (15 minutes–12 hours), matching Aliyun\'s STS/role Maximum Session Duration (43200 seconds). The role must have MaxSessionDuration set high enough (the provisioning script sets 43200s).',
      deviceName: 'Device name',
      save: 'Save and apply',
      saving: 'Saving…',
      test: 'Test connection',
      testing: 'Testing…',
      refresh: 'Refresh',
      saved: 'Saved and applied.',
      saveFirst: 'Save the changed configuration before testing.',
      testTitle: 'Connection test',
      testOk: 'All steps passed',
      testFail: 'Some steps failed',
      pairing: 'Phone pairing',
      pairingHint: 'Start the phone PWA page on this computer, then scan the QR code or open the link on the phone.',
      launch: 'PWA launch command',
      launchHint: 'Run on the computer. The phone must be able to reach the LAN URL above.',
      pairLink: 'Pair link',
      pwaAddress: 'Phone page URL',
      copy: 'Copy',
      copyPair: 'Copy pair link',
      copied: 'Copied',
      rotate: 'Regenerate pairing key',
      rotateHint: 'Old phones must pair again after regenerating the key.',
      rotateConfirm: 'Regenerate the pairing key? Already paired phones will stop working until paired again.',
      qrAlt: 'Pairing QR code',
      noQr: 'Configure Bucket, Region/Endpoint and credentials to generate the pairing code.',
      security: 'Only the encrypted bootstrap object is public-read. State, commands and artifacts are AES-256-GCM encrypted; single tool arguments/results and raw reasoning text never leave the Host.',
      autoRefresh: 'Status refreshes automatically.',
      allowedOrigin: 'CORS test needs permission for the LAN origin or *.',
    }
    const zh = {
      nav: 'OSS 手机桥',
      heading: 'OSS 手机桥',
      intro: '通过 AES-256-GCM 加密的阿里云 OSS 通道，把本 DSH Web Host 与手机 PWA 连接起来。',
      status: '运行状态',
      running: '运行中',
      stopped: '未运行',
      configured: '已配置',
      notConfigured: '未配置',
      device: '设备',
      lastSync: '最近同步',
      stsExpires: 'STS 到期',
      sessions: '会话数',
      pending: '待处理请求',
      error: '最近错误',
      never: '从未',
      config: 'OSS 配置向导',
      credentialFile: '凭据文件路径',
      oneClickCredential: '一键凭证 JSON',
      oneClickHint: '推荐：在阿里云 Cloud Shell 运行 scripts/aliyun-oneclick.sh，把输出的 JSON 粘贴到这里，再点“保存并生效”。JSON 会自动写入私有凭据文件，并回填 RoleArn / Bucket / Region / Endpoint / Prefix。',
      oneClickPlaceholder: '{ "accessKeyId": "...", "accessKeySecret": "...", "roleArn": "...", "bucket": "...", "endpoint": "...", "region": "cn-shanghai", "prefix": "dsh-oss-mobile" }',
      credentialHint: '文本文件依次包含 RAM AccessKeyId、AccessKeySecret、RoleArn、Bucket、Endpoint（也支持 JSON）。',
      roleArn: 'RoleArn',
      bucket: 'Bucket',
      region: 'Region',
      endpoint: 'Endpoint（可选）',
      endpointHint: '留空时按 Region 推导为 oss-<Region>.aliyuncs.com。',
      prefix: 'Prefix',
      prefixHint: '实际 OSS 前缀为 Prefix/<设备ID>/。',
      pwaPort: 'PWA 端口',
      pwaUrl: 'PWA 地址（可选）',
      pwaUrlHint: '留空时使用本机第一个局域网 IPv4 地址与 PWA 端口。',
      stsDurationHours: 'STS 有效期（小时）',
      stsDurationHint: '默认 12 小时，范围 0.25–12 小时（15 分钟–12 小时），与阿里云 STS/角色 MaxSessionDuration 上限（43200 秒）一致。RAM 角色本身需要把 MaxSessionDuration 调高（一键脚本会设为 43200 秒）。',
      deviceName: '设备名称',
      save: '保存并生效',
      saving: '保存中…',
      test: '测试连接',
      testing: '测试中…',
      refresh: '刷新',
      saved: '已保存并生效。',
      saveFirst: '请先保存修改后的配置，再测试连接。',
      testTitle: '连接测试',
      testOk: '全部步骤通过',
      testFail: '部分步骤失败',
      pairing: '手机配对',
      pairingHint: '先在电脑上启动手机 PWA 页面，再用手机扫码或打开配对链接。',
      launch: 'PWA 启动命令',
      launchHint: '在电脑上运行。手机必须能访问上面的局域网地址。',
      pairLink: '配对链接',
      pwaAddress: '手机页面地址',
      copy: '复制',
      copyPair: '复制配对链接',
      copied: '已复制',
      rotate: '重新生成配对密钥',
      rotateHint: '重新生成后，旧手机需要重新配对。',
      rotateConfirm: '重新生成配对密钥？已配对的手机将无法继续使用，直到重新配对。',
      qrAlt: '配对二维码',
      noQr: '填写 Bucket、Region/Endpoint 与凭据后才会生成配对码。',
      security: '仅加密的 bootstrap 对象为 public-read。状态、命令和产物均使用 AES-256-GCM 加密；单次工具参数/结果与思考原文不会离开电脑。',
      autoRefresh: '状态会自动刷新。',
      allowedOrigin: 'CORS 测试需要允许局域网来源或 *。',
    }

    function tr(t, key) {
      return typeof t === 'function' ? t(key) : key
    }

    async function requestJson(path, options) {
      const response = await fetch(API + path, {
        credentials: 'same-origin',
        headers: { accept: 'application/json', ...(options && options.body ? { 'content-type': 'application/json' } : {}) },
        ...options,
      })
      let data = null
      try { data = await response.json() } catch { data = null }
      if (!response.ok) throw new Error((data && data.error) || `HTTP ${response.status}`)
      return data
    }

    function fmtTime(value) {
      if (!value) return null
      const date = typeof value === 'number' ? new Date(value) : new Date(value)
      if (Number.isNaN(date.getTime())) return String(value)
      return date.toLocaleString()
    }

    const S = {
      page: { display: 'flex', flexDirection: 'column', gap: '18px', padding: '4px 2px 32px', color: 'var(--dsw-alias-label-primary)', maxWidth: '860px' },
      h1: { margin: '0', fontSize: '20px', fontWeight: 600 },
      intro: { margin: '6px 0 0', fontSize: '13px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)' },
      card: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '12px', background: 'var(--dsw-alias-bg-layer-1)', padding: '16px' },
      cardTitle: { margin: '0 0 12px', fontSize: '15px', fontWeight: 600 },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px' },
      field: { display: 'flex', flexDirection: 'column', gap: '5px', minWidth: 0 },
      label: { fontSize: '12px', fontWeight: 500, color: 'var(--dsw-alias-label-secondary)' },
      hint: { fontSize: '11px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' },
      input: {
        font: 'inherit', fontSize: '13px', padding: '8px 10px', borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)', outline: 'none', width: '100%', boxSizing: 'border-box',
      },
      row: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' },
      button: {
        font: 'inherit', fontSize: '13px', padding: '7px 13px', borderRadius: '8px', cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent', color: 'var(--dsw-alias-label-primary)',
      },
      primary: {
        font: 'inherit', fontSize: '13px', padding: '7px 13px', borderRadius: '8px', cursor: 'pointer',
        border: '1px solid var(--dsw-alias-brand-primary)', background: 'var(--dsw-alias-brand-primary)', color: '#fff', fontWeight: 600,
      },
      chip: {
        display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', padding: '3px 9px',
        borderRadius: '999px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)',
      },
      kv: { display: 'grid', gridTemplateColumns: '128px minmax(0, 1fr)', gap: '6px 12px', fontSize: '12.5px', lineHeight: 1.5 },
      k: { color: 'var(--dsw-alias-label-secondary)' },
      v: { wordBreak: 'break-all' },
      code: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '12px',
        padding: '9px 11px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)', wordBreak: 'break-all', userSelect: 'all',
      },
      ok: { color: 'var(--dsw-alias-state-success-primary)' },
      bad: { color: 'var(--dsw-alias-state-error-primary)' },
      warn: { color: 'var(--dsw-alias-state-warn-primary)' },
      errorBox: {
        border: '1px solid var(--dsw-alias-state-error-primary)', borderRadius: '8px', padding: '9px 11px',
        fontSize: '12.5px', color: 'var(--dsw-alias-state-error-primary)', wordBreak: 'break-all',
      },
      qrBox: {
        background: '#fff', borderRadius: '10px', padding: '8px', width: '216px', height: '216px',
        display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--dsw-alias-border-l1)',
      },
      pairing: { display: 'flex', flexWrap: 'wrap', gap: '18px', alignItems: 'flex-start' },
      statusValue: { fontSize: '12.5px' },
    }

    function Field({ label, hint, id, children, style }) {
      return h('div', { style: { ...S.field, ...(style || {}) } },
        h('label', { style: S.label, htmlFor: id }, label),
        children,
        hint ? h('div', { style: S.hint }, hint) : null,
      )
    }

    function StatusCard({ t, status, onRefresh, busy }) {
      const runtimeBadge = status.running
        ? h('span', { style: { ...S.chip, ...S.ok } }, '● ' + tr(t, 'running'))
        : h('span', { style: { ...S.chip, ...(status.configured ? S.warn : S.bad) } }, '● ' + tr(t, 'stopped'))
      const configuredBadge = h('span', { style: S.chip }, (status.configured ? '✓ ' : '✗ ') + tr(t, status.configured ? 'configured' : 'notConfigured'))
      return h('div', { style: S.card },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', marginBottom: '12px' } },
          h('h2', { style: S.cardTitle }, tr(t, 'status')),
          h('div', { style: S.row }, runtimeBadge, configuredBadge,
            h('button', { type: 'button', style: S.button, disabled: Boolean(busy), onClick: onRefresh }, busy ? '…' : tr(t, 'refresh'))),
        ),
        h('div', { style: S.kv },
          h('div', { style: S.k }, tr(t, 'device')),
          h('div', { style: S.v }, `${status.device?.name || ''} (${status.device?.id || ''})`),
          h('div', { style: S.k }, tr(t, 'lastSync')),
          h('div', { style: S.v }, fmtTime(status.lastSyncAt) || tr(t, 'never')),
          h('div', { style: S.k }, tr(t, 'stsExpires')),
          h('div', { style: S.v }, fmtTime(status.stsExpiresAt) || tr(t, 'never')),
          h('div', { style: S.k }, tr(t, 'sessions')),
          h('div', { style: S.v }, String(status.sessionCount || 0)),
          h('div', { style: S.k }, tr(t, 'pending')),
          h('div', { style: S.v }, String((status.pending || []).length)),
          status.lastError ? h('div', { style: S.k }, tr(t, 'error')) : null,
          status.lastError ? h('div', { style: { ...S.v, ...S.bad } }, status.lastError) : null,
        ),
        h('div', { style: { ...S.hint, marginTop: '10px' } }, tr(t, 'autoRefresh')),
      )
    }

    function TestResults({ t, result }) {
      if (!result) return null
      return h('div', { style: { ...S.card, marginTop: '12px' } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '10px', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap' } },
          h('h3', { style: { ...S.cardTitle, margin: 0 } }, tr(t, 'testTitle')),
          h('span', { style: result.ok ? S.ok : S.bad, fontSize: '13px' }, result.ok ? '✓ ' + tr(t, 'testOk') : '✗ ' + tr(t, 'testFail')),
        ),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
          ...(result.steps || []).map((step, index) => h('div', { key: step.id + index, style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
            h('div', { style: { fontSize: '12.5px', display: 'flex', gap: '8px', alignItems: 'baseline', flexWrap: 'wrap' } },
              h('span', { style: step.ok ? S.ok : S.bad }, step.ok ? '✓' : '✗'),
              h('strong', { style: { fontWeight: 500 } }, step.label),
              h('span', { style: { ...S.hint } }, `${step.ms ?? 0} ms`),
            ),
            h('div', { style: { ...S.hint, paddingLeft: '18px', wordBreak: 'break-all' } }, step.detail || ''),
          )),
        ),
      )
    }

    function PairingCard({ t, status, onRotate, onCopy, copied, busy }) {
      return h('div', { style: S.card },
        h('h2', { style: S.cardTitle }, tr(t, 'pairing')),
        h('div', { style: { ...S.hint, marginBottom: '12px' } }, tr(t, 'pairingHint')),
        status.qrSvg
          ? h('div', { style: S.pairing },
              h('div', { style: S.qrBox },
                h('img', {
                  alt: tr(t, 'qrAlt'), width: 200, height: 200, style: { width: '200px', height: '200px' },
                  src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(status.qrSvg),
                })),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', flex: '1 1 320px', minWidth: '260px' } },
                h('div', { style: S.label }, tr(t, 'launch')),
                h('div', { style: S.code }, status.pwaCommand || 'npx dsh-oss-mobile --port 4173'),
                h('div', { style: S.hint }, tr(t, 'launchHint')),
                h('div', { style: S.label }, tr(t, 'pwaAddress')),
                h('div', { style: S.code }, status.pwaUrl || '—'),
                h('div', { style: S.label }, tr(t, 'pairLink')),
                h('div', { style: S.code }, status.pairUrl || '—'),
                h('div', { style: S.row },
                  h('button', { type: 'button', style: S.button, disabled: !status.pairUrl, onClick: onCopy }, copied ? tr(t, 'copied') : tr(t, 'copyPair')),
                  h('button', { type: 'button', style: S.button, disabled: Boolean(busy), onClick: onRotate }, tr(t, 'rotate')),
                ),
                h('div', { style: S.hint }, tr(t, 'rotateHint')),
              ))
          : h('div', { style: S.warn, fontSize: '12.5px' }, tr(t, 'noQr')),
        h('div', { style: { ...S.hint, marginTop: '12px', lineHeight: 1.6 } }, tr(t, 'security')),
      )
    }

    function ConfigCard({ t, form, setForm, dirty, setDirty, status, onSave, onTest, busy, testBusy, notice }) {
      const update = (key) => (event) => {
        setForm(prev => ({ ...prev, [key]: event.target.value }))
        setDirty(true)
      }
      const input = (key, type) => h('input', {
        id: `oss-input-${key}`,
        style: S.input, type: type || 'text', value: form[key] ?? '', onChange: update(key),
        autoComplete: 'off', spellCheck: false,
      })
      return h('div', { style: S.card },
        h('h2', { style: S.cardTitle }, tr(t, 'config')),
        h('div', { style: S.grid },
          h(Field, {
            id: 'oss-input-credentialJson', label: tr(t, 'oneClickCredential'), hint: tr(t, 'oneClickHint'),
            style: { gridColumn: '1 / -1' },
          }, h('textarea', {
            id: 'oss-input-credentialJson',
            style: { ...S.input, minHeight: '92px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', resize: 'vertical' },
            value: form.credentialJson ?? '', onChange: update('credentialJson'),
            placeholder: tr(t, 'oneClickPlaceholder'), spellCheck: false, autoComplete: 'off',
          })),
          h(Field, { id: 'oss-input-credentialFile', label: tr(t, 'credentialFile'), hint: tr(t, 'credentialHint') }, input('credentialFile')),
          h(Field, { id: 'oss-input-roleArn', label: tr(t, 'roleArn') }, input('roleArn')),
          h(Field, { id: 'oss-input-bucket', label: tr(t, 'bucket') }, input('bucket')),
          h(Field, { id: 'oss-input-region', label: tr(t, 'region') }, input('region')),
          h(Field, { id: 'oss-input-endpoint', label: tr(t, 'endpoint'), hint: tr(t, 'endpointHint') }, input('endpoint')),
          h(Field, { id: 'oss-input-prefix', label: tr(t, 'prefix'), hint: tr(t, 'prefixHint') }, input('prefix')),
          h(Field, { id: 'oss-input-pwaPort', label: tr(t, 'pwaPort') }, input('pwaPort', 'number')),
          h(Field, { id: 'oss-input-pwaUrl', label: tr(t, 'pwaUrl'), hint: tr(t, 'pwaUrlHint') }, input('pwaUrl')),
          h(Field, { id: 'oss-input-stsDurationHours', label: tr(t, 'stsDurationHours'), hint: tr(t, 'stsDurationHint') }, input('stsDurationHours', 'number')),
          h(Field, { id: 'oss-input-deviceName', label: tr(t, 'deviceName') }, input('deviceName')),
        ),
        h('div', { style: { ...S.row, marginTop: '14px' } },
          h('button', { type: 'button', style: S.primary, disabled: Boolean(busy), onClick: onSave }, busy ? tr(t, 'saving') : tr(t, 'save')),
          h('button', {
            type: 'button', style: S.button, disabled: Boolean(testBusy) || Boolean(dirty),
            title: dirty ? tr(t, 'saveFirst') : undefined, onClick: onTest,
          }, testBusy ? tr(t, 'testing') : tr(t, 'test')),
          dirty ? h('span', { style: { ...S.hint, ...S.warn } }, '●') : null,
          notice ? h('span', { style: { ...S.ok, fontSize: '12.5px' } }, '✓ ' + notice) : null,
        ),
        h(TestResults, { t, result: status.lastTest }),
      )
    }

    function SettingsPage({ t }) {
      const [status, setStatus] = useState(null)
      const [form, setForm] = useState({})
      const [dirty, setDirty] = useState(false)
      const [busy, setBusy] = useState(false)
      const [testBusy, setTestBusy] = useState(false)
      const [error, setError] = useState('')
      const [copied, setCopied] = useState(false)
      const [notice, setNotice] = useState('')
      const alive = useRef(true)
      const dirtyRef = useRef(false)
      dirtyRef.current = dirty

      const applyStatus = useCallback((next, updateForm) => {
        if (!next || typeof next !== 'object') return
        setStatus(next)
        if (updateForm) {
          setForm(prev => ({
            credentialJson: '',
            credentialFile: next.form?.credentialFile ?? prev.credentialFile ?? '',
            roleArn: next.form?.roleArn ?? prev.roleArn ?? '',
            bucket: next.form?.bucket ?? prev.bucket ?? '',
            region: next.form?.region ?? prev.region ?? '',
            endpoint: next.form?.endpoint ?? prev.endpoint ?? '',
            prefix: next.form?.prefix ?? prev.prefix ?? '',
            pwaPort: String(next.form?.pwaPort ?? prev.pwaPort ?? 4173),
            pwaUrl: next.form?.pwaUrl ?? prev.pwaUrl ?? '',
            stsDurationHours: String(next.form?.stsDurationHours ?? prev.stsDurationHours ?? 12),
            deviceName: next.device?.name ?? prev.deviceName ?? '',
          }))
          setDirty(false)
        }
      }, [])

      const refresh = useCallback(async (updateForm) => {
        try {
          const next = await requestJson('/status')
          if (!alive.current) return
          applyStatus(next, updateForm === true)
          setError('')
        } catch (err) {
          if (alive.current) setError(err.message || String(err))
        }
      }, [applyStatus])

      useEffect(() => {
        alive.current = true
        void refresh(true)
        const timer = setInterval(() => {
          if (document.visibilityState === 'hidden') return
          void refresh(false)
        }, 4000)
        return () => { alive.current = false; clearInterval(timer) }
      }, [refresh])

      const save = async () => {
        setBusy(true)
        setNotice('')
        setError('')
        try {
          const next = await requestJson('/config', {
            method: 'POST',
            body: JSON.stringify({ ...form, pwaPort: Number(form.pwaPort) || 4173 }),
          })
          if (!alive.current) return
          applyStatus(next, true)
          setNotice(tr(t, 'saved'))
        } catch (err) {
          if (alive.current) setError(err.message || String(err))
        } finally {
          if (alive.current) setBusy(false)
        }
      }

      const test = async () => {
        setTestBusy(true)
        setError('')
        try {
          const result = await requestJson('/test', { method: 'POST', body: '{}' })
          if (!alive.current) return
          setStatus(prev => ({ ...(prev || {}), lastTest: result }))
        } catch (err) {
          if (alive.current) setError(err.message || String(err))
        } finally {
          if (alive.current) setTestBusy(false)
        }
      }

      const rotate = async () => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(tr(t, 'rotateConfirm'))) return
        setBusy(true)
        setError('')
        try {
          const next = await requestJson('/rotate', { method: 'POST', body: '{}' })
          if (!alive.current) return
          applyStatus(next, false)
        } catch (err) {
          if (alive.current) setError(err.message || String(err))
        } finally {
          if (alive.current) setBusy(false)
        }
      }

      const copy = async () => {
        try {
          await navigator.clipboard.writeText(status?.pairUrl || '')
          if (!alive.current) return
          setCopied(true)
          setTimeout(() => { if (alive.current) setCopied(false) }, 1800)
        } catch {
          setError('Clipboard unavailable')
        }
      }

      return h('div', { style: S.page },
        h('div', null,
          h('h1', { style: S.h1 }, tr(t, 'heading')),
          h('p', { style: S.intro }, tr(t, 'intro')),
        ),
        error ? h('div', { style: S.errorBox }, error) : null,
        !status
          ? h('div', { style: { ...S.hint, padding: '20px 0' } }, '…')
          : h(React.Fragment, null,
              h(StatusCard, { t, status, onRefresh: () => refresh(false), busy }),
              h(PairingCard, { t, status, onRotate: rotate, onCopy: copy, copied, busy }),
              h(ConfigCard, {
                t, form, setForm, dirty, setDirty, status,
                onSave: save, onTest: test, busy, testBusy, notice,
              }),
              (status.pending || []).length > 0
                ? h('div', { style: { ...S.hint } }, `${tr(t, 'pending')}: ${status.pending.length}`)
                : null,
            ),
      )
    }

    return {
      inject: ['slots', 'locale', 'uiSession'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-oss-mobile: locale dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'oss-mobile',
          order: 30,
          label: () => t('nav'),
          locale: NS,
        }, SettingsPage))

        // Settle the PC pending approval/question card when the phone answered first.
        ctx.effect(() => {
          let stopped = false
          let timer = null
          let since = 0
          let polling = false
          const settle = async () => {
            if (stopped || polling) return
            const pending = ctx.uiSession.pendingInteractions.getSnapshot()
            if (!pending || pending.size === 0) return
            polling = true
            try {
              const response = await fetch(`${API}/resolutions?since=${since}`, {
                credentials: 'same-origin', headers: { accept: 'application/json' },
              })
              if (!response.ok) return
              const data = await response.json()
              if (stopped || !data) return
              if (typeof data.nextSeq === 'number') since = Math.max(since, data.nextSeq)
              for (const item of data.items || []) {
                const interaction = ctx.uiSession.pendingInteractions.getSnapshot().get(item.sessionId)
                if (!interaction) continue
                try {
                  if (item.kind === 'approval') {
                    if (interaction.kind !== 'approval') continue
                    if (item.callId !== undefined && interaction.callId !== undefined && item.callId !== interaction.callId) continue
                    if (item.toolName && interaction.toolName && item.toolName !== interaction.toolName) continue
                    if (item.outcome === 'allowed-once') await interaction.answer('allowed-once')
                    else if (item.outcome === 'rejected') await interaction.answer('rejected')
                  } else if (item.kind === 'question') {
                    if (interaction.kind !== 'question' && interaction.kind !== 'plan-review') continue
                    if (item.callId !== undefined && interaction.callId !== undefined && item.callId !== interaction.callId) continue
                    if (item.callId === undefined || interaction.callId === undefined) {
                      const ids = (interaction.questions || []).map(question => question.id).join(',')
                      if (Array.isArray(item.questionIds) && ids !== item.questionIds.join(',')) continue
                    }
                    if (typeof interaction.answer !== 'function') continue
                    await interaction.answer(item.answer)
                  }
                } catch {
                  // The local UI already settled or the interaction was detached; nothing to clear.
                }
              }
            } catch {
              // Route absent before the Host plugin loads or a transient network failure.
            } finally {
              polling = false
            }
          }
          const ensureTimer = () => {
            const size = ctx.uiSession.pendingInteractions.getSnapshot().size
            if (size > 0) {
              if (timer === null) {
                timer = setInterval(() => { if (!stopped) void settle() }, 700)
                void settle()
              }
            } else if (timer !== null) {
              clearInterval(timer)
              timer = null
            }
          }
          const unsubscribe = ctx.uiSession.pendingInteractions.subscribe(ensureTimer)
          ctx.on('connection/reset', () => { since = 0; ensureTimer() })
          ensureTimer()
          return () => {
            stopped = true
            unsubscribe()
            if (timer !== null) clearInterval(timer)
          }
        }, 'dsh-oss-mobile: phone resolution sync')
      },
    }
  },
})
