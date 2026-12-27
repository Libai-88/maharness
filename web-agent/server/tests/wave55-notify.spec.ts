/** Wave 5.5 外部通知：SSRF 与 Vault 零明文、飞书签名/业务码、SMTP 实机协议、抑制/静默/免打扰/超时升级/降级重试/合并/重启持久化。 */
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createSecretBox } from '../../kernel/secret-box';
import { AutomationAlertRepository } from '../automation-alerts';
import { feishuSign } from '../automation-notifications/delivery';
import { AutomationNotifyService } from '../automation-notifications/service';
import type { NotifyChannel } from '../automation-notifications/types';
import { SecretVault } from '../cards/secret-vault';
import { Store } from '../db';

interface HttpCapture {
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

function startHttpCapture(handler?: (url: string) => { status: number; json: unknown }) {
  const requests: HttpCapture[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += String(c)));
    req.on('end', () => {
      const url = req.url ?? '';
      requests.push({ url, headers: req.headers, body: JSON.parse(raw || '{}') as Record<string, unknown> });
      const out = handler ? handler(url) : { status: 200, json: { code: 0, msg: 'ok' } };
      res.writeHead(out.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.json));
    });
  });
  return new Promise<{ server: HttpServer; port: number; requests: HttpCapture[] }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: typeof addr === 'object' && addr ? addr.port : 0, requests });
    });
  });
}

class MockSmtpSession {
  private buf = '';
  private inData = false;
  private dataLines: string[] = [];
  private stage: 'idle' | 'user' | 'pass' = 'idle';
  readonly result = { username: '', password: '', rawMessages: [] as string[], subjectText: '' };

  constructor(private readonly sock: net.Socket) {
    sock.setEncoding('utf8');
    sock.on('error', () => undefined);
    sock.write('220 mock ESMTP ready\r\n');
    sock.on('data', (chunk) => this.feed(String(chunk)));
  }

  private feed(chunk: string): void {
    this.buf += chunk;
    for (;;) {
      const idx = this.buf.indexOf('\r\n');
      if (idx < 0) break;
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 2);
      this.handleLine(line);
    }
  }

  private handleAuth(line: string): boolean {
    if (this.stage === 'idle' && line === 'AUTH LOGIN') this.stage = 'user';
    else if (this.stage === 'user') {
      this.result.username = Buffer.from(line, 'base64').toString('utf8');
      this.stage = 'pass';
    } else if (this.stage === 'pass') {
      this.result.password = Buffer.from(line, 'base64').toString('utf8');
      this.stage = 'idle';
    } else return false;
    const code = this.stage === 'idle' ? '235 2.7.0 ok' : '334 VXNlcm5hbWU6';
    this.sock.write(this.stage === 'pass' ? '334 UGFzc3dvcmQ6\r\n' : `${code}\r\n`);
    return true;
  }

  private handleLine(line: string): void {
    if (this.inData) {
      if (line !== '.') {
        this.dataLines.push(line);
        return;
      }
      this.inData = false;
      const raw = this.dataLines.join('\r\n');
      this.result.rawMessages.push(raw);
      const m = raw.match(/Subject: =\?UTF-8\?B\?([^?]+)\?=/i);
      if (m) this.result.subjectText = Buffer.from(m[1]!, 'base64').toString('utf8');
      this.sock.write('250 2.0.0 Ok: queued\r\n');
      return;
    }
    if (this.handleAuth(line)) return;
    if (line.startsWith('EHLO')) this.sock.write('250-localhost\r\n250 AUTH LOGIN\r\n');
    else if (line === 'DATA') {
      this.inData = true;
      this.dataLines = [];
      this.sock.write('354 End data with <CRLF>.<CRLF>\r\n');
    } else if (line.startsWith('QUIT')) {
      this.sock.write('221 Bye\r\n');
      this.sock.end();
    } else this.sock.write('250 OK\r\n');
  }
}

function startMockSmtp() {
  const sessions: MockSmtpSession[] = [];
  const server = net.createServer((sock) => {
    const s = new MockSmtpSession(sock);
    sessions.push(s);
  });
  return new Promise<{ server: net.Server; port: number; sessions: MockSmtpSession[] }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: typeof addr === 'object' && addr ? addr.port : 0, sessions });
    });
  });
}

