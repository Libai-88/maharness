export default function TodoEmpty({ text }: { text: string }) {
  return (
    <div className="todo-empty">
      <span className="todo-empty-line" aria-hidden="true" />
      <span className="todo-empty-line todo-empty-line--short" aria-hidden="true" />
      <p>{text}</p>
    </div>
  );
}
