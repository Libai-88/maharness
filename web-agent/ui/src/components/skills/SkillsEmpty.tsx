export default function SkillsEmpty({ keyword, query }: { keyword: string; query: string }) {
  return (
    <div className="skills-empty" data-testid="skills-empty">
      <div className="skills-empty-drawer" aria-hidden="true">
        <span className="skills-empty-slot" />
        <span className="skills-empty-slot" />
      </div>
      <p className="skills-empty-title">{keyword ? '没有匹配的技能' : '暂无已安装技能'}</p>
      <p className="skills-empty-desc">
        {keyword ? `没有找到「${query.trim()}」，换个关键词试试。` : '从技能市场安装，或同步技能锁文件。'}
      </p>
    </div>
  );
}
