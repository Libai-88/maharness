import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { materialApi, type MaterialCapabilities } from '../material-api';
import DocumentCapabilityCard from './settings/DocumentCapabilityCard';

export default function DocumentSettings() {
  const [state, setState] = useState<MaterialCapabilities>();
  const [error, setError] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('["{file}","stdout"]');
  const [pdfCommand, setPdfCommand] = useState('');
  const [pdfArgs, setPdfArgs] = useState('["-png","-r","150","{input}","{outDir}/page"]');
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const value = await materialApi.capabilities();
    if (!value?.ocr?.config) throw new Error('文件处理状态暂不可用，请刷新后重试');
    const config = value.ocr.config;
    setState(value);
    setCommand(config.command ?? '');
    setPdfCommand(config.pdfCommand ?? '');
    if (config.args) setArgs(JSON.stringify(config.args));
    if (config.pdfArgs) setPdfArgs(JSON.stringify(config.pdfArgs));
    setError('');
  };
  useEffect(() => {
    void load().catch((error) => setError(String(error)));
  }, []);
  const save = async () => {
    setBusy(true);
    try {
      const imageArgs: unknown = JSON.parse(args),
        renderArgs: unknown = JSON.parse(pdfArgs);
      if (
        !Array.isArray(imageArgs) ||
        !Array.isArray(renderArgs) ||
        [...imageArgs, ...renderArgs].some((value) => typeof value !== 'string')
      )
        throw new Error('参数应为字符串组成的 JSON 数组');
      await materialApi.configureOcr({ command, pdfCommand, args: imageArgs, pdfArgs: renderArgs });
      await load();
      toast.success('OCR 配置已保存；首次使用请试识别确认引擎可运行');
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DocumentCapabilityCard
      state={state}
      error={error}
      command={command}
      args={args}
      pdfCommand={pdfCommand}
      pdfArgs={pdfArgs}
      busy={busy}
      setCommand={setCommand}
      setArgs={setArgs}
      setPdfCommand={setPdfCommand}
      setPdfArgs={setPdfArgs}
      onSave={() => void save()}
    />
  );
}
