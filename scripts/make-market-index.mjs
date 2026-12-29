#!/usr/bin/env node
// Generate the format-1 DSH plugin index for this repository.
// Usage: node scripts/make-market-index.mjs
// Optional environment:
//   MARKET_COMMIT=<sha-or-ref>          commit to pin the Git install source to (default: HEAD)
//   MARKET_PUBLISH_TIMESTAMP=<unix-sec> publish time to record (default: now)

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packageDir = join(root, 'dsh-oss-mobile')
const repositoryUrl = 'https://github.com/nihongye/dsh-oss-mobile'
const packagePath = 'dsh-oss-mobile'
const outputPath = join(root, 'market', 'index.json')

const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
const dshRange = pkg.engines?.dsh
if (typeof pkg.name !== 'string' || typeof pkg.version !== 'string' || typeof dshRange !== 'string') {
  throw new Error('dsh-oss-mobile/package.json must define name, version and engines.dsh')
}
if (pkg.private === true) {
  throw new Error('dsh-oss-mobile/package.json is private; set "private": false before publishing an index')
}

const requestedRef = process.env.MARKET_COMMIT || 'HEAD'
const commit = execFileSync('git', ['rev-parse', `${requestedRef}^{commit}`], {
  cwd: root,
  encoding: 'utf8',
}).trim()
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`Not a full commit SHA: ${commit}`)

const rawTimestamp = process.env.MARKET_PUBLISH_TIMESTAMP
const publishTimestamp = rawTimestamp === undefined ? Math.floor(Date.now() / 1000) : Number(rawTimestamp)
if (!Number.isInteger(publishTimestamp) || publishTimestamp < 0) {
  throw new Error('MARKET_PUBLISH_TIMESTAMP must be a non-negative Unix timestamp in seconds')
}

const iconBytes = readFileSync(join(packageDir, 'icon.svg'))
if (iconBytes.length > 32 * 1024) throw new Error('icon.svg exceeds the 32 KiB inline icon limit')
const icon = `data:image/svg+xml;base64,${iconBytes.toString('base64')}`

const index = {
  format: 1,
  title: {
    en: 'DSH OSS Mobile plugin index',
    zh: 'DSH OSS Mobile 插件索引',
  },
  description: {
    en: 'Encrypted Aliyun OSS bridge from the DSH Web Host to the DSH OSS Mobile Android app.',
    zh: '通过加密的阿里云 OSS 通道连接 DSH Web Host 与 DSH OSS Mobile 安卓 App。',
  },
  metadata: {
    categories: {
      integration: { title: { en: 'Integrations', zh: '集成' } },
    },
    labels: {},
    sortKeys: {},
  },
  plugins: [
    {
      name: pkg.name,
      title: {
        en: 'DSH OSS Mobile',
        zh: 'DSH OSS Mobile（OSS 手机桥）',
      },
      description: {
        en: 'Bridge DSH Web Host sessions to the DSH OSS Mobile Android app through an end-to-end encrypted Aliyun OSS channel. Includes the OSS 手机桥 settings page, pairing link/QR, approvals and questions, file uploads, artifact preview/download, and configurable STS validity.',
        zh: '通过端到端加密的阿里云 OSS 通道，把 DSH Web Host 会话桥接到 DSH OSS Mobile 安卓 App。包含 OSS 手机桥设置页、配对链接/二维码、审批与问答、文件上传、产物预览/下载以及可配置的 STS 有效期。',
      },
      icon,
      author: 'nihongye',
      homepage: repositoryUrl,
      repository: { url: repositoryUrl, directory: packagePath },
      metadata: {
        category: 'integration',
        keywords: ['dsh', 'android', 'aliyun', 'oss', 'mobile', 'encryption', 'bridge'],
        labels: [],
        sortKeys: {},
      },
      versions: [
        {
          version: pkg.version,
          publishTimestamp,
          source: {
            type: 'git',
            url: repositoryUrl,
            commit,
            path: packagePath,
          },
          engines: { dsh: dshRange },
        },
      ],
    },
  ],
}

mkdirSync(dirname(outputPath), { recursive: true })
writeFileSync(outputPath, `${JSON.stringify(index, null, 2)}\n`)
console.log(`Wrote ${outputPath}`)
console.log(`plugin=${pkg.name} version=${pkg.version} commit=${commit} engines.dsh=${dshRange}`)
