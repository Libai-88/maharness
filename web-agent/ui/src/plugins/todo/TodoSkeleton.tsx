export default function TodoSkeleton() {
  return (
    <div className="todo-skeleton" data-testid="todo-skeleton" aria-hidden="true">
      {[0, 1, 2].map((row) => (
        <div key={row} className="todo-skeleton-row">
          <span className="todo-skeleton-due" />
          <div className="todo-skeleton-lines">
            <span className="todo-skeleton-title" />
            <span className="todo-skeleton-meta" />
          </div>
        </div>
      ))}
    </div>
  );
}
