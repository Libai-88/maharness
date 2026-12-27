import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { mcpAdminApi, type PromptTemplate } from '../../mcp-admin-api';

export type TemplateDraft = { id?: string; title: string; description: string; content: string; tagsText: string };

function extractVars(content: string): string[] {
  const names = new Set<string>();
  for (const m of content.matchAll(/\{\{\s*([A-Za-z0-9_一-龥-]+)\s*\}\}/g)) names.add(m[1]);
  return [...names];
}

interface EditorProps {
  draft: TemplateDraft;
  busy: boolean;
  onChange: (d: TemplateDraft) => void;
  onSave: () => void;
  onCancel: () => void;
}

export function TemplateEditor({ draft, busy, onChange, onSave, onCancel }: EditorProps) {
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/20 p-3" data-testid="mcp-template-editor">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <Input
          aria-label="模板标题"
          value={draft.title}
          onChange={(e) => onChange({ ...draft, title: e.target.value })}
          placeholder="模板标题（如：PR 代码审查清单）"
        />
        <Input
          aria-label="模板标签"
          value={draft.tagsText}
          onChange={(e) => onChange({ ...draft, tagsText: e.target.value })}
          placeholder="标签（逗号分隔，如：开发, 审查）"
        />
      </div>
      <Input
        aria-label="模板说明"
        placeholder="说明（可选）"
        value={draft.description}
        onChange={(e) => onChange({ ...draft, description: e.target.value })}
      />
      <Textarea
        aria-label="模板正文"
        rows={4}
        className="font-mono text-xs"
        value={draft.content}
        onChange={(e) => onChange({ ...draft, content: e.target.value })}
        placeholder="请审查 {{file}}，重点关注 {{focus}} 风险。（使用 {{变量名}} 占位）"
      />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          取消
        </Button>
        <Button type="button" size="sm" disabled={busy || !draft.title.trim() || !draft.content.trim()} onClick={onSave}>
          {draft.id ? '保存修改' : '创建模板'}
        </Button>
      </div>
    </div>
  );
}

function RenderVarsInputs({
  vars,
  values,
  setValues,
}: {
  vars: string[];
  values: Record<string, string>;
  setValues: (v: Record<string, string>) => void;
}) {
  if (vars.length === 0) return <p className="text-muted-foreground">该模板没有 {'{{变量}}'} 占位符。</p>;
  return (
    <>
      {vars.map((v) => (
        <div key={v} className="flex items-center gap-2">
          <Label htmlFor={`var-${v}`} className="w-28 shrink-0 font-mono">
            {v}
          </Label>
          <Input id={`var-${v}`} value={values[v] ?? ''} onChange={(e) => setValues({ ...values, [v]: e.target.value })} />
        </div>
      ))}
    </>
  );
}

export function RenderPanel({ template, onClose }: { template: PromptTemplate; onClose: () => void }) {
  const vars = extractVars(template.content);
  const [values, setValues] = useState<Record<string, string>>({});
  const [output, setOutput] = useState('');
  const [rendering, setRendering] = useState(false);
  async function render() {
    if (rendering) return;
    setRendering(true);
    try {
      const res = await mcpAdminApi.renderTemplate(template.id, values);
      setOutput(res.text);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setRendering(false);
    }
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 text-xs" data-testid="mcp-template-render-panel">
      <div className="flex items-center justify-between">
        <span className="font-medium">渲染变量：{template.title}</span>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          收起
        </Button>
      </div>
      <RenderVarsInputs vars={vars} values={values} setValues={setValues} />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" disabled={rendering} onClick={() => void render()}>
          生成预览
        </Button>
        {output ? (
          <Button
            type="button"
            size="sm"
            onClick={() => void navigator.clipboard?.writeText(output).then(() => toast.success('已复制到剪贴板'))}
          >
            复制结果
          </Button>
        ) : null}
      </div>
      {output ? <Textarea readOnly aria-label="模板渲染结果" rows={4} className="font-mono" value={output} /> : null}
    </div>
  );
}
