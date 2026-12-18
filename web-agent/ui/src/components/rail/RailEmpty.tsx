/**
 * RailEmpty.tsx —— 还没有对话时的空白目录页
 *
 * 三条长短不一的虚线当目录空白行，原文案一字不改。
 */
export default function RailEmpty() {
  return (
    <div className="ms-empty">
      <span className="ms-empty-rule" aria-hidden="true" />
      <span className="ms-empty-rule" aria-hidden="true" />
      <span className="ms-empty-rule" aria-hidden="true" />
      <p className="ms-empty-title">还没有对话</p>
      <p className="ms-empty-desc">点击「新会话」开始。</p>
    </div>
  );
}
