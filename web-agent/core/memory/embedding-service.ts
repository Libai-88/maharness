export interface EmbeddingService {
  model: string;
  embed(text: string): Promise<number[]>;
}
