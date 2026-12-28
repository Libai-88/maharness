import type { MaterialRef } from '../material-api';
import { toast } from 'sonner';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { commandsApi } from '../api';
import type { ChatMessage, CommandInfo } from '../types';
import { AGENT_NAME } from '../voice';
import { useComposerImages } from './useComposerImages';
import { useComposerUpload } from './useComposerUpload';
import { useQueueSupplement } from './useQueueSupplement';

interface Options {
  onSend: (text: string, materials?: MaterialRef[], requestKey?: string, images?: string[]) => void;
  onStop: () => void;
  streaming: boolean;
  sessionKey?: string;
  pendingInference?: { objective: string; rationale: string; confidence: number } | null;
  activeRunId?: string;
  onQueueSupplement?: (text: string) => Promise<unknown>;
}

export type ChatComposerController = ReturnType<typeof useChatComposer>;

function attachmentsStayForNextTurn(materials: MaterialRef[], images: string[]): boolean {
  if (materials.length === 0 && images.length === 0) return false;
  toast.info('本轮运行中仅支持文字补充，附件会保留到下一轮');
  return true;
}

function sentAttachments(
  command: boolean,
  materials: MaterialRef[],
  images: string[],
): [MaterialRef[] | undefined, undefined, string[] | undefined] {
  const refs = command ? undefined : materials.map(({ id, version }) => ({ id, version }));
  return [refs, undefined, command || images.length === 0 ? undefined : images];
}

function filterCommands(input: string, commands: CommandInfo[]): CommandInfo[] {
  if (!input.startsWith('/')) return [];
  const query = input.slice(1).toLowerCase();
  return commands.filter((command) => !query || command.name.startsWith(query));
}

export function useChatComposer({ onSend, onStop, streaming, sessionKey, pendingInference, activeRunId, onQueueSupplement }: Options) {
  const [input, setInput] = useState('');
  const { materials, setMaterials, addMaterial, uploadFiles, uploading, uploads, runUpload, scheduleTileRemoval, removeUpload } =
    useComposerUpload(sessionKey, setInput);
  const { images, addImages, removeImage, resetImages } = useComposerImages(sessionKey);
  const { queueMode, queueing, queuedNotice, enqueue } = useQueueSupplement({ streaming, activeRunId, onQueueSupplement });
  const [inferenceAcceptance, setInferenceAcceptance] = useState('');
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdIdx, setCmdIdx] = useState(0);
  const [quote, setQuote] = useState<{ author: string; text: string } | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [inputHist, setInputHist] = useState<string[]>([]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const histIdxRef = useRef(-1);
  useEffect(() => {
    commandsApi
      .list()
      .then((response) => setCommands(response.commands))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    setQuote(null);
    setEmojiOpen(false);
  }, [sessionKey]);

  useEffect(() => {
    if (!pendingInference) setInferenceAcceptance('');
  }, [pendingInference]);

  const matched = useMemo(() => filterCommands(input, commands), [commands, input]);

  const submit = useCallback(
    async (textOverride?: string) => {
      const text = (textOverride ?? input).trim();
      if (uploading) return;
      if (!text && images.length === 0) return;
      if (streaming) {
        if (text.startsWith('/')) {
          toast.info('运行中不能执行斜杠命令，请等本轮结束后发送');
          return;
        }
        if (!queueMode) return;
        if (attachmentsStayForNextTurn(materials, images)) return;
        const queued = !quote ? text : `【引用 ${quote.author}】\n${quote.text}\n\n${text}`;
        if (!(await enqueue(queued))) return;
        if (textOverride === undefined) {
          setInputHist((previous) => [text, ...previous].slice(0, 30));
          histIdxRef.current = -1;
        }
        setInput('');
        setQuote(null);
        setCmdOpen(false);
        setEmojiOpen(false);
        return;
      }
      if (!sessionKey && !text.startsWith('/')) return;
      const full = text.startsWith('/') || !quote ? text : `【引用 ${quote.author}】\n${quote.text}\n\n${text}`; // 命令不带引用
      if (textOverride === undefined && text) {
        setInputHist((previous) => [text, ...previous].slice(0, 30));
        histIdxRef.current = -1;
      }
      setInput('');
      setQuote(null);
      setCmdOpen(false);
      setEmojiOpen(false);
      onSend(full, ...sentAttachments(text.startsWith('/'), materials, images));
      setMaterials([]);
      if (!text.startsWith('/')) resetImages();
    },
    [enqueue, images, input, onSend, queueMode, quote, resetImages, streaming, sessionKey, materials, uploading],
  );

  const quoteMessage = useCallback((message: ChatMessage) => {
    setQuote({
      author: message.role === 'user' ? '你' : AGENT_NAME,
      text: message.content.slice(0, 400),
    });
    inputRef.current?.focus();
  }, []);

  const applyCommand = useCallback(
    (command: CommandInfo, execute = true) => {
      if (command.usage) {
        setInput(`/${command.name} `);
        inputRef.current?.focus();
        setCmdOpen(false);
      } else if (execute) {
        setInput(`/${command.name}`);
        submit(`/${command.name}`);
      } else {
        setInput(`/${command.name} `);
        inputRef.current?.focus();
        setCmdOpen(false);
      }
    },
    [submit],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (cmdOpen && matched.length > 0) {
        const selected = matched[Math.min(cmdIdx, matched.length - 1)];
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setCmdIdx((index) => (index + 1) % matched.length);
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setCmdIdx((index) => (index - 1 + matched.length) % matched.length);
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          setCmdOpen(false);
          return;
        }
        if (event.key === 'Tab') {
          event.preventDefault();
          applyCommand(selected, false);
          return;
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          applyCommand(selected);
          return;
        }
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        submit();
        return;
      }
      if (event.key === 'ArrowUp' && !input && inputHist.length > 0) {
        event.preventDefault();
        histIdxRef.current = Math.min(histIdxRef.current + 1, inputHist.length - 1);
        setInput(inputHist[histIdxRef.current]);
      } else if (event.key === 'ArrowDown' && histIdxRef.current >= 0) {
        event.preventDefault();
        histIdxRef.current -= 1;
        setInput(histIdxRef.current >= 0 ? inputHist[histIdxRef.current] : '');
      }
      if (event.key === 'Escape') {
        if (emojiOpen) {
          event.preventDefault();
          setEmojiOpen(false);
          return;
        }
        if (streaming) {
          event.preventDefault();
          onStop();
        }
      }
    },
    [applyCommand, cmdIdx, cmdOpen, emojiOpen, input, inputHist, matched, onStop, streaming, submit],
  );
  const text = input.trim();
  const canSubmit = queueMode
    ? !!text && !text.startsWith('/') && !queueing && !uploading && materials.length + images.length === 0
    : (!!sessionKey || text.startsWith('/')) && (!!text || images.length > 0) && !streaming && !uploading;
  return {
    sessionKey,
    canSubmit,
    queueMode,
    queueing,
    queuedNotice,
    materials,
    setMaterials,
    addMaterial,
    uploadFiles,
    uploading,
    uploads,
    runUpload,
    scheduleTileRemoval,
    removeUpload,
    images,
    addImages,
    removeImage,
    input,
    setInput,
    inferenceAcceptance,
    setInferenceAcceptance,
    commands,
    cmdOpen,
    setCmdOpen,
    cmdIdx,
    setCmdIdx,
    quote,
    setQuote,
    emojiOpen,
    setEmojiOpen,
    inputRef,
    matched,
    submit,
    quoteMessage,
    applyCommand,
    onKeyDown,
  };
}