function makeVaultAndService(dir: string, alerts?: AutomationAlertRepository, clock?: { now: number }) {
  const box = createSecretBox();
  box.configure(randomBytes(32));
  const vault = new SecretVault(dir, box);
  const service = new AutomationNotifyService({
    rootDir: dir,
    alerts,
    vault: () => vault,
    now: clock ? () => clock.now : undefined,
    autoStart: false,
  });
  return { vault, service };
}

function setupAlertRepo(dir: string) {
  const store = new Store(join(dir, 'test.db'));
  const db = (store as unknown as { db: { exec(sql: string): void } }).db;
  db.exec(`CREATE TABLE IF NOT EXISTS automation_alerts_v1 (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, automation_id TEXT NOT NULL, status TEXT NOT NULL, severity TEXT NOT NULL,
    occurrence_count INTEGER NOT NULL DEFAULT 1, first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
    acknowledged_at INTEGER, resolved_at INTEGER, resolution_note TEXT, last_occurrence_id TEXT, last_run_id TEXT,
    message TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS automation_alert_policies_v1 (tenant_id TEXT PRIMARY KEY, critical_threshold INTEGER NOT NULL DEFAULT 3, updated_at INTEGER NOT NULL);`);
  const alerts = new AutomationAlertRepository(db as never);
  return { store, alerts };
}

function cleanupDir(dir: string, extra?: () => void): void {
  try {
    extra?.();
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 文件句柄延迟释放容错
    }
  }
}

test('Webhook 默认拒绝 SSRF、显式私网授权带 Vault Bearer、零明文落盘、飞书 HMAC 与 HTTP 200 业务错误识别', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'w55-hook-'));
  let feishuBizFail = false;
  const cap = await startHttpCapture((url) =>
    url.startsWith('/feishu') && feishuBizFail
      ? { status: 200, json: { code: 19021, msg: 'sign match fail' } }
      : { status: 200, json: { code: 0 } },
  );
  const { vault, service } = makeVaultAndService(dir);
  t.after(() =>
    cleanupDir(dir, () => {
      cap.server.close();
      service.stop();
    }),
  );

  const plainCh = service.store.upsertChannel('t1', {
    name: '本地 Hook',
    kind: 'webhook',
    url: `http://127.0.0.1:${cap.port}/hook`,
    secret: 'top-secret-abc',
  });
  const denied = await service.testChannel('t1', plainCh.id);
  assert.equal(denied.ok, false, '默认拒绝私网 SSRF 地址');
  assert.equal(cap.requests.length, 0, '私网未授权时不得发出任何请求');
  assert.ok(!readFileSync(service.store.file, 'utf8').includes('top-secret-abc'), 'JSON 中严禁出现密钥明文');

  const allowed = service.store.upsertChannel('t1', { id: plainCh.id, allowPrivateUrl: true });
  assert.equal(allowed.hasSecret, true);
  const okRes = await service.testChannel('t1', allowed.id);
  assert.equal(okRes.ok, true, `允许私网后应投递成功：${okRes.error}`);
  assert.equal(cap.requests.at(-1)?.headers.authorization, 'Bearer top-secret-abc');
  assert.equal(vault.get('t1', allowed.secretRef!, { subject: 'test' }), 'top-secret-abc');

  const fsCh = service.store.upsertChannel('t1', {
    name: '飞书群',
    kind: 'im',
    imProvider: 'feishu',
    url: `http://127.0.0.1:${cap.port}/feishu`,
    secret: 'feishu-sign-secret',
    allowPrivateUrl: true,
  });
  const fsOk = await service.testChannel('t1', fsCh.id);
  assert.equal(fsOk.ok, true);
  const body = cap.requests.at(-1)!.body as { timestamp: string; sign: string };
  const expectedSign = createHmac('sha256', `${body.timestamp}\nfeishu-sign-secret`).update('').digest('base64');
  assert.equal(body.sign, expectedSign, '飞书签名须为 key=ts+secret/data=空串 的 HmacSHA256-base64');
  assert.equal(feishuSign('feishu-sign-secret', Number(body.timestamp)), body.sign);

  feishuBizFail = true;
  const fsBad = await service.testChannel('t1', fsCh.id);
  assert.equal(fsBad.ok, false, '飞书 HTTP 200 但 code=19021 必须判失败');
  assert.ok(fsBad.error?.includes('19021'));
});

