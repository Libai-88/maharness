import { Plus } from 'lucide-react';
import type { RulesView } from '../../api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

interface Props {
  view: RulesView;
  scope: 'global' | 'project';
  file: string;
  draft: string;
  busy: boolean;
  options: string[];
  setDraft: (value: string) => void;
  pickFile: (name: string, nextScope?: 'global' | 'project') => void;
  onScopeChange: (scope: 'global' | 'project') => void;
  save: () => Promise<void>;
}

function RuleScopeField({ scope, busy, onChange }: { scope: Props['scope']; busy: boolean; onChange: Props['onScopeChange'] }) {
  return (
    <Field orientation="responsive">
      <FieldContent>
        <FieldTitle id="rules-scope-label">作用域</FieldTitle>
        <FieldDescription>选择要编辑的规则来源。</FieldDescription>
      </FieldContent>
      <ToggleGroup
        type="single"
        variant="outline"
        value={scope}
        aria-labelledby="rules-scope-label"
        disabled={busy}
        onValueChange={(next) => {
          if (next === 'project' || next === 'global') onChange(next);
        }}
      >
        <ToggleGroupItem value="project">项目</ToggleGroupItem>
        <ToggleGroupItem value="global">全局</ToggleGroupItem>
      </ToggleGroup>
    </Field>
  );
}

function RuleFileField({
  scope,
  file,
  options,
  busy,
  pickFile,
  setDraft,
}: Pick<Props, 'scope' | 'file' | 'options' | 'busy' | 'pickFile' | 'setDraft'>) {
  return (
    <Field>
      <FieldLabel htmlFor="rule-file">规则文件</FieldLabel>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={file || '__none__'}
          disabled={busy}
          onValueChange={(value) => {
            if (value !== '__none__') pickFile(value);
          }}
        >
          <SelectTrigger id="rule-file" className="min-w-0 flex-1" aria-label="规则文件">
            <SelectValue placeholder="（暂无文件）" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {options.length === 0 && <SelectItem value="__none__">（暂无文件）</SelectItem>}
              {options.map((option) => (
                <SelectItem key={option} value={option}>
                  {option}
                </SelectItem>
              ))}
              {!options.includes(file) && file && <SelectItem value={file}>{file}</SelectItem>}
            </SelectGroup>
          </SelectContent>
        </Select>
        {scope === 'global' && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              pickFile('new-rule.md', 'global');
              setDraft('');
            }}
          >
            <Plus data-icon="inline-start" />
            新建 .md
          </Button>
        )}
      </div>
    </Field>
  );
}

function RuleBodyField({ draft, busy, onChange }: { draft: string; busy: boolean; onChange: (value: string) => void }) {
  return (
    <Field>
      <FieldLabel htmlFor="rule-body">规则正文</FieldLabel>
      <Textarea
        id="rule-body"
        className="min-h-64 font-mono"
        rows={12}
        value={draft}
        disabled={busy}
        onChange={(e) => onChange(e.target.value)}
        placeholder={
          '写自然语言即可，例如：\n- 提交信息用中文，遵循 feat/fix/chore 前缀\n- 改完代码必须跑 npm run typecheck\n- 不要动 src/legacy/ 下的文件'
        }
        aria-label="规则正文"
      />
    </Field>
  );
}

export default function RuleFileCard({ view, scope, file, draft, busy, options, setDraft, pickFile, onScopeChange, save }: Props) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>提示规则</CardTitle>
        <CardDescription>当前注入 {view.promptChars} 字符 · 全局 data/rules/ 与项目规则文件共同生效。</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <RuleScopeField scope={scope} busy={busy} onChange={onScopeChange} />
          <RuleFileField scope={scope} file={file} options={options} busy={busy} pickFile={pickFile} setDraft={setDraft} />
          <RuleBodyField draft={draft} busy={busy} onChange={setDraft} />
        </FieldGroup>
      </CardContent>
      <CardFooter>
        <Button onClick={() => void save()} disabled={busy}>
          {busy && <Spinner data-icon="inline-start" />}保存规则
        </Button>
      </CardFooter>
    </Card>
  );
}
