import { describe, expect, it } from 'vitest';
import { orbMotion } from '../../lib/thinking-orb/motion';
import { isSearchingActivity, sessionOrbState } from '../status-orb';

describe('会话状态球映射', () => {
  it('离线时保持安静，不显示运行态', () => {
    expect(sessionOrbState({ liveState: 'down', streaming: true, activity: '正在查资料…', awaitingUser: true })).toBe('idle');
  });

  it('等待用户审批时转为聆听态，优先于流式活动', () => {
    expect(sessionOrbState({ liveState: 'open', streaming: true, activity: '正在动笔写…', awaitingUser: true })).toBe('listening');
    expect(sessionOrbState({ liveState: 'open', streaming: false, activity: null, awaitingUser: true })).toBe('listening');
  });

  it('流式工具活动区分搜索与思考', () => {
    for (const activity of ['正在查资料…', '正在打开网页…', '正在检索文献…', '正在细看文件…', '正在翻记忆…']) {
      expect(isSearchingActivity(activity)).toBe(true);
      expect(sessionOrbState({ liveState: 'open', streaming: true, activity })).toBe('searching');
    }
    for (const activity of [null, '', '正在动笔写…', '正在敲命令…', '正在等帮手干完活…']) {
      expect(isSearchingActivity(activity)).toBe(false);
      expect(sessionOrbState({ liveState: 'open', streaming: true, activity })).toBe('thinking');
    }
  });

  it('空闲时回到待机态', () => {
    expect(sessionOrbState({ liveState: 'open', streaming: false, activity: null })).toBe('idle');
  });

  it('主题颜色直接解析 hex/rgb，不再依赖 canvas getImageData', () => {
    expect(orbMotion.rgbTuple('#4f7767')).toEqual([79, 119, 103, 1]);
    expect(orbMotion.rgbTuple('#fff')).toEqual([255, 255, 255, 1]);
    expect(orbMotion.rgbTuple('#0f08')).toEqual([0, 255, 0, 136 / 255]);
    expect(orbMotion.rgbTuple('rgb(28 28 30)')).toEqual([28, 28, 30, 1]);
    expect(orbMotion.rgbTuple('rgba(10, 20, 30, 0.5)')).toEqual([10, 20, 30, 0.5]);
    expect(orbMotion.rgbTuple('rgb(100% 0% 50% / 25%)')).toEqual([255, 0, 127.5, 0.25]);
  });
});
