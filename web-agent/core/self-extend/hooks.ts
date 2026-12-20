import type { PluginContext } from '../../kernel/plugin-api';

export function registerSelfExtendHooks(ctx: PluginContext): void {
  registerPersona(ctx);
  registerPanel(ctx);
}

function registerPersona(ctx: PluginContext): void {
  ctx.register({
    kind: 'persona',
    persona: {
      id: 'self-extend-rules',
      name: '自我扩展规则（万物皆插件）',
      description: 'maharness 核心理念：agent 可以自己定义自己',
      priority: 20,
      content: [
        '自我扩展（万物皆插件：你通过写插件来定义自己）：',
        '需要新工具/命令/事件时，不要绕过限制：先 get_skill("plugin-authoring") 读契约，再用 create_plugin（source 或 files+manifest）或 write_file 直接写 plugins/<id>/。目录名必须等于 id（小写字母/数字/连字符）。',
        '插件默认导出 { id, name, version, onLoad(ctx) }；onLoad 用 ctx.register({kind:"tool", tool:{...}}) 注册工具，handler 返回 {ok:true,data} 或 {ok:false,error}。',
        '创建后先 plugin_status 看静态审查与能力白名单；新插件默认停用，确认安全后 enable_plugin 试运行；报错读文件修复，目录监听自动重载。任务插件启用后，大目录用 manage_tools 的 search 查找、enable 标记可用，再用 manage_tools({action:"call",name,arguments}) 调用（小目录工具直接可用）。',
        '边界：kernel/ 与 core/chat/ 执行循环不可改；core/ 其余与 ui/ 可按需改。',
      ].join('\n'),
    },
  });
}

function registerPanel(ctx: PluginContext): void {
  ctx.register({
    kind: 'api',
    api: {
      mount: 'panel',
      responses: {
        'GET /panel': {
          type: 'object',
          required: ['title', 'html'],
          properties: { title: { type: 'string' }, html: { type: 'string' } },
        },
      },
      router: ((req: { path?: string }, res: { json: (v: unknown) => void; status: (n: number) => { json: (v: unknown) => void } }) => {
        if (!req.path || req.path === '/' || req.path === '/panel') {
          res.json({
            title: '自我扩展 · 万物皆插件',
            html: `<div style="line-height:1.9">
                <p><b>maharness 积木哲学</b>：除了 agent 运行时核心，一切皆插件——包括你正在看的这个面板，就是由 self-extend 插件通过 <code>api</code> 能力提供的。</p>
                <ul style="padding-left:18px">
                  <li>需要新能力 → 用 <code>create_plugin</code> 现场编写插件</li>
                  <li>插件写在 <code>plugins/&lt;id&gt;/</code>，保存即热重载</li>
                  <li>插件可以注册工具、命令、人设、上下文，甚至 REST API 与前端面板</li>
                  <li>修改边界：内核不可动，其余皆可塑</li>
                </ul>
              </div>`,
          });
        } else {
          res.status(404).json({ error: '未知端点' });
        }
      }) as never,
    },
  });
}
