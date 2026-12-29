import type { MaterialCapabilities } from '../../material-api';
import OcrBuiltinModels from './OcrBuiltinModels';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

type Status = 'ready' | 'warn' | 'off' | 'pending';

function ocrCapabilityLabel(state: MaterialCapabilities | undefined, available: boolean) {
  if (!available) return { value: '未配置', status: 'off' as Status };
  const builtin = Boolean(state?.ocr.builtin?.installed);
  const external = Boolean(state?.ocr.config.command);
  if (builtin && !external) return { value: '内置 RapidOCR 已就绪', status: 'ready' as Status };
  return { value: '已配置，待实际识别确认', status: 'warn' as Status };
}

function capabilityText(state: MaterialCapabilities | undefined) {
  const img = ocrCapabilityLabel(state, Boolean(state?.ocr.image));
  const pdf = ocrCapabilityLabel(state, Boolean(state?.ocr.pdf));
  return [
    {
      label: '文档',
      value: state ? (state.document ? '可用' : '插件未启用') : '检测中',
      status: (state ? (state.document ? 'ready' : 'off') : 'pending') as Status,
    },
    {
      label: '联网搜索',
      value: state ? (state.search ? '已启用' : '未启用') : '检测中',
      status: (state ? (state.search ? 'ready' : 'off') : 'pending') as Status,
    },
    { label: '图片 OCR', value: img.value, status: img.status },
    { label: '扫描 PDF', value: pdf.value, status: pdf.status },
  ];
}

function CapabilityGrid({ state }: { state?: MaterialCapabilities }) {
  return (
    <div className="settings-capability-grid">
      {capabilityText(state).map((item) => (
        <div key={item.label} className="settings-capability-tile" data-status={item.status}>
          <span className="settings-capability-dot" aria-hidden="true" />
          <span className="settings-capability-text">
            {item.label}：{item.value}
          </span>
        </div>
      ))}
    </div>
  );
}

interface OcrInputFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  description?: string;
  placeholder?: string;
}

function OcrInputField({ id, label, value, onChange, description, placeholder }: OcrInputFieldProps) {
  return (
    <div className="settings-ocr-field">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input id={id} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
      {description && <FieldDescription>{description}</FieldDescription>}
    </div>
  );
}

interface OcrPanelProps {
  command: string;
  args: string;
  pdfCommand: string;
  pdfArgs: string;
  busy: boolean;
  setCommand: (value: string) => void;
  setArgs: (value: string) => void;
  setPdfCommand: (value: string) => void;
  setPdfArgs: (value: string) => void;
  onSave: () => void;
}

function OcrPanel({ command, args, pdfCommand, pdfArgs, busy, setCommand, setArgs, setPdfCommand, setPdfArgs, onSave }: OcrPanelProps) {
  return (
    <details className="settings-ocr-details">
      <summary>配置 OCR 引擎与参数（高级）</summary>
      <form
        className="settings-ocr-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <OcrInputField
            id="ocr-command"
            label="图片识别命令"
            value={command}
            onChange={setCommand}
            placeholder="本机 OCR 可执行文件路径"
            description="命令需将识别文本输出到标准输出；不会自动下载或安装引擎。"
          />
          <OcrInputField
            id="ocr-args"
            label="图片命令参数（JSON 数组）"
            value={args}
            onChange={setArgs}
            description="{file} 替换为图片路径"
          />
          <OcrInputField id="ocr-pdf-command" label="PDF 页面渲染命令" value={pdfCommand} onChange={setPdfCommand} />
          <OcrInputField
            id="ocr-pdf-args"
            label="渲染参数（JSON 数组）"
            value={pdfArgs}
            onChange={setPdfArgs}
            description="{input} 为 PDF 路径，{outDir} 为临时输出目录"
          />
        </FieldGroup>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button type="submit" disabled={busy} className="self-start">
            保存 OCR 配置
          </Button>
          <p className="settings-ocr-hint">
            试识别：在聊天中添加一张图片或扫描 PDF，输入“识别这个文件中的文字”。执行失败时会显示命令、文件或引擎问题。
          </p>
        </div>
      </form>
    </details>
  );
}

export interface DocumentCapabilityProps {
  mode: 'summary' | 'config';
  state?: MaterialCapabilities;
  error: string;
  command: string;
  args: string;
  pdfCommand: string;
  pdfArgs: string;
  busy: boolean;
  setCommand: (value: string) => void;
  setArgs: (value: string) => void;
  setPdfCommand: (value: string) => void;
  setPdfArgs: (value: string) => void;
  onSave: () => void;
  onRefreshOcr?: () => Promise<void>;
}

function OcrConfigCard(props: DocumentCapabilityProps) {
  const { state, error } = props;
  const message = error.replace(/^Error:\s*/, '');
  return (
    <Card className="settings-card settings-document-card">
      <CardHeader>
        <CardTitle>OCR 引擎配置</CardTitle>
        <CardDescription>安装内置中文模型后即可直接识别图片和扫描 PDF；也可在下方填写本机外部 OCR 命令覆盖。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {state && <CapabilityGrid state={state} />}
        <OcrBuiltinModels state={state} onRefresh={props.onRefreshOcr} />
        <OcrPanel
          command={props.command}
          args={props.args}
          pdfCommand={props.pdfCommand}
          pdfArgs={props.pdfArgs}
          busy={props.busy}
          setCommand={props.setCommand}
          setArgs={props.setArgs}
          setPdfCommand={props.setPdfCommand}
          setPdfArgs={props.setPdfArgs}
          onSave={props.onSave}
        />
        {error && (
          <p role="alert" className="settings-inline-error">
            {message}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

export default function DocumentCapabilityCard(props: DocumentCapabilityProps) {
  if (props.mode === 'config') return <OcrConfigCard {...props} />;
  const { state, error } = props;
  const message = error.replace(/^Error:\s*/, '');
  return (
    <Card className="settings-card settings-document-card">
      <CardHeader>
        <CardTitle>文件与资料处理</CardTitle>
        <CardDescription>文件处理与联网能力状态；OCR 使用本机引擎时可在「高级」中配置。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <CapabilityGrid state={state} />
        <p className="settings-step-note">
          导入副本保存到当前工作区 imports/，生成文件保存到 outputs/任务ID/。Office 为内容预览，复杂格式有支持边界。
        </p>
        {error && (
          <p role="alert" className="settings-inline-error">
            {message}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
