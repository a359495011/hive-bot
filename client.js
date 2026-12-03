window.__ModuleLoader__.load({
  id: '@local/hive-bot',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const CSS = `
      .hy-root { display:flex; flex-direction:column; height:100%; min-height:0; box-sizing:border-box;
        background: radial-gradient(1200px 600px at 50% -10%, #fff7ec 0%, #f6f7f9 55%, #f3f4f6 100%);
        color: var(--dsw-alias-text-primary,#1f2329); font-family:inherit; }
      .hy-root * { box-sizing:border-box; }
      .hy-top { display:flex; align-items:center; justify-content:space-between; padding:16px 24px 10px; }
      .hy-brand { display:flex; align-items:center; gap:11px; }
      .hy-logo { width:38px; height:38px; border-radius:11px; display:flex; align-items:center; justify-content:center;
        background:linear-gradient(135deg,#ffb84d,#ff8a00); color:#fff; font-size:20px; box-shadow:0 6px 16px rgba(255,138,0,.22); }
      .hy-brand h1 { margin:0; font-size:16px; font-weight:700; letter-spacing:.2px; }
      .hy-brand p { margin:3px 0 0; font-size:11px; color:var(--dsw-alias-text-secondary,#6b7280); }
      .hy-status { font-size:11px; color:var(--dsw-alias-text-secondary,#6b7280); display:flex; align-items:center; gap:6px; }
      .hy-dot { width:7px; height:7px; border-radius:50%; background:#22c55e; }
      .hy-main { flex:1; min-height:0; display:flex; flex-direction:column; align-items:center; padding:8px 20px 8px; }
      .hy-card { width:min(820px,100%); flex:1; min-height:0; display:flex; flex-direction:column;
        background:rgba(255,255,255,.94); border:1px solid var(--dsw-alias-border-primary,#e8eaee);
        border-radius:18px; box-shadow:0 18px 50px rgba(31,35,41,.08); overflow:hidden; }
      .hy-card-head { display:flex; align-items:center; gap:12px; padding:14px 18px; border-bottom:1px solid #f0f1f3; }
      .hy-avatar { width:36px; height:36px; border-radius:50%; display:flex; align-items:center; justify-content:center;
        background:linear-gradient(135deg,#fff1d9,#ffd9a3); font-size:18px; }
      .hy-card-head h2 { margin:0; font-size:14px; font-weight:700; }
      .hy-card-head p { margin:3px 0 0; font-size:11px; color:var(--dsw-alias-text-secondary,#6b7280); }
      .hy-chat { flex:1; min-height:0; overflow:auto; padding:16px 18px; display:flex; flex-direction:column; gap:11px; }
      .hy-msg { max-width:86%; font-size:13px; line-height:1.65; white-space:pre-wrap; word-break:break-word; }
      .hy-msg.bot { align-self:flex-start; background:#f5f6f8; color:#1f2329; border-radius:12px 12px 12px 4px; padding:10px 13px; }
      .hy-msg.user { align-self:flex-end; background:#ff8a00; color:#fff; border-radius:12px 12px 4px 12px; padding:10px 13px; }
      .hy-msg.thinking { align-self:flex-start; color:#6b7280; font-size:12px; padding:6px 4px; }
      .hy-welcome { text-align:center; padding:22px 14px 8px; }
      .hy-welcome .big { width:50px; height:50px; margin:0 auto 11px; border-radius:15px; display:flex; align-items:center; justify-content:center;
        background:linear-gradient(135deg,#ffb84d,#ff8a00); color:#fff; font-size:25px; box-shadow:0 10px 24px rgba(255,138,0,.25); }
      .hy-welcome h2 { margin:0 0 6px; font-size:17px; }
      .hy-welcome p { margin:0 auto; max-width:520px; font-size:12px; line-height:1.7; color:var(--dsw-alias-text-secondary,#6b7280); }
      .hy-chips { display:flex; flex-wrap:wrap; gap:8px; justify-content:center; margin-top:14px; }
      .hy-chip { border:1px solid #ffd9a3; background:#fff8ee; color:#b45309; font-size:12px; padding:7px 11px; border-radius:999px; cursor:pointer; }
      .hy-chip:hover { background:#fff1d9; }
      .hy-input { border-top:1px solid #f0f1f3; padding:11px 14px; display:flex; gap:9px; align-items:flex-end; background:#fff; }
      .hy-input textarea { flex:1; min-height:40px; max-height:110px; resize:none; border:1px solid #e3e6ea; border-radius:11px;
        padding:9px 11px; font-size:13px; font-family:inherit; outline:none; line-height:1.5; color:inherit; background:#fff; }
      .hy-input textarea:focus { border-color:#ff9a2e; box-shadow:0 0 0 3px rgba(255,154,46,.13); }
      .hy-send { height:40px; padding:0 17px; border:0; border-radius:11px; background:linear-gradient(135deg,#ffb84d,#ff8a00);
        color:#fff; font-size:13px; font-weight:600; cursor:pointer; white-space:nowrap; }
      .hy-send:disabled { background:#e5e7eb; color:#9ca3af; cursor:not-allowed; }
      .hy-foot { display:flex; justify-content:center; gap:16px; padding:8px 0 12px; font-size:11px; color:#9ca3af; }
      .hy-error { margin:0 18px 9px; padding:8px 12px; border-radius:9px; background:rgba(192,80,77,.08); color:#b91c1c; font-size:12px; }
      .hq-stats { display:flex; gap:8px; padding:2px 24px 10px; flex-wrap:wrap; }
      .hq-stat { background:#fff; border:1px solid #e8eaee; border-radius:11px; padding:8px 14px; min-width:92px; }
      .hq-stat b { display:block; font-size:17px; line-height:1.1; }
      .hq-stat span { font-size:10px; color:#6b7280; }
      .hq-body { flex:1; min-height:0; display:grid; grid-template-columns:230px minmax(380px,1fr) 270px; gap:11px; padding:0 20px 14px; }
      .hq-panel { background:#fff; border:1px solid #e8eaee; border-radius:14px; min-height:0; display:flex; flex-direction:column; overflow:hidden; }
      .hq-panel-head { padding:10px 13px; border-bottom:1px solid #f0f1f3; font-size:12px; font-weight:700; display:flex; justify-content:space-between; }
      .hq-panel-head span { font-weight:400; color:#9ca3af; }
      .hq-list { overflow:auto; padding:6px 8px; }
      .hq-row { display:flex; align-items:center; gap:7px; padding:5px 5px; border-radius:7px; font-size:12px; }
      .hq-row:hover { background:#f7f8fa; }
      .hq-row .n { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .hq-row .s { font-size:10px; color:#9ca3af; }
      .hq-sdot { width:6px; height:6px; border-radius:50%; background:#9ca3af; flex:0 0 6px; }
      .hq-sdot.run { background:#22c55e; }
      .hq-sdot.cold { background:#c9a227; }
      .hq-sdot.offline { background:#c0504d; }
      .hq-group { display:flex; justify-content:space-between; padding:5px 7px; font-size:12px; color:#4b5563; }
      .hq-chatwrap { min-height:0; display:flex; }
      .hq-chatwrap .hy-card { width:100%; box-shadow:none; border-radius:14px; }
      .hq-sched { padding:8px 10px; overflow:auto; }
      .hq-qrow { display:flex; justify-content:space-between; font-size:12px; padding:5px 4px; border-bottom:1px dashed #f0f1f3; }
      .hq-qrow b { font-weight:600; }
      .hq-qrow.bad b { color:#b91c1c; }
      .hq-flow { padding:7px 5px; border-bottom:1px dashed #f0f1f3; font-size:11px; }
      .hq-flow .t { display:flex; justify-content:space-between; gap:6px; }
      .hq-flow .t b { font-size:11px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .hq-flow .m { color:#9ca3af; margin-top:3px; }
      .hq-alert { margin:8px 10px; padding:8px 10px; border-radius:8px; background:rgba(192,80,77,.08); color:#b91c1c; font-size:11px; }
      @media (max-width:1100px) { .hq-body { grid-template-columns:200px minmax(320px,1fr); } .hq-panel.sched { display:none; } }
      @media (max-width:820px) { .hq-body { grid-template-columns:1fr; } .hq-panel.team { display:none; } .hq-stats { padding:2px 14px 8px; } }
      @media (max-width:640px) { .hy-top { padding:12px 14px 8px; } .hy-main { padding:6px 10px; } .hy-chat { padding:12px; } .hy-input { padding:9px; } }
    `

    const BASE_QUICK = [
      { key: 'team', label: '帮我搭一个团队', text: '帮我搭一个团队。先问我：要做什么业务、需要哪些岗位、每个岗位的输入输出是什么。' },
      { key: 'task', label: '帮我拆一个任务', text: '帮我拆一个任务。先问我目标和截止时间，再给我节点、依赖和需要审批的地方。' },
      { key: 'state', label: '底座里现在有什么', text: '现在底座里有什么？只根据当前状态回答，不要编造业务包或客户数据。' },
    ]

    const QUEEN_QUICK = [
      { key: 'state', label: '汇报团队状态', text: '汇报当前团队、群、队列和最近工作流状态；只依据工具读到的真实数据。' },
      { key: 'plan', label: '拆一个获客任务', text: '帮我拆一个获客任务，给我节点、依赖、负责岗位和需要我审批的地方。' },
      { key: 'risk', label: '初审最近一单', text: '看一下最近一单工作流，指出 2 个风险点和下一步建议。' },
    ]

    async function postChat(text) {
      const res = await fetch('/hive/shell/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      })
      const json = await res.json()
      if (json.ok !== true) throw new Error(json.message || '主脑没有返回')
      return json
    }

    function ChatPanel({ title, subtitle, quick, compact }) {
      const [messages, setMessages] = React.useState([])
      const [text, setText] = React.useState('')
      const [sending, setSending] = React.useState(false)
      const [error, setError] = React.useState('')
      const boxRef = React.useRef(null)

      React.useEffect(() => {
        if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight
      }, [messages, sending])

      const send = async raw => {
        const content = String(raw ?? text).trim()
        if (content === '' || sending) return
        setError('')
        setText('')
        setMessages(prev => [...prev, { role: 'user', text: content }])
        setSending(true)
        try {
          const json = await postChat(content)
          setMessages(prev => [...prev, { role: 'bot', text: String(json.reply || '（这一轮没有可见回复）') }])
        } catch (err) {
          setError(String(err && err.message ? err.message : err))
        } finally {
          setSending(false)
        }
      }

      const onKeyDown = event => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          void send()
        }
      }

      return h('section', { className: 'hy-card' }, [
        compact ? null : h('div', { key: 'head', className: 'hy-card-head' }, [
          h('div', { key: 'avatar', className: 'hy-avatar' }, '🧠'),
          h('div', { key: 'who' }, [
            h('h2', { key: 'h' }, title),
            h('p', { key: 'p' }, subtitle),
          ]),
        ]),
        h('div', { key: 'chat', className: 'hy-chat', ref: boxRef }, [
          messages.length === 0 ? h('div', { key: 'welcome', className: 'hy-welcome' }, [
            h('div', { key: 'big', className: 'big' }, '🐝'),
            h('h2', { key: 'h' }, '合衍主脑已就位'),
            h('p', { key: 'p' }, subtitle),
            quick.length === 0 ? null : h('div', { key: 'chips', className: 'hy-chips' }, quick.map(item =>
              h('button', { key: item.key, className: 'hy-chip', type: 'button', onClick: () => void send(item.text) }, item.label))),
          ]) : null,
          ...messages.map((msg, index) => h('div', {
            key: index, className: `hy-msg ${msg.role === 'user' ? 'user' : 'bot'}`,
          }, msg.text)),
          sending ? h('div', { key: 'thinking', className: 'hy-msg thinking' }, '合衍主脑思考中…') : null,
        ]),
        error !== '' ? h('div', { key: 'err', className: 'hy-error' }, error) : null,
        h('div', { key: 'input', className: 'hy-input' }, [
          h('textarea', {
            key: 'ta', value: text, placeholder: '对合衍主脑说一句话…（Enter 发送，Shift+Enter 换行）',
            onChange: event => setText(event.target.value), onKeyDown,
          }),
          h('button', {
            key: 'btn', className: 'hy-send', type: 'button',
            disabled: sending || text.trim() === '', onClick: () => void send(),
          }, sending ? '思考中' : '发送'),
        ]),
      ])
    }

    function BaseShell({ state }) {
      return h('div', { className: 'hy-root' }, [
        h('header', { key: 'top', className: 'hy-top' }, [
          h('div', { key: 'brand', className: 'hy-brand' }, [
            h('img', { key: 'logo', className: 'hy-logo', src: 'data:image/png;base64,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', alt: '合衍 Bot', style: { width: '40px', height: '40px', borderRadius: '10px' } }),
            h('div', { key: 'txt' }, [
              h('h1', { key: 'h' }, '合衍智能 · HiveBot 底座'),
              h('p', { key: 'p' }, '开源工蜂版 · 没有预装业务包，没有客户数据'),
            ]),
          ]),
          h('div', { key: 'status', className: 'hy-status' }, [
            h('span', { key: 'd', className: 'hy-dot' }),
            `底座 ${state.version} · ${state.botCount} 个 Bot`,
          ]),
        ]),
        h('main', { key: 'main', className: 'hy-main' }, [
          h(ChatPanel, {
            key: 'chat', title: '合衍主脑', subtitle: '接指令 · 拆任务 · 组队', quick: BASE_QUICK,
          }),
          h('div', { key: 'foot', className: 'hy-foot' }, [
            h('span', { key: 'a' }, '100% 合衍智能底座'),
            h('span', { key: 'b' }, '业务包由你决定，底座不自带'),
          ]),
        ]),
      ])
    }

    function QueenShell({ state }) {
      const counts = state.counts || {}
      const bots = Array.isArray(state.bots) ? state.bots : []
      const groups = Array.isArray(state.groups) ? state.groups : []
      const flows = Array.isArray(state.workflows) ? state.workflows : []
      const alerts = Array.isArray(state.alerts) ? state.alerts : []

      const stat = (label, value) => h('div', { key: label, className: 'hq-stat' }, [
        h('b', { key: 'v' }, String(value)),
        h('span', { key: 'l' }, label),
      ])

      return h('div', { className: 'hy-root' }, [
        h('header', { key: 'top', className: 'hy-top' }, [
          h('div', { key: 'brand', className: 'hy-brand' }, [
            h('div', { key: 'logo', className: 'hy-logo' }, '🐝'),
            h('div', { key: 'txt' }, [
              h('h1', { key: 'h' }, '合衍 Bot · 调度台'),
              h('p', { key: 'p' }, '主脑 / 团队 / 队列 / 工作流，一处总览'),
            ]),
          ]),
          h('div', { key: 'status', className: 'hy-status' }, [
            h('span', { key: 'd', className: 'hy-dot' }),
            `运行中 · ${state.version}`,
          ]),
        ]),
        h('div', { key: 'stats', className: 'hq-stats' }, [
          stat('Bot', state.botCount),
          stat('群', state.groupCount),
          stat('知识规则', state.knowledgeCount),
          stat('已完成', counts.settled ?? 0),
          stat('运行中', counts.inflight ?? 0),
          stat('失败', counts.failed ?? 0),
          stat('孤儿', counts.orphan ?? 0),
        ]),
        h('div', { key: 'body', className: 'hq-body' }, [
          h('aside', { key: 'team', className: 'hq-panel team' }, [
            h('div', { key: 'h', className: 'hq-panel-head' }, [h('b', { key: 'b' }, '团队'), h('span', { key: 's' }, `${bots.length}`)]),
            h('div', { key: 'list', className: 'hq-list' }, bots.map(bot => h('div', { key: bot.name, className: 'hq-row' }, [
              h('span', { key: 'd', className: `hq-sdot ${String(bot.status || '')}` }),
              h('span', { key: 'n', className: 'n' }, bot.name),
              h('span', { key: 's', className: 's' }, String(bot.status || '')),
            ]))),
            h('div', { key: 'gh', className: 'hq-panel-head' }, [h('b', { key: 'b' }, '群'), h('span', { key: 's' }, `${groups.length}`)]),
            h('div', { key: 'groups', style: { padding: '2px 8px 8px', overflow: 'auto' } }, groups.map(group => h('div', { key: group.name, className: 'hq-group' }, [
              h('span', { key: 'n' }, group.name),
              h('span', { key: 'm' }, `${group.members} 人`),
            ]))),
          ]),
          h('div', { key: 'chat', className: 'hq-chatwrap' }, [
            h(ChatPanel, {
              key: 'c', compact: true, title: '合衍主脑',
              subtitle: `当前主脑：${state.mainBot ? state.mainBot.name : '总管'} · 接指令 / 拆任务 / 初审`,
              quick: QUEEN_QUICK,
            }),
          ]),
          h('aside', { key: 'sched', className: 'hq-panel sched' }, [
            h('div', { key: 'h', className: 'hq-panel-head' }, [h('b', { key: 'b' }, '调度概览'), h('span', { key: 's' }, '实时')]),
            h('div', { key: 'q', className: 'hq-sched' }, [
              h('div', { key: 'p', className: 'hq-qrow' }, [h('span', { key: 'l' }, '待投'), h('b', { key: 'v' }, String(counts.pending ?? 0))]),
              h('div', { key: 'i', className: 'hq-qrow' }, [h('span', { key: 'l' }, '运行中'), h('b', { key: 'v' }, String(counts.inflight ?? 0))]),
              h('div', { key: 'f', className: `hq-qrow ${(counts.failed ?? 0) > 0 ? 'bad' : ''}` }, [h('span', { key: 'l' }, '失败'), h('b', { key: 'v' }, String(counts.failed ?? 0))]),
              h('div', { key: 'o', className: `hq-qrow ${(counts.orphan ?? 0) > 0 ? 'bad' : ''}` }, [h('span', { key: 'l' }, '孤儿'), h('b', { key: 'v' }, String(counts.orphan ?? 0))]),
              h('div', { key: 'd', className: 'hq-qrow' }, [h('span', { key: 'l' }, '已完成'), h('b', { key: 'v' }, String(counts.settled ?? 0))]),
            ]),
            h('div', { key: 'fh', className: 'hq-panel-head' }, [h('b', { key: 'b' }, '最近工作流'), h('span', { key: 's' }, `${flows.length}`)]),
            h('div', { key: 'flows', style: { overflow: 'auto' } }, flows.map(flow => h('div', { key: flow.runId, className: 'hq-flow' }, [
              h('div', { key: 't', className: 't' }, [h('b', { key: 'n' }, flow.name), h('span', { key: 's' }, flow.state)]),
              h('div', { key: 'm', className: 'm' }, `${flow.nodeCount} 节点 · 失败 ${flow.failed}`),
            ]))),
            alerts.length > 0 ? h('div', { key: 'al', className: 'hq-alert' }, `告警 ${alerts.length} 条`) : null,
          ]),
        ]),
      ])
    }

    function HiveIcon() {
      return h('span', {
        style: {
          width: 22, height: 22, borderRadius: 6, display: 'inline-flex', alignItems: 'center',
          justifyContent: 'center', background: 'linear-gradient(135deg,#ffb84d,#ff8a00)', fontSize: 13,
        },
      }, '🐝')
    }

    function App() {
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        let alive = true
        const load = async () => {
          try {
            const res = await fetch('/hive/shell/state', { headers: { accept: 'application/json' } })
            const json = await res.json()
            if (!alive) return
            if (json.ok !== true) throw new Error(json.message || '状态不可用')
            setState(json)
            setError('')
          } catch (err) {
            if (alive) setError(String(err && err.message ? err.message : err))
          }
        }
        load()
        const timer = setInterval(load, 8000)
        return () => { alive = false; clearInterval(timer) }
      }, [])

      if (error !== '') {
        return h('div', { className: 'hy-root', style: { padding: 24, fontSize: 13 } }, [
          h('div', { key: 'e', style: { color: '#b91c1c' } }, `底座状态不可用：${error}`),
        ])
      }
      if (state === null) {
        return h('div', { className: 'hy-root', style: { padding: 24, fontSize: 13, opacity: .6 } }, '正在连接合衍主脑…')
      }
      return state.mode === 'queen' ? h(QueenShell, { state }) : h(BaseShell, { state })
    }

    return {
      inject: ['slots', 'layout'],
      apply(ctx) {
        // 样式注入：CSS 此前只定义未使用，导致面板裸文字。
        // 同时把选择器全部限定在 .hy-root 下，避免污染宿主侧栏（对齐 ds-bot 的 scaleCss 做法）。
        const scopeCss = css => css.replace(/([^{}]+)\{/g, (whole, selector) => {
          const sel = selector.trim()
          if (sel === '' || sel.startsWith('@') || sel.startsWith('from') || sel.startsWith('to') || /^\d+%$/.test(sel)) return whole
          const scoped = sel.split(',').map(part => {
            const one = part.trim()
            return one.startsWith('.hy-root') ? one : `.hy-root ${one}`
          }).join(',')
          return `${scoped}{`
        })
        const styleTag = document.createElement('style')
        styleTag.setAttribute('data-hive-bot', '')
        styleTag.textContent = scopeCss(CSS)
        document.head.appendChild(styleTag)
        if (typeof ctx.effect === 'function') ctx.effect(() => () => styleTag.remove())
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'hive',
          order: 20,
        }, () => h(App, {})))

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'hive',
          order: 20,
          label: () => '合衍智能',
        }, () => h(HiveIcon, {})))

        const select = () => { try { ctx.layout.selectPanel('hive') } catch { /* 面板未就绪 */ } }
        setTimeout(select, 500)
        setTimeout(select, 1500)
      },
    }
  },
})
