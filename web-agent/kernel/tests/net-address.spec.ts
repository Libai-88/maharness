/**
 * kernel/tests/net-address.spec.ts —— SSRF 地址判定的单一事实源回归
 *
 * 这组用例的作用不是"再测一遍 core/search"，而是把三件事钉住：
 *  ① 判定只有一份实现：`core/search` 与 `server/http/security` 必须 re-export 同一批函数，
 *     任何一侧重新定义网段表/还原规则，本文件立刻失败；
 *  ② 表驱动覆盖 IPv4 保留段与 IPv4-mapped / IPv4-compatible / 6to4 / NAT64 的内嵌还原；
 *  ③ `allowsPrivateUrls` 的部署模式语义（local/trusted 放行、remote 需显式开关）。
 *
 * 全部用 IP 字面量：不做 DNS、不碰外网。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { allowsPrivateUrls, embeddedIpv4, ipv4ToNumber, ipv6ToGroups, isPrivateAddress, isReservedIpv4 } from '../net-address';
import { isPrivateAddress as searchIsPrivateAddress, ipv4ToNumber as searchIpv4ToNumber } from '../../core/search/index';
import { isPrivateAddress as serverIsPrivateAddress, ipv4ToNumber as serverIpv4ToNumber } from '../../server/http/security';
import { isPrivateHostAddress as mcpIsPrivateHostAddress } from '../../core/mcp/security';

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const PRIVATE = [
  '127.0.0.1',
  '127.1.0.0',
  '10.0.0.1',
  '100.64.0.1',
  '169.254.169.254',
  '172.16.0.1',
  '192.0.0.1',
  '192.88.99.1',
  '192.168.1.1',
  '198.18.0.1',
  '224.0.0.1',
  '240.0.0.1',
  '255.255.255.255',
  '0.0.0.0',
  '[::1]',
  '::ffff:127.0.0.1',
  '::ffff:7f00:1',
  '::7f00:1',
  '2002:7f00:1::',
  '64:ff9b::7f00:1',
  'fe80::1',
  'fe90::1',
  'febf::1',
  'fc00::1',
  'ff00::1',
  'fec0::1',
  '100::1',
  '2001::1', // Teredo 2001:0000::/32：外层在 2000::/3 内，必须整段拒绝
  '2001:0:4136:e378:8000:63bf:3fff:fdd2', // 真实 Teredo 地址形态
];

const PUBLIC = ['8.8.8.8', '1.2.3.4', '93.184.216.34', '2001:4860:4860::8888', '2600::1', '[2001:db8::1]'];

// 已知边界：2000::/3 内的特殊用途前缀（2001:2::/48 benchmarking 等）按「全局单播」放行。
// 这是刻意取舍——逐段列举反而容易漏一段，宁可只拦 2000::/3 之外；要收紧需单独评审。
const KNOWN_GLOBAL_UNICAST_SPECIAL = ['2001:2::1'];

describe('net-address：私网/保留判定', () => {
  for (const ip of PRIVATE) {
    it(`拒绝 ${ip}`, () => assert.equal(isPrivateAddress(ip), true));
  }
  for (const ip of PUBLIC) {
    it(`放行 ${ip}`, () => assert.equal(isPrivateAddress(ip), false));
  }

  it('非法/无法解析一律 fail-closed', () => {
    assert.equal(isPrivateAddress('not-an-ip'), true);
    assert.equal(isPrivateAddress(''), true);
    assert.equal(isPrivateAddress('0x7f.0.0.1'), true);
    assert.equal(isPrivateAddress('2130706433'), true);
  });

  it('2000::/3 内的特殊用途前缀仍按全局单播放行（已知取舍）', () => {
    for (const ip of KNOWN_GLOBAL_UNICAST_SPECIAL) assert.equal(isPrivateAddress(ip), false);
  });

  it('IPv4 解析只认四段十进制', () => {
    assert.equal(ipv4ToNumber('255.255.255.255'), 0xffff_ffff);
    assert.equal(ipv4ToNumber('127.0.0.1'), 0x7f00_0001);
    assert.equal(ipv4ToNumber('127.1'), null);
    assert.equal(ipv4ToNumber('127.0.0.256'), null);
    assert.equal(ipv4ToNumber('0x7f.0.0.1'), null);
  });

  it('IPv6 逐组解析覆盖压缩与 zone id', () => {
    assert.deepEqual(ipv6ToGroups('::1'), [0, 0, 0, 0, 0, 0, 0, 1]);
    assert.deepEqual(ipv6ToGroups('fe80::1%eth0'), [0xfe80, 0, 0, 0, 0, 0, 0, 1]);
    assert.deepEqual(ipv6ToGroups('::ffff:127.0.0.1'), [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
    assert.equal(ipv6ToGroups('::1::2'), null);
    assert.equal(ipv6ToGroups('1.2.3.4.5.6.7.8'), null);
  });

  it('内嵌 IPv4 四类转换都能还原', () => {
    const mapped = ipv6ToGroups('::ffff:7f00:1');
    assert.ok(mapped);
    assert.equal(embeddedIpv4(mapped), 0x7f00_0001);
    const sixToFour = ipv6ToGroups('2002:7f00:1::');
    assert.ok(sixToFour);
    assert.equal(embeddedIpv4(sixToFour), 0x7f00_0001);
    const nat64 = ipv6ToGroups('64:ff9b::7f00:1');
    assert.ok(nat64);
    assert.equal(embeddedIpv4(nat64), 0x7f00_0001);
    const plain = ipv6ToGroups('2001:4860:4860::8888');
    assert.ok(plain);
    assert.equal(embeddedIpv4(plain), null);
  });

  it('isReservedIpv4 与网段表一致', () => {
    assert.equal(isReservedIpv4(0x0a00_0001), true);
    assert.equal(isReservedIpv4(0x0808_0808), false);
  });
});

describe('net-address：两侧调用方共用同一实现', () => {
  it('core/search、server/http/security 与 core/mcp/security 的判定结果逐个对齐', () => {
    for (const ip of [...PRIVATE, ...PUBLIC, 'not-an-ip']) {
      assert.equal(searchIsPrivateAddress(ip), isPrivateAddress(ip), `core/search 漂移: ${ip}`);
      assert.equal(serverIsPrivateAddress(ip), isPrivateAddress(ip), `server/security 漂移: ${ip}`);
      assert.equal(mcpIsPrivateHostAddress(ip), isPrivateAddress(ip), `core/mcp 漂移: ${ip}`);
    }
    assert.equal(searchIpv4ToNumber('127.0.0.1'), ipv4ToNumber('127.0.0.1'));
    assert.equal(serverIpv4ToNumber('127.0.0.1'), ipv4ToNumber('127.0.0.1'));
  });

  it('三个调用方源码不再各自维护网段表', () => {
    const forbidden = /0x6440_0000|0x0064\s*&&/;
    for (const rel of ['core/search/index.ts', 'server/http/security.ts', 'core/mcp/security.ts']) {
      const text = readFileSync(`${PROJECT_ROOT}${rel}`, 'utf8');
      assert.ok(!forbidden.test(text), `${rel} 又出现了第二份网段表/还原规则，应改 kernel/net-address.ts`);
      assert.ok(text.includes('kernel/core-sdk/content') || text.includes('kernel/net-address'), `${rel} 未引用单一事实源`);
    }
  });
});

describe('net-address：私网豁免随部署模式', () => {
  it('local/trusted 默认放行本机网关', () => {
    assert.equal(allowsPrivateUrls({} as NodeJS.ProcessEnv), true);
    assert.equal(allowsPrivateUrls({ MAHARNESS_MODE: 'local' } as NodeJS.ProcessEnv), true);
    assert.equal(allowsPrivateUrls({ MAHARNESS_MODE: 'trusted' } as NodeJS.ProcessEnv), true);
  });

  it('remote 默认拦截，只认显式 AGENT_ALLOW_PRIVATE_URLS=1', () => {
    assert.equal(allowsPrivateUrls({ MAHARNESS_MODE: 'remote' } as NodeJS.ProcessEnv), false);
    assert.equal(allowsPrivateUrls({ MAHARNESS_MODE: 'remote', AGENT_ALLOW_PRIVATE_URLS: 'true' } as NodeJS.ProcessEnv), false);
    assert.equal(allowsPrivateUrls({ MAHARNESS_MODE: 'remote', AGENT_ALLOW_PRIVATE_URLS: '1' } as NodeJS.ProcessEnv), true);
  });
});
