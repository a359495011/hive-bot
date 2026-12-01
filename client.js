window.__ModuleLoader__.load({
  id: '@local/hive-bot',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const REFRESH_MS = 5000

    const dot = status => {
      const color = status === 'running' ? '#3ddc84'
        : status === 'idle' ? '#8a8f98'
          : status === 'offline' ? '#c0504d'
            : '#5a5f66'
      return h('span', {
        style: {
          display: 'inline-block', width: 8, height: 8, borderRadius: '50%',
          background: color, marginRight: 8,
        },
      })
    }

    const row = (label, value, tone) => h('div', {
      key: label,
      style: {
        flex: '1 1 30%', minWidth: 72, padding: '6px 8px', borderRadius: 6,
        background: 'rgba(127,127,127,0.1)', textAlign: 'center',
      },
    }, [
      h('div', { key: 'v', style: { fontSize: 16, fontWeight: 700, color: tone } }, String(value)),
      h('div', { key: 'l', style: { fontSize: 11, opacity: 0.7 } }, label),
    ])

    function HivePanel() {
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        let alive = true
        let timer

        const load = async () => {
          try {
            const res = await fetch('/hive/status', { headers: { accept: 'application/json' } })
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            const json = await res.json()
            if (alive) { setData(json); setError('') }
          } catch (err) {
            if (alive) setError(String(err && err.message ? err.message : err))
          }
          if (alive) timer = setTimeout(load, REFRESH_MS)
        }

        load()
        return () => { alive = false; if (timer) clearTimeout(timer) }
      }, [])

      const header = h('div', {
        key: 'h',
        style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 10 },
      }, [
        h('div', { key: 't', style: { fontWeight: 700, fontSize: 15 } }, 'Hive · 蜂巢'),
        h('div', { key: 'ts', style: { fontSize: 11, opacity: 0.5 } },
          data === null ? '加载中…' : new Date(data.ts).toLocaleTimeString('zh-CN')),
      ])

      if (error !== '') {
        return h('div', { style: { padding: 12, fontSize: 13 } }, [
          header,
          h('div', { style: { color: '#c0504d' } }, `状态接口不可用：${error}`),
          h('div', { style: { opacity: 0.6, marginTop: 6, fontSize: 12 } },
            '面板数据来自 GET /hive/status；若宿主未注册该路由，请用工具查看状态。'),
        ])
      }

      if (data === null) return h('div', { style: { padding: 12, fontSize: 13, opacity: 0.7 } }, '加载中…')

      const counts = data.counts || {}
      const alertBar = (data.alerts || []).length === 0 ? null : h('div', {
        key: 'alerts',
        style: {
          marginBottom: 10, padding: '6px 10px', borderRadius: 6,
          background: 'rgba(192,80,77,0.15)', color: '#e08a87', fontSize: 12,
        },
      }, [
        h('div', { key: 'a', style: { fontWeight: 600, marginBottom: 4 } }, `告警 ${data.alerts.length} 条`),
        ...(data.alerts || []).slice(-3).map((item, index) =>
          h('div', { key: index, style: { opacity: 0.85 } }, `· ${item.kind}: ${item.detail}`)),
      ])

      const botList = (data.bots || []).map(bot => h('div', {
        key: bot.name,
        style: { display: 'flex', alignItems: 'center', padding: '5px 2px', fontSize: 13 },
      }, [
        dot(bot.status),
        h('span', { key: 'n', style: { flex: 1 } }, bot.name),
        h('span', { key: 'p', style: { opacity: 0.6, fontSize: 12 } },
          `${bot.status}${bot.pending > 0 ? ` · 待投 ${bot.pending}` : ''}${bot.inflight > 0 ? ' · 运行中' : ''}`),
      ]))

      return h('div', { style: { padding: 12, fontSize: 13 } }, [
        header,
        alertBar,
        h('div', {
          key: 'sum',
          style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 },
        }, [
          row('待投', counts.pending ?? 0),
          row('运行', counts.inflight ?? 0),
          row('失败', counts.failed ?? 0, (counts.failed ?? 0) > 0 ? '#c0504d' : undefined),
          row('孤儿', counts.orphan ?? 0, (counts.orphan ?? 0) > 0 ? '#c9a227' : undefined),
          row('已完成', counts.settled ?? 0),
          row('已丢弃', counts.discarded ?? 0),
        ]),
        h('div', { key: 'bl', style: { fontWeight: 600, marginBottom: 4 } }, `Bot 团队（${(data.bots || []).length}）`),
        ...(botList.length === 0 ? [h('div', { key: 'empty', style: { opacity: 0.6 } }, '还没有 Bot，用 hive_bot_create 建一个')] : botList),
      ])
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: 'hive',
          order: 120,
        }, () => h(HivePanel, {})))
      },
    }
  },
})
