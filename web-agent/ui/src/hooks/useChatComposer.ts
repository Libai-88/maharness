import type { MaterialRef } from '../material-api';
import { toast } from 'sonner';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { commandsApi } from '../api';
import type { ChatMessage, CommandInfo } from '../types';
import { AGENT_NAME } from '../voice';
import { filterCommands } from '../chat/composer-storage';
import { handleComposerKey } from '../chat/composer-keyboard';
import { useComposerDraftHistory } from './useComposerDraftHistory';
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

export function useChatComposer({ onSend, onStop, streaming, sessionKey, pendingInference, activeRunId, onQueueSupplement }: Options) {
  const { input, setInput, consumeInput, historyKeyDown } = useComposerDraftHistory(sessionKey);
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
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    commandsApi
      .list()
      .then((response) => setCommands(Array.isArray(response?.commands) ? response.commands : []))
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
        consumeInput(textOverride === undefined && text ? text : null);
        setQuote(null);
        setCmdOpen(false);
        setEmojiOpen(false);
        return;
      }
      if (!sessionKey && !text.startsWith('/')) return;
      const full = text.startsWith('/') || !quote ? text : `【引用 ${quote.author}】\n${quote.text}\n\n${text}`; // 命令不带引用
      consumeInput(textOverride === undefined && text ? text : null);
      setQuote(null);
      setCmdOpen(false);
      setEmojiOpen(false);
      onSend(full, ...sentAttachments(text.startsWith('/'), materials, images));
      setMaterials([]);
      if (!text.startsWith('/')) resetImages();
    },
    [consumeInput, enqueue, images, input, onSend, queueMode, quote, resetImages, streaming, sessionKey, materials, uploading],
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
    [setInput, submit],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) =>
      handleComposerKey(event, {
        cmdOpen,
        matched,
        cmdIdx,
        applyCommand,
        setCmdIdx,
        setCmdOpen,
        historyKeyDown,
        emojiOpen,
        setEmojiOpen,
        submit,
        streaming,
        onStop,
      }),
    [applyCommand, cmdIdx, cmdOpen, emojiOpen, historyKeyDown, matched, onStop, streaming, submit],
  );
  const text = input.trim();
  const canSubmit = queueMode
    ? !!text && !text.startsWith('/') && !queueing && !uploading && materials.length + images.length === 0
    : (!!sessionKey || text.startsWith('/')) && (!!text || images.length > 0) && !streaming && !uploading;
  return useMemo(
    () => ({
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
    }),
    [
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
      commands,
      cmdOpen,
      cmdIdx,
      quote,
      emojiOpen,
      matched,
      submit,
      quoteMessage,
      applyCommand,
      onKeyDown,
    ],
  );
}
