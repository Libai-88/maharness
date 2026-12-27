import net from 'node:net';
import tls from 'node:tls';
import { lookup } from 'node:dns/promises';
import { isPrivateAddress } from '../http/security';

export interface SmtpSendOptions {
  host: string;
  port: number;
  secure: boolean;
  startTls: boolean;
  allowPrivateHost: boolean;
  allowSelfSigned: boolean;
  username?: string;
  password?: string;
  timeoutMs: number;
}

export interface SmtpMailPayload {
  from: string;
  to: string[];
  subject: string;
  text: string;
}

function encodeHeader(value: string): string {
  const clean = value.replace(/[\r\n]+/g, ' ').trim();
  return /[^\x20-\x7e]/.test(clean) ? `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=` : clean;
}

function encodeBody(text: string): string {
  const b64 = Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64');
  return b64.match(/.{1,76}/g)?.join('\r\n') ?? '';
}

export function buildRawMessage(mail: SmtpMailPayload): string {
  return [
    `From: ${encodeHeader(mail.from)}`,
    `To: ${mail.to.join(', ')}`,
    `Subject: ${encodeHeader(mail.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    encodeBody(mail.text),
    '.',
  ].join('\r\n');
}

/** SMTP SSRF 防护：校验主机名合法且无命令注入，解析 DNS 后默认拒绝私网/环回/链路本地地址。 */
export async function assertSmtpHostAllowed(host: string, allowPrivate: boolean): Promise<void> {
  if (!/^[a-zA-Z0-9.:-]+$/.test(host) || host.length > 253 || !host) {
    throw new Error('SMTP 主机名格式无效');
  }
  const bare = host.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(bare) ? [bare] : (await lookup(bare, { all: true, verbatim: true })).map((a) => a.address);
  if (!addresses.length) throw new Error('SMTP 主机无法解析');
  if (!allowPrivate && addresses.some((ip) => isPrivateAddress(ip))) {
    throw new Error('SMTP 目标为内网/环回地址，需显式开启 allowPrivateHost 后才允许连接');
  }
}

class SmtpSession {
  private socket: net.Socket | tls.TLSSocket;
  private buffer = '';
  private lines: string[] = [];
  private waiter?: { resolve: (line: string) => void; reject: (err: Error) => void };

  constructor(private readonly opts: SmtpSendOptions) {
    this.socket = opts.secure
      ? tls.connect({
          host: opts.host,
          port: opts.port,
          servername: net.isIP(opts.host) ? undefined : opts.host,
          rejectUnauthorized: !opts.allowSelfSigned,
        })
      : net.connect({ host: opts.host, port: opts.port });
    this.bindSocket(this.socket);
    this.socket.setTimeout(opts.timeoutMs, () => this.fail(new Error('SMTP 操作超时')));
  }

  private bindSocket(sock: net.Socket | tls.TLSSocket): void {
    sock.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      for (;;) {
        const idx = this.buffer.indexOf('\r\n');
        if (idx < 0) break;
        const line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 2);
        if (this.waiter) {
          const w = this.waiter;
          this.waiter = undefined;
          w.resolve(line);
        } else {
          this.lines.push(line);
        }
      }
    });
    sock.on('error', (err: Error) => this.fail(err));
    sock.on('close', () => this.fail(new Error('SMTP 连接已关闭')));
  }

  private fail(err: Error): void {
    this.lines = [];
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = undefined;
      w.reject(err);
    }
  }

  private nextLine(): Promise<string> {
    if (this.lines.length) return Promise.resolve(this.lines.shift()!);
    return new Promise<string>((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }

  private async readReply(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    for (let i = 0; i < 50; i++) {
      const line = await this.nextLine();
      lines.push(line);
      if (/^\d{3} /.test(line)) return { code: Number(line.slice(0, 3)), lines };
    }
    throw new Error('SMTP 响应格式异常');
  }

  private async cmd(label: string, command: string, expected: number[]): Promise<void> {
    this.socket.write(`${command}\r\n`);
    const res = await this.readReply();
    if (!expected.includes(res.code)) throw new Error(`SMTP ${label} 被拒绝（响应码 ${res.code}）`);
  }

  private async upgradeStartTls(): Promise<void> {
    await this.cmd('STARTTLS', 'STARTTLS', [220]);
    this.socket.removeAllListeners();
    const wrapped = tls.connect({
      socket: this.socket,
      servername: net.isIP(this.opts.host) ? undefined : this.opts.host,
      rejectUnauthorized: !this.opts.allowSelfSigned,
    });
    this.socket = wrapped;
    this.buffer = '';
    this.lines = [];
    this.bindSocket(wrapped);
    wrapped.setTimeout(this.opts.timeoutMs, () => this.fail(new Error('SMTP STARTTLS 握手超时')));
    await new Promise<void>((resolve, reject) => {
      wrapped.once('secureConnect', () => resolve());
      wrapped.once('error', (err: Error) => reject(err));
    });
  }

  async run(mail: SmtpMailPayload): Promise<void> {
    const greeting = await this.readReply();
    if (greeting.code !== 220) throw new Error(`SMTP 服务拒绝连接（响应码 ${greeting.code}）`);
    await this.cmd('EHLO', 'EHLO maharness.local', [250]);
    if (!this.opts.secure && this.opts.startTls) {
      await this.upgradeStartTls();
      await this.cmd('EHLO', 'EHLO maharness.local', [250]);
    }
    if (this.opts.username) {
      await this.cmd('AUTH', 'AUTH LOGIN', [334]);
      await this.cmd('USERNAME', Buffer.from(this.opts.username).toString('base64'), [334]);
      if (this.opts.password) await this.cmd('PASSWORD', Buffer.from(this.opts.password).toString('base64'), [235, 503]);
    }
    await this.cmd('MAIL', `MAIL FROM:<${mail.from.replace(/[<>\r\n]/g, '')}>`, [250]);
    for (const rcpt of mail.to) {
      await this.cmd('RCPT', `RCPT TO:<${rcpt.replace(/[<>\r\n]/g, '')}>`, [250, 251]);
    }
    await this.cmd('DATA', 'DATA', [354]);
    await this.cmd('BODY', buildRawMessage(mail), [250]);
    this.socket.write('QUIT\r\n');
    this.destroy();
  }

  destroy(): void {
    this.socket.removeAllListeners();
    this.socket.destroy();
  }
}

export async function sendSmtpMail(opts: SmtpSendOptions, mail: SmtpMailPayload): Promise<void> {
  if (!mail.to.length) throw new Error('SMTP 至少需要一个收件人');
  await assertSmtpHostAllowed(opts.host, opts.allowPrivateHost);
  const session = new SmtpSession(opts);
  try {
    await session.run(mail);
  } catch (error) {
    session.destroy();
    throw error;
  }
}
