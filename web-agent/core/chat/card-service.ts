// core/chat/card-service.ts —— 把卡片板方法装配到 service:chat，避免核心插件注册函数膨胀。
import type { CardResponse, PendingCard } from './card-types';
import { globalCardBoard, type CardBoard } from './cards';

export interface CardRuntimeService {
  listCards: (filter?: { tenantId?: string; sessionId?: string; codingSessionId?: string }) => PendingCard[];
  getPendingCard: (id: string) => PendingCard | undefined;
  createSecretCard: (input: Parameters<CardBoard['createSecretRequest']>[0]) => ReturnType<CardBoard['createSecretRequest']>;
  respondQuestionCard: (...args: Parameters<CardBoard['respondQuestion']>) => CardResponse;
  submitSecretCard: (...args: Parameters<CardBoard['submitSecret']>) => CardResponse;
  cancelCard: (...args: Parameters<CardBoard['cancel']>) => CardResponse;
}

export function cardServiceMethods(): CardRuntimeService {
  return {
    listCards: (filter) => globalCardBoard.listPending(filter),
    getPendingCard: (id) => globalCardBoard.getPending(id),
    createSecretCard: (input) => globalCardBoard.createSecretRequest(input),
    respondQuestionCard: (id, input) => globalCardBoard.respondQuestion(id, input),
    submitSecretCard: (id, result, input) => globalCardBoard.submitSecret(id, result, input),
    cancelCard: (id, input) => globalCardBoard.cancel(id, input),
  };
}
