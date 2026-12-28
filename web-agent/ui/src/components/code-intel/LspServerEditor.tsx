// ui/src/components/code-intel/LspServerEditor.tsx —— 新增/编辑单个 language server 的内联表单。
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { LspHandshakeResponse } from '../../generated/contracts';
import { Notice } from '../settings-common';
import LspHandshakeNotice from './LspHandshakeNotice';
import type { LspServerDraft } from './lsp-draft';

interface LspServerEditorProps {
  editing: { original?: string; draft: LspServerDraft };
  busy: boolean;
  error: string;
  testing: boolean;
  result: LspHandshakeResponse | null;
  onChange: (draft: LspServerDraft) => void;
  onSave: () => void;
  onCancel: () => void;
  onTest: () => void;
}

type EditorInputsProps = Pick<LspServerEditorProps, 'editing' | 'busy' | 'onChange'>;

function EditorIdentityFields({ editing, busy, onChange }: EditorInputsProps) {
  const { draft, original } = editing;
  const patch = (changes: Partial<LspServerDraft>) => onChange({ ...draft, ...changes });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field>
        <FieldLabel htmlFor="lsp-server-name">名称</FieldLabel>
        <Input
          id="lsp-server-name"
          data-testid="lsp-field-name"
          value={draft.name}
          placeholder="例如 typescript"
          disabled={busy || !!original}
          onChange={(event) => patch({ name: event.target.value })}
        />
        <FieldDescription>
          {original ? '已有服务器不可改名；如需改名请新增后删除旧项。' : '字母数字开头，可含 . _ -，最多 32 字符。'}
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="lsp-server-command">启动命令</FieldLabel>
        <Input
          id="lsp-server-command"
          data-testid="lsp-field-command"
          value={draft.command}
          placeholder="例如 typescript-language-server"
          disabled={busy}
          onChange={(event) => patch({ command: event.target.value })}
        />
        <FieldDescription>本机可执行文件名或绝对路径（stdio 模式）。</FieldDescription>
      </Field>
    </div>
  );
}

function EditorDetailFields({ editing, busy, onChange }: EditorInputsProps) {
  const { draft } = editing;
  const patch = (changes: Partial<LspServerDraft>) => onChange({ ...draft, ...changes });
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="lsp-server-extensions">扩展名</FieldLabel>
          <Input
            id="lsp-server-extensions"
            data-testid="lsp-field-extensions"
            value={draft.extensionsText}
            placeholder=".ts, .tsx, .js"
            disabled={busy}
            onChange={(event) => patch({ extensionsText: event.target.value })}
          />
          <FieldDescription>逗号或空格分隔，自动补点并转小写。</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="lsp-server-options">初始化选项（可选 JSON）</FieldLabel>
          <Input
            id="lsp-server-options"
            data-testid="lsp-field-options"
            value={draft.optionsText}
            placeholder='{"typescript": {"tsdk": "./node_modules/typescript/lib"}}'
            disabled={busy}
            onChange={(event) => patch({ optionsText: event.target.value })}
          />
          <FieldDescription>对应 LSP initializationOptions，留空则不发送。</FieldDescription>
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="lsp-server-args">启动参数</FieldLabel>
        <Textarea
          id="lsp-server-args"
          data-testid="lsp-field-args"
          rows={2}
          value={draft.argsText}
          placeholder={'每行一个参数，例如：\n--stdio'}
          disabled={busy}
          onChange={(event) => patch({ argsText: event.target.value })}
        />
        <FieldDescription>按行传入，不经过 shell 解析；留空表示没有参数。</FieldDescription>
      </Field>
    </>
  );
}

function EditorInputs(props: EditorInputsProps) {
  return (
    <FieldGroup>
      <EditorIdentityFields {...props} />
      <EditorDetailFields {...props} />
    </FieldGroup>
  );
}

function EditorActions({
  busy,
  testing,
  onSave,
  onCancel,
  onTest,
}: Pick<LspServerEditorProps, 'busy' | 'testing' | 'onSave' | 'onCancel' | 'onTest'>) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" data-testid="lsp-save" disabled={busy} onClick={onSave}>
        保存配置
      </Button>
      <Button type="button" size="sm" variant="outline" data-testid="lsp-test-draft" disabled={busy || testing} onClick={onTest}>
        {testing ? '测试中…' : '测试命令与握手'}
      </Button>
      <Button type="button" size="sm" variant="ghost" data-testid="lsp-cancel" disabled={busy} onClick={onCancel}>
        取消
      </Button>
    </div>
  );
}

export default function LspServerEditor({
  editing,
  busy,
  error,
  testing,
  result,
  onChange,
  onSave,
  onCancel,
  onTest,
}: LspServerEditorProps) {
  return (
    <section
      className="rounded-xl border border-border/80 bg-muted/30 p-4"
      data-testid="lsp-server-editor"
      aria-label="编辑 language server"
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{editing.original ? `编辑 ${editing.original}` : '新增 language server'}</span>
        <BadgeHint>仅本机 stdio 进程</BadgeHint>
      </div>
      <EditorInputs editing={editing} busy={busy} onChange={onChange} />
      {error && (
        <div className="mt-3">
          <Notice ok={false}>{error}</Notice>
        </div>
      )}
      {result && (
        <div className="mt-3">
          <LspHandshakeNotice result={result} testId="lsp-draft-result" />
        </div>
      )}
      <div className="mt-3">
        <EditorActions busy={busy} testing={testing} onSave={onSave} onCancel={onCancel} onTest={onTest} />
      </div>
    </section>
  );
}

function BadgeHint({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground">{children}</span>;
}
