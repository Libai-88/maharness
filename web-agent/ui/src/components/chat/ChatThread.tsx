import { memo, useMemo } from 'react';
import { buildVirtualRows, VIRTUAL_ROW_THRESHOLD } from '../../chat/virtual-rows';
import type { ChatThreadProps } from './chat-thread-types';
import StaticChatThread from './StaticChatThread';
import VirtualChatThread from './VirtualChatThread';

/**
 * 短会话走 MessageScroller 完整 DOM（保护落点/大纲/依赖选择器的既有行为）；
 * 超过阈值的会话启用绝对定位虚拟滚动，只挂载视口附近的行。
 * memo 隔离输入框打字重渲：仅时间线数据或回调变化时更新消息列表。
 */
function ChatThread(props: ChatThreadProps) {
  const rows = useMemo(
    () => buildVirtualRows(props.timeline, props.hasEarlierMessages === true),
    [props.timeline, props.hasEarlierMessages],
  );
  if (rows.length <= VIRTUAL_ROW_THRESHOLD) return <StaticChatThread {...props} />;
  return <VirtualChatThread {...props} rows={rows} />;
}

export default memo(ChatThread);