test('SMTP 默认拒连内网、授权后完成 AUTH LOGIN 与中文 base64 正文投递且密码零落盘', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'w55-smtp-'));
  const mock = await startMockSmtp();
  const { service } = makeVaultAndService(dir);
  t.after(() =>
    cleanupDir(dir, () => {
      mock.server.close();
      service.stop();
    }),
  );
  const ch = service.store.upsertChannel('t1', {
    name: '邮件告警',
    kind: 'smtp',
    host: '127.0.0.1',
    port: mock.port,
    startTls: false,
    from: 'alerts@example.com',
    to: 'ops@example.com',
    username: 'bot@example.com',
    password: 'smtp-secret-pass-999',
  });
  const denied = await service.testChannel('t1', ch.id);
  assert.equal(denied.ok, false, '默认禁止 SMTP 直连内网主机防内网端口探测');
  assert.ok(!readFileSync(service.store.file, 'utf8').includes('smtp-secret-pass-999'));

  const allowed = service.store.upsertChannel('t1', { id: ch.id, allowPrivateHost: true });
  const okRes = await service.testChannel('t1', allowed.id);
  assert.equal(okRes.ok, true, `SMTP 投递失败：${okRes.error}`);
  assert.equal(mock.sessions[0]?.result.username, 'bot@example.com');
  assert.equal(mock.sessions[0]?.result.password, 'smtp-secret-pass-999');
  assert.ok(
    mock.sessions[0]?.result.subjectText.includes('测试通知'),
    `中文主题应正确 base64 编码解码，实际：${mock.sessions[0]?.result.subjectText}`,
  );
});

test('告警触发 firing→投递、静默 suppressed、超时升级一次、退避重试到 degraded 后手动重发恢复', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'w55-route-'));
  const env = setupAlertRepo(dir);
  let failMode = true;
  const cap = await startHttpCapture(() => (failMode ? { status: 500, json: {} } : { status: 200, json: { code: 0 } }));
  const clock = { now: Date.UTC(2026, 11, 28, 4, 0, 0) };
  const { service } = makeVaultAndService(dir, env.alerts, clock);
  t.after(() =>
    cleanupDir(dir, () => {
      service.stop();
      env.store.close();
      (cap.server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      cap.server.close();
    }),
  );
  const ch = service.store.upsertChannel('t1', {
    name: 'Hook',
    kind: 'webhook',
    url: `http://127.0.0.1:${cap.port}/h`,
    allowPrivateUrl: true,
  });
  service.store.savePolicy('t1', {
    enabled: true,
    defaultChannelIds: [ch.id],
    maxAttempts: 2,
    retryBaseMs: 1000,
    escalateAfterMinutes: 10,
    groupIntervalMs: 0,
  });
  service.store.addSilence('t1', {
    matchers: [{ field: 'automationId', op: 'eq', value: 'auto-muted' }],
    startsAt: clock.now - 1000,
    endsAt: clock.now + 3_600_000,
    comment: '维护窗口静默',
  });
  env.alerts.recordFailure({
    tenantId: 't1',
    automationId: 'auto-muted',
    occurrenceId: 'm1',
    message: '静默任务失败',
    threshold: 5,
    now: clock.now,
  });
  assert.equal(service.store.listDeliveries('t1')[0]?.state, 'suppressed', '命中静默规则的告警须标记 suppressed');

  env.alerts.recordFailure({
    tenantId: 't1',
    automationId: 'auto-flaky',
    occurrenceId: 'r1',
    message: '首次失败',
    threshold: 5,
    now: clock.now,
  });
  await service.flush(clock.now);
  let d = service.store.listDeliveries('t1').find((x) => x.automationId === 'auto-flaky')!;
  assert.equal(d.state, 'retrying', '第一次 500 失败应进入 retrying 指数退避');
  assert.equal(d.attempts, 1);
  await service.flush(clock.now + 500);
  assert.equal(service.store.listDeliveries('t1').find((x) => x.id === d.id)?.attempts, 1, '退避窗口内不得提前重试');
  await service.flush(clock.now + 1000);
  d = service.store.listDeliveries('t1').find((x) => x.id === d.id)!;
  assert.equal(d.state, 'degraded', '达到 maxAttempts 后须降级 degraded 并保留本地可见性');

  failMode = false;
  const recovered = await service.retryDelivery('t1', d.id);
  assert.equal(recovered.state, 'delivered', '故障恢复后手动重发须成功');
  assert.equal(recovered.attempts, 1, '手动重发会开启新一轮重试预算并立即投递成功');

  // 超时升级：推进时钟 10 分钟后触发升级，且只升级一次
  clock.now += 10 * 60_000 + 5;
  await service.flush(clock.now);
  const afterEsc = env.alerts.get('t1', (env.alerts.list('t1', 'active')[0] ?? { id: '' }).id);
  void afterEsc;
  const escRows = service.store.listDeliveries('t1').filter((x) => x.event === 'escalated');
  assert.ok(escRows.length >= 1, '超时未确认告警应生成一次 escalated 通知');
  await service.flush(clock.now + 60_000);
  const escRows2 = service.store.listDeliveries('t1').filter((x) => x.event === 'escalated');
  assert.equal(escRows2.length, escRows.length, '同一轮超时升级不得重复通知');
});

