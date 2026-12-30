/** Wave 6.1 执行沙箱 HTTP 契约条目（合并入 server/api-contract.ts）。 */
export const SANDBOX_CONTRACT_ENTRIES = [
  {
    method: 'GET' as const,
    path: '/api/sandbox/status',
    response: 'object' as const,
    description: '执行沙箱级别、helper 能力、活跃子进程与 RSS、拦截统计与提权申请列表',
  },
  {
    method: 'POST' as const,
    path: '/api/sandbox/config',
    response: 'object' as const,
    description: '更新默认执行沙箱级别（L0/L1/L2）、环境脱敏模式、限额、一次性外部命令沙箱与后台命令沙箱开关（持久化落盘）',
  },
  {
    method: 'POST' as const,
    path: '/api/sandbox/terminate-all',
    response: 'object' as const,
    description: '一键终止全部活跃沙箱子进程（由 Job Object KILL_ON_JOB_CLOSE 回收进程树）',
  },
  {
    method: 'POST' as const,
    path: '/api/sandbox/escalations',
    response: 'object' as const,
    description: '提交最小范围沙箱提权申请（精确路径或网络端点，进入待审批队列）',
  },
  {
    method: 'POST' as const,
    path: '/api/sandbox/escalations/:id/decide',
    response: 'object' as const,
    description: '审批最小范围提权申请：仅批准该精确资源在当前会话生效',
  },
  {
    method: 'POST' as const,
    path: '/api/sandbox/test-run',
    response: 'object' as const,
    description: '沙箱执行器诊断测试（需 admin，用于实机验证沙箱执行与结构化拦截）',
  },
  {
    method: 'POST' as const,
    path: '/api/sandbox/grants/clear',
    response: 'object' as const,
    description: '清除指定会话（或全部会话）已批准的沙箱精确资源授权',
  },
];
