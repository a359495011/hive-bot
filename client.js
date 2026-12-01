window.__ModuleLoader__.load({
  id: '@local/hive-bot',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** 面板：右侧栏 Hive 标签页。当前只渲染骨架 + 使用指引（数据接入见 docs/UI.md）。 */
    function HivePanel() {
      const card = (title, desc) => h('div', {
        key: title,
        style: {
          padding: '10px 12px',
          marginBottom: 8,
          borderRadius: 8,
          background: 'rgba(127,127,127,0.08)',
          fontSize: 13,
          lineHeight: 1.5,
        },
      }, [
        h('div', { key: 't', style: { fontWeight: 600, marginBottom: 4 } }, title),
        h('div', { key: 'd', style: { opacity: 0.75 } }, desc),
      ])

      return h('div', { style: { padding: 12, fontSize: 13 } }, [
        h('div', { key: 'h', style: { fontWeight: 700, fontSize: 15, marginBottom: 10 } }, 'Hive · 蜂巢'),
        h('div', { key: 's', style: { opacity: 0.7, marginBottom: 12 } }, '长驻 Bot 团队：建 Bot、开群、跑工作流'),
        card('Bot 与队列', '在对话里说「列出我的 Bot」「看队列状态」，或直接调 hive_bot_list / hive_queue_status'),
        card('群聊', 'hive_group_create 建房间，hive_group_post 发消息，@名字 指定谁接'),
        card('工作流', 'hive_workflow_run 传 YAML：nodes 定义岗位与指令，after 定义依赖'),
        card('异常', 'hive_alerts 看巡检告警，hive_dead_letters 看死信，hive_task_cancel 取消任务'),
        h('div', { key: 'f', style: { opacity: 0.5, marginTop: 10, fontSize: 12 } },
          '数据接入（实时队列/工作流视图）待 Host 服务与 RPC 就绪'),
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
