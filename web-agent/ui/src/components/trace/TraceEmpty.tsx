/** ⑦ 空态：灰纸带上一颗空心节点 + 虚线小尾巴 */
export default function TraceEmpty({ pruned }: { pruned: boolean }) {
  return (
    <div className="rt-empty">
      <span className="rt-empty-mark" aria-hidden="true" />
      <p className="rt-empty-title">{pruned ? '运行明细已清理' : '暂无运行记录'}</p>
      <p className="rt-empty-desc">
        {pruned ? '该运行超过保留窗口，步骤明细已清理；运行审计字段仍保留。' : '发送消息后，每一步动作都会实时出现在这里。'}
      </p>
    </div>
  );
}