test('免打扰跨午夜保持并结束后补发、critical 穿透、groupIntervalMs 聚合与重启后 JSON 持久化', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'w55-quiet-'));
  const cap = await startHttpCapture();
  const clock = { now: Date.UTC(2026, 11, 28, 15, 0, 0) }; // 北京 23:00
  const { service } = makeVaultAndService(dir, undefined, clock);
  t.after(() =>
    cleanupDir(dir, () => {
      cap.server.close();
      service.stop();
    }),
  );
  const ch = service.store.upsertChannel('t1', {
    name: 'Hook',
    kind: 'webhook',
    url: `http://127.0.0.1:${cap.port}/q`,
    allowPrivateUrl: true,
  });
  service.store.savePolicy('t1', {
    enabled: true,
    defaultChannelIds: [ch.id],
    quietHours: { enabled: true, start: '22:00', end: '08:00', timeZone: 'Asia/Shanghai', suppressCritical: false },
  });
  const mkAlert = (id: string, sev: 'warning' | 'critical') => ({
    id,
    tenantId: 't1',
    automationId: `job-${id}`,
    status: 'open' as const,
    severity: sev,
    occurrenceCount: 1,
    firstSeenAt: clock.now,
    lastSeenAt: clock.now,
    createdAt: clock.now,
    updatedAt: clock.now,
    message: `详情 ${id}`,
  });
  service.enqueueAlert(mkAlert('w1', 'warning'), 'firing');
  await service.flush(clock.now);
  assert.equal(service.store.listDeliveries('t1')[0]?.state, 'quiet_held', '夜间 warning 须挂起为 quiet_held');

  service.enqueueAlert(mkAlert('c1', 'critical'), 'firing');
  await service.flush(clock.now);
  assert.equal(cap.requests.length, 1, 'critical 告警须穿透免打扰立即送达');
  assert.equal(service.store.listDeliveries('t1').find((d) => d.alertId === 'c1')?.state, 'delivered');

  clock.now = Date.UTC(2026, 11, 29, 0, 30, 0); // 北京 08:30 免打扰结束
  await service.flush(clock.now);
  assert.equal(service.store.listDeliveries('t1').find((d) => d.alertId === 'w1')?.state, 'delivered', '免打扰结束后自动补发');
  assert.equal(cap.requests.length, 2);

  // 分组窗口聚合：同一渠道 2 条告警在窗口到期后合并为 1 次 HTTP
  service.store.savePolicy('t1', { groupIntervalMs: 60_000 });
  service.enqueueAlert(mkAlert('g1', 'warning'), 'firing');
  service.enqueueAlert(mkAlert('g2', 'warning'), 'firing');
  await service.flush(clock.now);
  assert.equal(cap.requests.length, 2, '聚合窗口内不应立即发送');
  clock.now += 61_000;
  await service.flush(clock.now);
  assert.equal(cap.requests.length, 3, '窗口到期后 2 条聚合为 1 次 HTTP');
  const mergedBody = String((cap.requests.at(-1)!.body as { text?: string }).text ?? '');
  assert.ok(mergedBody.includes('以下 2 条通知合并发送'), `聚合正文须标注合并条数：${mergedBody.slice(0, 60)}`);

  const reopened = makeVaultAndService(dir).service;
  assert.equal(
    reopened.store.listDeliveries('t1').filter((d: { state: string }) => d.state === 'delivered').length,
    4,
    '重启后持久化投递状态完整保留',
  );
  assert.ok((reopened.store.getChannel('t1', ch.id) as NotifyChannel).enabled);
});
