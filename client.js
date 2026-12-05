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
            h('img', { key: 'big', className: 'big', src: '/hive/assets/avatar-whale-final.png', alt: '合衍主脑', style: { width: '76px', height: '76px', borderRadius: '18px' } }),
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
            h('img', { key: 'logo', className: 'hy-logo', src: '/hive/assets/avatar-whale-final.png', alt: 'HiveBot', style: { width: '40px', height: '40px', borderRadius: '10px' } }),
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
      // 占住主区域，顶部保留 DSH 的 应用/编辑（鱼鱼那种进入方式）。
      // 工作台从 HiveBot 里进（/hive/workbench）。
      return h('iframe', {
        key: 'hive-frame',
        src: '/hive/ui?layout=chat',
        title: 'HiveBot',
        style: { width: '100%', height: '100%', minHeight: 0, border: '0', display: 'block' },
      })
    }

    function QueenShellLegacy({ state }) {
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
              h('h1', { key: 'h' }, 'HiveBot · 调度台'),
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
            h('div', { key: 'list', className: 'hq-list' }, bots.map(bot => h('div', {
              key: bot.name,
              className: 'hq-row',
              onClick: () => {
                const box = document.querySelector('.hy-input textarea')
                if (box) { box.value = '@' + bot.name + ' '; box.focus() }
              },
            }, [
              h('span', { key: 'd', className: `hq-sdot ${String(bot.status || '')}` }),
              h('span', { key: 'n', className: 'n' }, bot.name),
              h('span', { key: 's', className: 's' }, String(bot.status || '')),
            ]))),
            h('div', { key: 'gh', className: 'hq-panel-head' }, [h('b', { key: 'b' }, '群'), h('span', { key: 's' }, `${groups.length}`)]),
            h('div', { key: 'groups', style: { padding: '2px 8px 8px', overflow: 'auto' } }, groups.map(group => h('div', {
              key: group.name,
              className: 'hq-group',
              title: '点击在工作台打开',
              style: { cursor: 'pointer' },
              onClick: () => { window.__openHiveWorkbench && window.__openHiveWorkbench(group.id) },
            }, [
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
      // 图标删掉：侧栏只留文字
      return h('span', { style: { display: 'none' } })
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
      inject: ['slots', 'layout', 'uiWorkspace'],
      apply(ctx) {
        // 只用一处注入：接管 sidebar.workspaces（与 ds-bot 同一做法）。
        // 点团队 → ctx.uiWorkspace.openSession(sessionId)：切 DSH 原生聊天。
        function TeamSidebar(props) {
          const onExit = props?.onExit
          const [teams, setTeams] = React.useState([])
          const [openIds, setOpenIds] = React.useState(() => new Set())
          // 整栏模式（对标 yuyu-bot）：默认只占一行，点开才整栏接管，底部有固定返回口
          const [takeover, setTakeover] = React.useState(false)
          React.useEffect(() => {
            let alive = true
            const load = () => fetch('/hive/sidebar.json', { headers: { accept: 'application/json' } })
              .then(r => r.json())
              .then(data => { if (alive && Array.isArray(data?.teams)) setTeams(data.teams) })
              .catch(() => {})
            load()
            const timer = setInterval(load, 5000)
            return () => { alive = false; clearInterval(timer) }
          }, [])
          const open = sessionId => {
            // 入参强校验：只接受非空字符串，绝不透传
            if (typeof sessionId !== 'string' || sessionId.trim() === '') {
              console.warn('[hive] sessionId 必须是非空字符串，收到：' + String(sessionId))
              return
            }
            const sel = ctx.uiWorkspace?.selection
            if (typeof sel?.set !== 'function') {
              console.warn('[hive] 宿主没有 selection.set，无法切会话')
              return
            }
            // 实测：getSnapshot() 返回 { sessionId }（不是 mainReference）
            const snapOf = () => { try { return String(sel.getSnapshot?.()?.sessionId ?? '') } catch { return '' } }
            const prev = snapOf()
            try {
              // 首选 openSession：原型链方法，真正导航
              if (typeof ctx.uiWorkspace?.openSession === 'function') {
                ctx.uiWorkspace.openSession(sessionId)
                return
              }
              sel.set({ sessionId })
            } catch (error) {
              console.warn('[hive] 切会话抛错：' + String(error?.message ?? error))
              if (prev !== '') { try { sel.set({ sessionId: prev }) } catch { /* 回滚失败没办法 */ } }
              return
            }
            const now = snapOf()
            if (now !== sessionId) {
              console.warn('[hive] 切会话未生效：期望 ' + sessionId + '，实际 ' + now + '，回滚到 ' + prev)
              if (prev !== '') { try { sel.set({ sessionId: prev }) } catch { /* 回滚失败没办法 */ } }
            }
          }
          // 「最近」= 按最后一条消息时间倒序，取前 3（不是拿列表前三个）
          const recent = [...teams].sort((a, b) => Number(b.lastAt ?? 0) - Number(a.lastAt ?? 0)).slice(0, 3)
          const full = h('div', { style: { padding: '8px 6px', fontSize: 13, background: '#fff7e6', border: '1px solid #f0c987', borderRadius: 8, overflow: 'auto' } },
            h('div', { style: { fontWeight: 700, fontSize: 12, opacity: 0.7, padding: '0 8px 6px' } }, 'HiveBot 团队'),
            h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, padding: '10px 0 12px' } },
              h('img', { src: '/hive/assets/avatar-whale-final.png', style: { width: 52, height: 52, borderRadius: 14, objectFit: 'cover' } }),
              h('div', { style: { fontWeight: 700, letterSpacing: 0.5 } }, 'HIVEBOT'),
              h('div', { style: { fontSize: 11, background: '#e9e5d9', color: '#6f6b60', borderRadius: 999, padding: '2px 10px' } }, '总协调主管')),
            teams.length === 0 ? h('div', { style: { opacity: 0.6, padding: '8px' } }, '还没有团队') : null,
            h('div', { style: { fontSize: 11, opacity: 0.55, margin: '4px 8px 4px' } }, '最近'),
            ...recent.map(team => h('div', {
              key: 'r-' + team.id,
              style: { padding: '6px 8px', borderRadius: 8, cursor: 'pointer' },
              onClick: () => open(team.sessionId),
            },
              h('div', { style: { fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, team.name),
              h('div', { style: { fontSize: 11, opacity: 0.6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, team.last || '（还没有消息）'))),
            h('div', { style: { fontSize: 11, opacity: 0.55, margin: '10px 8px 4px' } }, '团队'),
            ...teams.map(team => {
              const expanded = openIds.has(team.id)
              return h('div', { key: team.id, style: { marginBottom: 2 } },
                h('div', {
                  style: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8, cursor: 'pointer', fontWeight: 600 },
                  onClick: () => {
                    setOpenIds(prev => {
                      const next = new Set(prev)
                      if (next.has(team.id)) next.delete(team.id); else next.add(team.id)
                      return next
                    })
                    open(team.sessionId)
                  },
                },
                  h('span', { style: { width: 12, opacity: 0.6 } }, expanded ? '▾' : '▸'),
                  h('span', { style: { flex: 1 } }, team.name),
                  h('span', { style: { opacity: 0.5, fontSize: 11 } }, String(team.count ?? 0))),
                expanded ? h('div', {}, ...(team.memberList ?? team.members ?? []).map(item => {
                  const name = typeof item === 'string' ? item : item.name
                  const sid = typeof item === 'string' ? '' : item.sessionId
                  return h('div', {
                    key: name,
                    style: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 8px 4px 28px', opacity: 0.85, cursor: 'pointer' },
                    onClick: () => open(sid),
                  },
                    h('span', { style: { width: 24, height: 24, borderRadius: 8, background: '#eef4fa', color: '#2f6f9f', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12 } }, String(name).slice(0, 2)),
                    h('span', { style: { flex: 1 } }, name),
                    h('span', {
                      title: String(sid ? '在线' : '无会话'),
                      style: { width: 7, height: 7, borderRadius: '50%', background: '#3aa675', opacity: 0.85 },
                    }))
                })) : null)
            }))
          return h('div', {
            style: {
              padding: '2px 6px',
              boxSizing: 'border-box',
              ...(takeover ? { height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' } : null),
            },
          },
            h('div', {
              style: { display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', cursor: 'pointer', fontWeight: 700, fontSize: 12, opacity: 0.7, userSelect: 'none' },
              onClick: () => setTakeover(value => !value),
              title: takeover ? '收起，回到 DSH 会话列表' : '整栏展开 HiveBot 团队',
            },
              h('span', { style: { width: 12 } }, takeover ? '▾' : '▸'),
              h('span', { style: { flex: 1 } }, 'HiveBot 团队'),
              h('span', { style: { fontSize: 11, opacity: 0.6 } }, takeover ? '整栏' : String(teams.length))),
            takeover ? h('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 } },
              h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto' } }, full),
              h('button', {
                type: 'button',
                onClick: () => { setTakeover(false); try { onExit?.() } catch { /* 退出失败不影响界面收起 */ } },
                style: { flex: 'none', margin: '2px 2px 6px', border: '1px solid #e6e1d6', background: '#fff', borderRadius: 10, padding: '7px 10px', fontSize: 12, cursor: 'pointer', color: '#6f6b60' },
              }, '← 返回 DSH 会话列表')) : null)
        }

        // 探针：确认 ctx.uiWorkspace 是否存在、有哪些方法（用于诊断 openSession）
        const probeUiWorkspace = async () => {
          try {
            const w = ctx.uiWorkspace
            const k = o => (o ? Object.keys(o).join('|') : '-')
            // 方法可能挂在原型上：沿原型链收集所有属性名
            const protoNames = obj => {
              const out = new Set()
              let cur = obj
              while (cur && cur !== Object.prototype) {
                for (const name of Object.getOwnPropertyNames(cur)) out.add(name)
                cur = Object.getPrototypeOf(cur)
              }
              return [...out].join('|')
            }
            const payload = encodeURIComponent(JSON.stringify({
              probe: 'proto',
              uiWorkspaceProto: protoNames(ctx.uiWorkspace),
              sessionsProto: protoNames(ctx.uiWorkspace?.sessions),
              selectionProto: protoNames(ctx.uiWorkspace?.selection),
            }))
            fetch('/hive/debug/dom?payload=' + payload, { headers: { accept: 'application/json' } }).catch(() => {})
          } catch (e) { /* 探针失败不影响功能 */ }
        }
        // iframe（/hive/app）→ 宿主的桥：点成员/团队时由页面发消息，这里真正切会话
        window.addEventListener('message', async event => {
          const data = event?.data
          if (!data || (data.type !== 'hive:open-session' && data.type !== 'hive:close-overlay')) return
          const reply = (ok, error) => {
            try { event.source?.postMessage({ type: 'hive:open-session-result', ok, error }, '*') } catch { /* 回不去就算了 */ }
            // 切换成功后关掉浮层，否则用户仍停在 iframe 页面，看不到会话已经切了
            if (ok) { try { document.getElementById('hive-wb')?.style && (document.getElementById('hive-wb').style.display = 'none') } catch { /* 没有浮层就算了 */ } }
          }
          if (data.type === 'hive:close-overlay') {
            try { const layer = document.getElementById('hive-wb'); if (layer) layer.style.display = 'none' } catch { /* 没有浮层 */ }
            return
          }
          const sid = data.sessionId
          if (typeof sid !== 'string' || sid.trim() === '') { reply(false, 'sessionId 必须是非空字符串'); return }
          const sel = ctx.uiWorkspace?.selection
          const snapOf = () => { try { return String(sel?.getSnapshot?.()?.sessionId ?? '') } catch { return '' } }
          const before = snapOf()
          const hasOpen = typeof ctx.uiWorkspace?.openSession === 'function'
          const trace = { probe: 'switch', sid, before, hasOpen, listed: null, after: '', err: '' }
          const report = () => {
            try {
              fetch('/hive/debug/dom?payload=' + encodeURIComponent(JSON.stringify(trace)), { headers: { accept: 'application/json' } }).catch(() => {})
            } catch { /* 探针失败 */ }
          }
          // 关键：ds-bot 会先确认这个会话在 sessions.list 里；不在就刷新一次再判
          const byId = () => { try { return ctx.sessions?.list?.getSnapshot?.()?.byId ?? {} } catch { return {} } }
          let listed = byId()[sid] !== undefined
          if (!listed) {
            try { await ctx.sessions?.refresh?.() } catch { /* 刷新失败继续判 */ }
            listed = byId()[sid] !== undefined
          }
          trace.listed = listed
          if (!listed) {
            // 会话属于别的工作区：用 openWorkspaceSession 直接跳过去
            const openWs = ctx.uiWorkspace?.openWorkspaceSession
            if (typeof openWs === 'function') {
              try {
                openWs(sid)
                trace.after = snapOf()
                trace.err = 'via openWorkspaceSession'
                report()
                reply(trace.after === sid, trace.after === sid ? undefined : `已尝试跨工作区打开，快照为 ${trace.after || '空'}`)
                return
              } catch (error) {
                trace.err = 'openWorkspaceSession: ' + String(error?.message ?? error)
                report()
                reply(false, trace.err)
                return
              }
            }
            report()
            reply(false, '这个会话不在当前工作区的会话列表里，且宿主没有 openWorkspaceSession')
            return
          }
          if (hasOpen) {
            try {
              ctx.uiWorkspace.openSession(sid)
              trace.after = snapOf()
              report()
              reply(trace.after === sid, trace.after === sid ? undefined : `切了但快照仍是 ${trace.after || '空'}（期望 ${sid}）`)
              return
            } catch (error) {
              trace.err = String(error?.message ?? error)
              report()
              reply(false, trace.err)
              return
            }
          }
          reply(false, '宿主没有 openSession')
          return
        })

        // 自测已完成（2026-12-05）：selection.set({sessionId}) 端到端可用，不再每次启动切换会话
        setTimeout(probeUiWorkspace, 2500)

        // 槽位结论（2026-12-05 实测）：sidebar.workspaces 整树不归第三方；
        // 可用的是 brand.mark/brand.name、session.row.leading、footer.action。
        // 因此主入口用 footer；整栏替换这条路在当前宿主版本关闭。

        // 验证槽位系统：往 sidebar.footer.action 放一个小块（ds-bot 也用这个槽）
        try {
          ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
            name: 'sidebar.footer.action',
            id: 'hive-footer-test',
            order: -300,
          }, () => h('div', {
            style: { padding: '4px 8px', fontSize: 11, background: '#e6f4ff', borderRadius: 6, cursor: 'pointer', userSelect: 'none' },
            title: '打开 / 收起 HiveBot 工作台',
            onClick: () => {
              try {
                if (typeof window.__toggleHiveSidebar === 'function') { window.__toggleHiveSidebar(); return }
                window.__openHiveApp?.()
              } catch (e) { console.warn('[hive] 切换失败：' + String(e?.message ?? e)) }
            },
          }, 'HiveBot')))
        } catch (error) {
          console.warn('[hive] footer 槽位注册失败：' + String(error?.message ?? error))
        }

        // 左栏接管（对标鱼鱼）：bot 模式 = 我们的团队栏；agent 模式 = 原生 DSH。
        // 关键：模式存 localStorage，切换时真正卸载/挂载，主区不会锁死。
        const SURFACE_KEY = 'hive.surface'
        function HiveTeamTree({ openSession }) {
          const [teams, setTeams] = React.useState([])
          const [openIds, setOpenIds] = React.useState(() => new Set())
          const [filtering, setFiltering] = React.useState(false)
          const [keyword, setKeyword] = React.useState('')
          const [chief, setChief] = React.useState({ name: '合衍主脑', sessionId: '' })
          React.useEffect(() => {
            let alive = true
            const load = () => fetch('/hive/sidebar.json', { headers: { accept: 'application/json' } })
              .then(r => r.json())
              .then(data => {
                if (!alive || !Array.isArray(data?.teams)) return
                setTeams(data.teams)
                if (data?.chief) setChief(data.chief)
                setOpenIds(prev => (prev.size > 0 ? prev : new Set([data.teams[0]?.id].filter(Boolean))))
              })
              .catch(() => {})
            load()
            const timer = setInterval(load, 6000)
            return () => { alive = false; clearInterval(timer) }
          }, [])
          const shown = keyword.trim() === ''
            ? teams
            : teams.filter(t => String(t.name).includes(keyword) || (t.memberList ?? []).some(m => String(m.name).includes(keyword)))
          const recent = shown.slice(0, 3)
          const PALETTE = ['#e2734f', '#4fa3e2', '#57b894', '#c98a5b', '#8a6fd1', '#d0637f', '#5b8c6a', '#b08a3e']
          const AVATARS = [
            '/hive/assets/avatar-whale-final.png',
            '/hive/assets/avatar-whale-cute.png',
            '/hive/assets/avatar-shark.svg',
            '/hive/assets/avatar-square.svg',
            '/hive/assets/avatar-dark-cute.svg',
          ]
          const colorOf = name => {
            let hash = 0
            for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 997
            return PALETTE[hash % PALETTE.length]
          }
          const avatarOf = name => {
            let hash = 0
            for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 997
            return AVATARS[hash % AVATARS.length]
          }
          const avatar = (name, size) => h('img', {
            src: avatarOf(String(name)),
            alt: '',
            style: { width: size, height: size, borderRadius: '50%', objectFit: 'cover', flex: 'none', background: '#eef4fa' },
          })
          return h('div', { style: { padding: '0 6px 8px' } },
            // 主脑卡
            h('div', {
              style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, padding: '10px 0 12px', cursor: 'pointer' },
              title: '打开' + chief.name + '的会话',
              onClick: () => openSession(chief.sessionId),
            },
              h('span', { style: { width: 62, height: 62, borderRadius: 18, background: 'linear-gradient(135deg,#a9ddf7,#5aa8e0)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 32 } }, '🐳'),
              h('div', { style: { fontWeight: 800, fontSize: 14, letterSpacing: 0.6 } }, chief.name),
              h('div', { style: { fontSize: 11, background: '#e9e5d9', color: '#6f6b60', borderRadius: 999, padding: '2px 10px' } }, '总协调主管')),
            h('div', { style: { fontSize: 11, opacity: 0.55, margin: '2px 8px 4px' } }, '最近'),
            ...recent.map(team => h('div', {
              key: 'r-' + team.id,
              style: { padding: '6px 8px', borderRadius: 8, cursor: 'pointer' },
              onClick: () => openSession(team.sessionId),
            },
              h('div', { style: { fontWeight: 600, fontSize: 13 } }, team.name),
              h('div', { style: { fontSize: 11, opacity: 0.6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, team.last || '（还没有消息）'))),
            h('div', { style: { fontSize: 11, opacity: 0.55, margin: '10px 8px 4px' } }, '团队'),
            ...shown.map(team => {
              const expanded = openIds.has(team.id)
              return h('div', { key: team.id },
                h('div', {
                  style: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8, cursor: 'pointer', fontWeight: 600, fontSize: 13 },
                  onClick: () => {
                    setOpenIds(prev => {
                      const next = new Set(prev)
                      if (next.has(team.id)) next.delete(team.id); else next.add(team.id)
                      return next
                    })
                  },
                },
                  h('span', { style: { width: 10, opacity: 0.6 } }, expanded ? '▾' : '▸'),
                  h('span', { style: { flex: 1 } }, team.name),
                  h('span', { style: { opacity: 0.5, fontSize: 11 } }, String(team.count ?? 0))),
                expanded ? (team.memberList ?? []).map(m => h('div', {
                  key: m.name,
                  style: { display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px 5px 24px', cursor: 'pointer', borderRadius: 8 },
                  onClick: () => openSession(m.sessionId),
                },
                  avatar(m.name, 24),
                  h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { style: { fontSize: 12.5, fontWeight: 600, color: colorOf(String(m.name)) } }, m.name),
                    h('div', { style: { fontSize: 10.5, opacity: 0.6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, team.name)),
                  h('span', { style: { width: 6, height: 6, borderRadius: '50%', background: '#3aa675', flex: 'none' } }))) : null)
            }))
        }
        function HiveSidebarPanel({ onSwitch }) {
          return h('div', {
            style: {
              position: 'fixed',
              left: 0,
              top: 44,               // 让开顶部「应用 / 编辑」栏
              bottom: 0,
              width: 292,
              zIndex: 9000,
              background: '#f7f5ef',
              borderRight: '1px solid #e8e3d8',
              display: 'flex',
              flexDirection: 'column',
            },
          },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px 6px' } },
              h('span', { style: { width: 26, height: 26, borderRadius: 8, background: 'linear-gradient(135deg,#7fc9f0,#3d8fd0)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15 } }, '🐳'),
              h('span', { style: { fontWeight: 800, fontSize: 14 } }, 'HiveBot'),
              h('button', {
                title: 'AI团队编制',
                style: { marginLeft: 'auto', width: 26, height: 26, borderRadius: '50%', border: '1px solid #e6e1d6', background: '#fff', cursor: 'pointer' },
                onClick: () => { window.location.href = '/hive/market/page' },
              }, '🗂'),
              h('button', {
                title: '工作台',
                style: { width: 26, height: 26, borderRadius: '50%', border: '1px solid #e6e1d6', background: '#fff', cursor: 'pointer' },
                onClick: () => { window.__openHiveApp?.() },
              }, '＋')),
            h('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } }, null,
              h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto' } }, h(HiveTeamTree, { openSession: sid => { try { if (sid) ctx.uiWorkspace?.openSession?.(sid) } catch (e) { console.warn('[hive] 开会话失败：' + String(e?.message ?? e)) } } }))),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderTop: '1px solid #e8e3d8' } },
              h('button', {
                title: '设置（工作台）',
                style: { width: 32, height: 32, borderRadius: '50%', border: '1px solid #e6e1d6', background: '#fff', cursor: 'pointer', fontSize: 14 },
                onClick: () => { window.__openHiveApp?.() },
              }, '⚙'),
              h('button', {
                title: '切换至 DSH 主界面',
                style: { width: 32, height: 32, borderRadius: '50%', border: '1px solid #e6e1d6', background: '#fff', cursor: 'pointer', fontSize: 14 },
                onClick: () => { try { onSwitch?.() } catch (e) { console.warn('[hive] 切换失败：' + String(e?.message ?? e)) } },
              }, '⇄'),
              h('span', { style: { fontSize: 11, opacity: 0.5, marginLeft: 'auto' } }, 'HiveBot')))
        }
        // 品牌行替换：只把名字换成 HiveBot（切换器在左下角）
        let hiveBrandDispose = null
        let hiveSidebarDispose = null
        const brandComponent = () => h('span', { style: { fontWeight: 800, fontSize: 13, letterSpacing: 0.3 } }, 'HiveBot')
        const brandMarkComponent = () => h('span', { style: { display: 'flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, borderRadius: 8, background: 'linear-gradient(135deg,#7fc9f0,#3d8fd0)', color: '#fff', fontSize: 15 } }, '🐳')
        const mountHiveBrandMark = () => {
          try {
            ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({
              name: 'sidebar.brand.mark',
              id: 'hive-brand-mark',
              priority: -100,
            }, brandMarkComponent))
          } catch (error) {
            console.warn('[hive] 品牌图标替换失败：' + String(error?.message ?? error))
          }
        }
        mountHiveBrandMark()
        const mountHiveBrand = () => {
          if (hiveBrandDispose) return
          try {
            hiveBrandDispose = ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({
              name: 'sidebar.brand.name',
              id: 'hive-brand',
              priority: -100,
            }, brandComponent))
          } catch (error) {
            console.warn('[hive] 品牌行替换失败：' + String(error?.message ?? error))
            hiveBrandDispose = null
          }
        }
        const unmountHiveBrand = () => {
          try { hiveBrandDispose?.() } catch { /* 忽略 */ }
          hiveBrandDispose = null
        }

        const unmountHiveSidebar = () => {
          try { hiveSidebarDispose?.() } catch (error) { console.warn('[hive] 卸载左栏失败：' + String(error?.message ?? error)) }
          hiveSidebarDispose = null
          unmountHiveBrand()
        }
        const mountHiveSidebar = () => {
          if (hiveSidebarDispose) return
          try {
            hiveSidebarDispose = ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register({
              name: 'sidebar.workspaces',
              id: 'hive-teams',
              // 越小越优先（与宿主原生列表同座位，需压过它）
              priority: -100,
            }, () => h(HiveSidebarPanel, {
              onSwitch: () => {
                try { localStorage.setItem(SURFACE_KEY, 'agent') } catch { /* 存不了就内存态 */ }
                unmountHiveSidebar()
              },
            })))
            mountHiveBrand()
          } catch (error) {
            console.warn('[hive] 挂载左栏失败：' + String(error?.message ?? error))
            hiveSidebarDispose = null
          }
        }
        // 切换器放左下角（底栏）：点一下在「团队栏 / 原生 DSH」之间来回切
        window.__toggleHiveSidebar = () => {
          if (hiveSidebarDispose) {
            try { localStorage.setItem(SURFACE_KEY, 'agent') } catch { /* 忽略 */ }
            unmountHiveSidebar()
            return
          }
          try { localStorage.setItem(SURFACE_KEY, 'bot') } catch { /* 忽略 */ }
          mountHiveSidebar()
        }
        try {
          if ((localStorage.getItem(SURFACE_KEY) ?? 'bot') !== 'agent') mountHiveSidebar()
        } catch { mountHiveSidebar() }


        // 探针：看这个槽位里注册了谁（判断注入是否真的生效）
        setTimeout(() => {
          try {
            const entries = ctx.slots.entries?.('sidebar.workspaces')
            const dump = (() => { try { return JSON.stringify(entries ?? null).slice(0, 900) } catch (e) { return 'ERR:' + String(e?.message ?? e) } })()
            const payload = encodeURIComponent(JSON.stringify({
              probe: 'slots',
              entriesType: typeof entries,
              entriesCount: Array.isArray(entries) ? entries.length : null,
              dump,
            }))
            fetch('/hive/debug/dom?payload=' + payload, { headers: { accept: 'application/json' } }).catch(() => {})
          } catch (e) { /* 探针失败不影响功能 */ }
        }, 3000)
        const openApp = () => {
          let layer = document.getElementById('hive-wb')
          if (!layer) {
            layer = document.createElement('div')
            layer.id = 'hive-wb'
            layer.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#f4f1ea;display:flex'
            const frame = document.createElement('iframe')
            frame.src = '/hive/app'
            frame.style.cssText = 'flex:1;border:0;width:100%;height:100%'
            const back = document.createElement('button')
            back.textContent = '← 返回 DSH'
            back.style.cssText = 'position:absolute;left:16px;bottom:16px;z-index:2;border:1px solid #e6e1d6;background:#fff;border-radius:12px;padding:7px 13px;cursor:pointer;font-size:12.5px;box-shadow:0 4px 14px rgba(0,0,0,.08)'
            back.onclick = () => { layer.style.display = 'none' }
            layer.appendChild(frame); layer.appendChild(back)
            document.body.appendChild(layer)
          }
          layer.style.display = 'flex'
        }
        window.__openHiveApp = openApp
        // 主入口只留左栏（与鱼鱼一致：一个界面，不跳独立页面）；🐳 按钮不再创建
        return
        // eslint-disable-next-line no-unreachable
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
        // 面板内嵌工作台：点群直接在看板里打开，不跳窗口。
        if (window.__hiveWbEscBound !== true) {
          window.__hiveWbEscBound = true
          document.addEventListener('keydown', function (e) {
            if (e.key !== 'Escape') return
            var layer = document.getElementById('hive-wb')
            if (layer) layer.style.display = 'none'
          })
        }
        window.__openHiveWorkbench = window.__openHiveWorkbench || function (groupId) {
          let host = document.getElementById('hive-wb')
          if (!host) {
            host = document.createElement('div')
            host.id = 'hive-wb'
            host.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#fff;display:flex;flex-direction:column'
            const bar = document.createElement('div')
            bar.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-bottom:1px solid #e6e1d6;font-size:14px;background:#fff;position:relative;z-index:2;flex:0 0 auto'
            bar.innerHTML = '<b>工作台</b>'
            const close = document.createElement('button')
            close.textContent = '← 返回宿主'
            close.style.cssText = 'border:none;background:#2b2a26;color:#fff;border-radius:10px;padding:8px 16px;font-size:14px;cursor:pointer'
            close.onclick = () => { host.style.display = 'none' }
            bar.appendChild(close)
            const frame = document.createElement('iframe')
            frame.id = 'hive-wb-frame'
            frame.style.cssText = 'flex:1;width:100%;border:0'
            host.appendChild(bar)
            host.appendChild(frame)
            document.body.appendChild(host)
            document.addEventListener('keydown', function (e) { if (e.key === 'Escape') host.style.display = 'none' })
            host.setAttribute('data-esc', '__hiveWbEsc')
          }
          const frame = document.getElementById('hive-wb-frame')
          frame.src = '/hive/ui'
          host.style.display = 'flex'
        }
        // 不再占用 DSH 主区域（否则聊天窗口被我们的 iframe 顶掉）。
        // HiveBot 一律通过左下 🐳 浮层进入。
        // ctx.slots.inject('main', () => ctx.slots.register({
        //   name: 'main',
        //   key: 'hive',
        //   order: 20,
        // }, () => h(App, {})))

        try {
          ctx.slots.inject('settings.general.item', () => ctx.slots.register({
            name: 'settings.general.item',
            id: 'hive-market',
            order: 60,
            label: () => 'AI团队编制',
          }, () => h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 0' } },
            h('div', {}, h('div', { style: { fontWeight: 600 } }, 'AI团队编制'), h('div', { style: { fontSize: 12, opacity: 0.7 } }, '角色与团队包，安装在本机')),
            h('button', {
              type: 'button',
              style: { border: '1px solid #e2ded2', background: '#fff', borderRadius: 10, padding: '6px 14px', cursor: 'pointer', fontSize: 12 },
              onClick: () => window.open('/hive/market/page', '_blank'),
            }, '打开'))))
        } catch { /* 宿主没有这个槽位就算了 */ }

        // 视图切换（HiveBot ⇄ DSH 原生界面）
        // 之前这里无条件 selectPanel('hive') 并把 [class*=sidebarCol] 的所有子节点 display:none，
        // 所以每次启动都只剩 HiveBot，且没有任何入口回到 DSH。现在默认回 DSH，左下角可来回切。
        const MODE_KEY = 'hiveViewMode'
        const HOST_HIDDEN = 'data-hive-hidden'
        let viewMode = 'dsh'
        let footerToggle = false
        try { viewMode = localStorage.getItem(MODE_KEY) === 'hive' ? 'hive' : 'dsh' } catch { /* 存储不可用 */ }

        const sidebarCol = () => document.querySelector('[class*="sidebarCol"]')

        const hideHostSidebar = col => {
          for (const node of [...col.children]) {
            if (node.id === 'hive-side-teams' || node.getAttribute(HOST_HIDDEN) === '1') continue
            node.setAttribute(HOST_HIDDEN, '1')
            node.setAttribute('data-hive-display', node.style.display || '')
            node.style.display = 'none'
          }
        }
        const restoreHostSidebar = col => {
          for (const node of [...col.querySelectorAll('[' + HOST_HIDDEN + '="1"]')]) {
            node.style.display = node.getAttribute('data-hive-display') || ''
            node.removeAttribute(HOST_HIDDEN)
            node.removeAttribute('data-hive-display')
          }
        }

        const paintTeams = teams => {
          let box = document.getElementById('hive-side-teams')
          if (!box) {
            box = document.createElement('div')
            box.id = 'hive-side-teams'
            box.style.cssText = 'padding:10px 8px;font-size:13px;height:100%;overflow:auto'
            box.addEventListener('click', event => {
              if (event.target.closest('[data-exit]')) { void applyViewMode('dsh'); return }
              // 只换左栏：点团队不切主区域
            })
          }
          const collapsed = new Set()
          const render = () => {
            const head = '<div style="display:flex;align-items:center;gap:12px;padding:14px 10px 10px">'
              + '<img src="/hive/assets/avatar-whale-final.png" style="width:52px;height:52px;border-radius:14px;object-fit:cover">'
              + '<div><div style="font-weight:700;font-size:15px;letter-spacing:.5px">HIVEBOT</div>'
              + '<div style="font-size:11px;color:#6f6b60;background:#e9e5d9;border-radius:999px;padding:1px 8px;display:inline-block;margin-top:4px">总协调主管</div></div>'
              + '<span data-exit style="margin-left:auto;cursor:pointer;font-size:12px;color:#8a8578;border:1px solid #e6e1d6;border-radius:8px;padding:1px 8px">‹ DSH</span>'
              + '</div>'
            return head + teams.map(t => {
              const open = !collapsed.has(t.id)
              const groupRow = '<div data-group="' + t.id + '" style="display:flex;align-items:center;gap:8px;padding:8px;cursor:pointer;font-weight:600">'
                + '<span style="width:12px;display:inline-block">' + (open ? '▾' : '▸') + '</span>'
                + '<span style="flex:1">' + t.name + '</span><span style="opacity:.5;font-size:11px">' + t.count + '</span></div>'
              const members = open ? (t.members || []).map(m => '<div data-member="' + m + '" data-team="' + t.id + '" style="display:flex;align-items:center;gap:8px;padding:5px 8px 5px 28px;cursor:pointer">'
                + '<span style="width:26px;height:26px;border-radius:8px;background:#eef4fa;color:#2f6f9f;display:flex;align-items:center;justify-content:center;font-size:12px">' + String(m).slice(0, 2) + '</span>'
                + '<span style="flex:1;font-size:13px">' + m + '</span>'
                + '<span style="width:6px;height:6px;border-radius:50%;background:#a9c7e2"></span></div>').join('') : ''
              return groupRow + members
            }).join('')
          }
          box.addEventListener('click', event => {
            if (event.target.closest('[data-exit]')) { void applyViewMode('dsh'); return }
            const memberRow = event.target.closest('[data-member]')
            if (memberRow) {
              const bot = memberRow.getAttribute('data-member')
              try { window.__openHiveWorkbench?.(null, bot) } catch { /* 打不开就算了 */ }
              return
            }
            const groupRow = event.target.closest('[data-group]')
            if (groupRow) {
              const id = groupRow.getAttribute('data-group')
              try { window.__openHiveWorkbench?.(id) } catch { /* 打不开就算了 */ }
            }
          })
          box.innerHTML = render()
          return box
        }

        const updateSwitchButton = () => {
          const btn = document.getElementById('hive-switch-btn')
          if (!btn) return
          const active = viewMode === 'hive'
          btn.style.display = active || !footerToggle ? 'flex' : 'none'
          btn.innerHTML = active
            ? '<span style="font-size:14px">←</span><span>返回 DSH</span>'
            : '<span style="font-size:14px">🐳</span><span>HiveBot</span>'
        }

        const applyViewMode = async (mode) => {
          // 左栏替换已撤回：点击不跳会话 = 死界面，不能交付。
          // 现在「进入 HiveBot」只负责打开可用的浮层，不动 DSH 任何布局。
          viewMode = mode === 'hive' ? 'hive' : 'dsh'
          try { localStorage.setItem(MODE_KEY, viewMode) } catch { /* 存储不可用 */ }
          if (viewMode === 'hive') {
            try { window.__openHiveWorkbench?.() } catch { /* 打不开就算了 */ }
          } else {
            try {
              const layer = document.getElementById('hive-wb')
              if (layer) layer.style.display = 'none'
            } catch { /* 没有浮层就算了 */ }
          }
          updateSwitchButton()
        }
        window.__hiveSetMode = mode => { void applyViewMode(mode) }

        // 左下角切换器：Hive 模式下是「返回 DSH」，DSH 模式下是「HiveBot」
        const injectSwitch = () => {
          let btn = document.getElementById('hive-switch-btn')
          if (!btn) {
            btn = document.createElement('div')
            btn.id = 'hive-switch-btn'
            btn.setAttribute('role', 'button')
            btn.style.cssText = 'position:fixed;left:64px;bottom:14px;z-index:9998;clip-path:none;-webkit-clip-path:none;display:flex;align-items:center;gap:6px;width:auto;padding:6px 12px;border:1px solid #e6e1d6;background:#fff;border-radius:12px;cursor:pointer;font-size:13px;color:#2b2a26;box-shadow:0 4px 14px rgba(0,0,0,.06);text-align:left'
            btn.onmouseenter = () => { btn.style.background = '#f7f5ef' }
            btn.onmouseleave = () => { btn.style.background = '#fff' }
            btn.onclick = () => { void applyViewMode(viewMode === 'hive' ? 'dsh' : 'hive') }
            document.body.appendChild(btn)
          }
          updateSwitchButton()
        }
        document.addEventListener('DOMContentLoaded', injectSwitch)
        setTimeout(injectSwitch, 800)
        setTimeout(injectSwitch, 2500)

        // DSH 左栏底部的常驻入口，不占主区域
        try {
          ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
            name: 'sidebar.footer.action',
            id: 'hive-switch',
            order: 10,
          }, () => h('button', {
            type: 'button',
            id: 'hive-footer-toggle',
            title: '切换到 HiveBot',
            style: { border: '1px solid #e2ded2', background: '#fff', borderRadius: 10, padding: '4px 8px', cursor: 'pointer', fontSize: 13, lineHeight: 1.2 },
            onClick: () => { void applyViewMode('hive') },
          }, '🐳')))
        } catch { /* 宿主没有这个槽位就算了，用左下角兜底 */ }

        // 槽位异步渲染：以 DOM 实际存在为准，失败时保留下左角兜底按钮
        const detectFooterToggle = () => {
          const found = document.getElementById('hive-footer-toggle') !== null
          if (found !== footerToggle) {
            footerToggle = found
            updateSwitchButton()
          }
        }
        setTimeout(detectFooterToggle, 1600)
        setTimeout(detectFooterToggle, 3000)
        setInterval(detectFooterToggle, 3000)

        // 隐藏宿主渲染的面板标题（只隐藏 iframe 附近的，不动侧栏项）
        const hidePanelTitle = () => {
          const frames = document.querySelectorAll('iframe[src="/hive/workbench"]')
          for (const frame of frames) {
            let node = frame
            for (let depth = 0; depth < 6 && node; depth += 1) {
              const parent = node.parentElement
              if (!parent) break
              for (const sib of parent.children) {
                if (sib === node) continue
                const text = (sib.textContent || '').trim()
                if (text === '工作台' && sib.offsetHeight < 80) sib.style.display = 'none'
              }
              node = parent
            }
          }
        }
        document.addEventListener('DOMContentLoaded', hidePanelTitle)
        setInterval(hidePanelTitle, 1500)

        // DOM 探针：把左栏候选结构回报一次，便于精确定位注入点
        const probeDom = () => {
          try {
            const pick = node => ({
              tag: node.tagName,
              cls: String(node.className || '').slice(0, 80),
              kids: node.children.length,
              text: String(node.textContent || '').slice(0, 40),
              w: Math.round(node.getBoundingClientRect().width),
            })
            const roots = [...document.body.children].map(pick)
            const hits = [...document.querySelectorAll('*')]
              .filter(node => /工作区|会话|插件|自动化任务/.test(String(node.textContent || '')) && node.children.length > 0)
              .slice(0, 12)
              .map(node => ({ ...pick(node), parent: node.parentElement ? pick(node.parentElement) : null }))
            const nav = ctx.layout?.navigation ?? {}
            const payload = encodeURIComponent(JSON.stringify({
              roots,
              hits,
              layoutKeys: Object.keys(ctx.layout ?? {}).map(key => [key, typeof ctx.layout[key]]),
              navKeys: Object.keys(nav).map(key => [key, typeof nav[key]]),
              panelsKeys: Object.keys(ctx.layout?.panels ?? {}).map(key => [key, typeof ctx.layout.panels[key]]),
              ctxKeys: Object.keys(ctx ?? {}).map(key => [key, typeof ctx[key]]),
            }))
            fetch('/hive/debug/dom?payload=' + payload, { headers: { accept: 'application/json' } }).catch(() => {})
          } catch { /* 探针失败不影响功能 */ }
        }
        setTimeout(probeDom, 3000)

        // 启动时恢复上次的视图模式（默认 DSH）。不再自动打开 HiveBot 工作台。
        setTimeout(() => { void applyViewMode(viewMode) }, 900)
        setTimeout(() => { void applyViewMode(viewMode) }, 2200)

        // 宿主重渲染会把左栏换回来：Hive 模式下持续补齐团队列表
        setInterval(() => {
          if (viewMode !== 'hive') return
          const col = sidebarCol()
          if (!col) return
          hideHostSidebar(col)
          const box = document.getElementById('hive-side-teams')
          if (!box) void applyViewMode('hive', false)
          else if (box.parentElement !== col) col.appendChild(box)
        }, 3000)
      },
    }
  },
})

