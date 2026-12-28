import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSdkCompatibility, SDK_COMPAT_MATRIX } from '../compat';

describe('SDK 版本兼容矩阵', () => {
  test('当前 1.0.x SDK 接受 0.11+ 服务端与 Node 20+', () => {
    const ok = checkSdkCompatibility({ serverVersion: '0.11.0', nodeVersion: 'v22.14.0' });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.issues, []);
    assert.equal(ok.nodeMajor, 22);
  });

  test('过低服务端/Node 或无效版本给出可读问题列表', () => {
    const old = checkSdkCompatibility({ serverVersion: '0.10.9', nodeVersion: 'v18.19.0' });
    assert.equal(old.ok, false);
    assert.ok(old.issues.some((issue) => issue.includes('Node >= 20')));
    assert.ok(old.issues.some((issue) => issue.includes('不在 SDK')));
    const major = checkSdkCompatibility({ serverVersion: '1.0.0', nodeVersion: 'v22.0.0' });
    assert.equal(major.ok, false);
    const bad = checkSdkCompatibility({ serverVersion: 'nightly', nodeVersion: 'v22.0.0', sdkVersion: 'x' });
    assert.equal(bad.issues.filter((issue) => issue.includes('格式无效')).length, 2);
    assert.ok(SDK_COMPAT_MATRIX[0].features.includes('headless'));
  });
});
