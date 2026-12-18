const SKELETON_CARDS = ['a', 'b'];

export default function SkillsSkeleton() {
  return (
    <div className="skills-skeleton" aria-hidden="true">
      <div className="skills-skel-band">
        <span className="skills-skel-line skills-skel-line--sm" />
        <span className="skills-skel-line skills-skel-line--lg" />
        <span className="skills-skel-line skills-skel-line--md" />
        <span className="skills-skel-search" />
      </div>
      <div className="skills-skel-grid">
        {SKELETON_CARDS.map((key) => (
          <div className="skills-skel-card" key={key}>
            <span className="skills-skel-line skills-skel-line--md" />
            <span className="skills-skel-line skills-skel-line--full" />
            <span className="skills-skel-line skills-skel-line--sm" />
          </div>
        ))}
      </div>
    </div>
  );
}
