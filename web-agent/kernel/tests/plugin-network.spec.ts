import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { installNetworkGuard, isNetworkAllowed } from '../plugin-network';

describe('插件网络出口策略', () => {
  test('full/none 是明确的全放行与全拒绝', () => {
    assert.equal(isNetworkAllowed('example.com', 443, { mode: 'full' }), true);
    assert.equal(isNetworkAllowed('example.com', 443, { mode: 'none' }), false);
  });

  test('allowlist 支持精确主机、通配子域与端口约束', () => {
    const policy = {
      mode: 'allowlist' as const,
      allowlist: ['api.example.com', '*.trusted.dev', '127.0.0.1:8080', '[::1]:9000'],
    };
    assert.equal(isNetworkAllowed('api.example.com', 443, policy), true);
    assert.equal(isNetworkAllowed('API.EXAMPLE.COM', 443, policy), true);
    assert.equal(isNetworkAllowed('a.trusted.dev', 443, policy), true);
    assert.equal(isNetworkAllowed('a.b.trusted.dev', 443, policy), true);
    assert.equal(isNetworkAllowed('trusted.dev', 443, policy), false, '通配不匹配裸域名');
    assert.equal(isNetworkAllowed('evil-trusted.dev', 443, policy), false);
    assert.equal(isNetworkAllowed('127.0.0.1', 8080, policy), true);
    assert.equal(isNetworkAllowed('127.0.0.1', 8081, policy), false);
    assert.equal(isNetworkAllowed('::1', 9000, policy), true);
    assert.equal(isNetworkAllowed('::1', 9001, policy), false);
  });

  test('空 allowlist 默认拒绝，不做隐式放行', () => {
    assert.equal(isNetworkAllowed('example.com', 443, { mode: 'allowlist', allowlist: [] }), false);
    assert.equal(isNetworkAllowed('example.com', 443, { mode: 'allowlist' }), false);
  });

  // 守卫是进程级、一次性安装，装完会包住全局 net/http/tls，因此本条必须留在文件最后。
  test('安装后 createConnection 与原型 connect 不能绕过，允许端口照常放行', async () => {
    const server = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    installNetworkGuard({ mode: 'allowlist', allowlist: [`127.0.0.1:${port}`] });
    const denied = (run: () => unknown): boolean => {
      try {
        run();
        return false;
      } catch (error) {
        return /拒绝/.test(String(error));
      }
    };
    // 修复前 createConnection 与 new net.Socket().connect() 都不经过守卫（net.connect 是独立函数）。
    const blocked = port + 1;
    assert.equal(
      denied(() => net.connect({ host: '127.0.0.1', port: blocked })),
      true,
      'net.connect 拒绝',
    );
    assert.equal(
      denied(() => net.createConnection({ host: '127.0.0.1', port: blocked })),
      true,
      'createConnection 拒绝',
    );
    assert.equal(
      denied(() => new net.Socket().connect({ host: '127.0.0.1', port: blocked })),
      true,
      '原型 connect 拒绝',
    );
    assert.equal(
      denied(() => tls.connect({ host: '127.0.0.1', port: blocked })),
      true,
      'tls.connect 拒绝',
    );
    assert.equal(
      denied(() => http.request({ host: '127.0.0.1', port: blocked })),
      true,
      'http.request 拒绝',
    );
    assert.equal(
      denied(() => https.get({ host: '127.0.0.1', port: blocked })),
      true,
      'https.get 拒绝',
    );

    // 允许端口：Node 内部会将规范化参数数组传给原型方法，不能被误判成默认本机地址。
    const socket = net.createConnection({ host: '127.0.0.1', port });
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.once('connect', () => {
        socket.end();
        resolve();
      });
    });
    const req = http.request({ host: '127.0.0.1', port, path: '/' });
    req.on('error', () => {});
    req.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
