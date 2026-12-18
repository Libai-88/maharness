import type { Note, Project } from '../../../../plugins/workbench/model';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Choice, type Localize } from './shared';

function SectionHead({ no, children }: { no: string; children: string }) {
  return (
    <p className="wb-editor-section-head">
      <b aria-hidden>{no}</b>
      <span>{children}</span>
    </p>
  );
}

export function TagsField({
  L,
  fieldId,
  tags,
  setTags,
}: {
  L: Localize;
  fieldId: (name: string) => string;
  tags: string;
  setTags: (value: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={fieldId('tags')}>{L('标签', 'Tags')}</FieldLabel>
      <Input id={fieldId('tags')} value={tags} onChange={(event) => setTags(event.target.value)} />
      <FieldDescription>{L('以逗号或 # 分隔', 'Separate with commas or #')}</FieldDescription>
    </Field>
  );
}

export function NoteFields({
  L,
  fieldId,
  attempted,
  valid,
  note,
  setNote,
  tags,
  setTags,
}: {
  L: Localize;
  fieldId: (name: string) => string;
  attempted: boolean;
  valid: boolean;
  note: Note;
  setNote: (next: Note) => void;
  tags: string;
  setTags: (value: string) => void;
}) {
  return (
    <>
      <section className="wb-editor-section">
        <SectionHead no="01">{L('内容', 'CONTENT')}</SectionHead>
        <Field data-invalid={attempted && !valid}>
          <FieldLabel htmlFor={fieldId('text')}>{L('内容', 'Content')}</FieldLabel>
          <Textarea
            id={fieldId('text')}
            value={note.text}
            onChange={(event) => setNote({ ...note, text: event.target.value })}
            rows={9}
            maxLength={1200}
            required
            autoFocus
            aria-invalid={attempted && !valid}
          />
        </Field>
      </section>
      <section className="wb-editor-section">
        <SectionHead no="02">{L('标签', 'TAGS')}</SectionHead>
        <TagsField L={L} fieldId={fieldId} tags={tags} setTags={setTags} />
      </section>
    </>
  );
}

export function ProjectFields({
  L,
  fieldId,
  project,
  setProject,
}: {
  L: Localize;
  fieldId: (name: string) => string;
  project: Project;
  setProject: (next: Project) => void;
}) {
  return (
    <>
      <section className="wb-editor-section">
        <SectionHead no="01">{L('基本信息', 'BASICS')}</SectionHead>
        <Field>
          <FieldLabel htmlFor={fieldId('name')}>{L('项目名称', 'Project name')}</FieldLabel>
          <Input
            id={fieldId('name')}
            value={project.name}
            onChange={(event) => setProject({ ...project, name: event.target.value })}
            required
            autoFocus
          />
        </Field>
        <Field>
          <FieldLabel>{L('状态', 'Status')}</FieldLabel>
          <Choice
            label={L('状态', 'Status')}
            value={project.status}
            onChange={(status) => setProject({ ...project, status })}
            options={[
              ['active', L('进行中', 'Active')],
              ['blocked', L('受阻', 'Blocked')],
              ['done', L('已完成', 'Done')],
            ]}
          />
        </Field>
      </section>
      <section className="wb-editor-section">
        <SectionHead no="02">{L('进展', 'PROGRESS')}</SectionHead>
        {(['stage', 'next', 'blocker'] as const).map((key, index) => (
          <Field key={key}>
            <FieldLabel htmlFor={fieldId(key)}>
              {[L('当前阶段', 'Current stage'), L('下一步', 'Next step'), L('阻塞原因', 'Blocker')][index]}
            </FieldLabel>
            <Textarea
              id={fieldId(key)}
              value={project[key]}
              onChange={(event) => setProject({ ...project, [key]: event.target.value })}
              rows={2}
            />
          </Field>
        ))}
      </section>
    </>
  );
}
