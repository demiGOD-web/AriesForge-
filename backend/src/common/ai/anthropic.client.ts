import { BadGatewayException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type AiBlock = { type: string; [k: string]: unknown };
export type AiMessage = { role: 'user' | 'assistant'; content: string | AiBlock[] };
export type AiResponse = { content?: AiBlock[]; stop_reason?: string; usage?: { input_tokens?: number; output_tokens?: number } };
export type AiRequest = { system: string; messages: AiMessage[]; tools: unknown[]; max_tokens: number };

export const DEFAULT_MODEL = 'claude-sonnet-5-5';
const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const TIMEOUT_MS = 60_000;

/**
 * Minimal Anthropic Messages API client (plain fetch: no extra dependency). The key is read from the
 * server environment only, is never returned to the browser and is never logged.
 */
@Injectable()
export class AnthropicClient {
  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean { return !!this.config.get<string>('ANTHROPIC_API_KEY'); }
  model(): string { return this.config.get<string>('PLATFORM_AI_MODEL') || this.config.get<string>('ASSISTANT_MODEL') || DEFAULT_MODEL; }

  async createMessage(req: AiRequest): Promise<AiResponse> {
    const key = this.config.get<string>('ANTHROPIC_API_KEY');
    if (!key) throw new ServiceUnavailableException('The assistant is not configured. Set ANTHROPIC_API_KEY on the server.');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: this.model(), ...req }),
      });
      if (res.status === 401 || res.status === 403) throw new ServiceUnavailableException('The AI provider rejected the server\'s API key.');
      if (!res.ok) throw new BadGatewayException(res.status === 429 ? 'The AI provider is busy. Try again in a moment.' : 'The AI provider returned an error.');
      return (await res.json()) as AiResponse;
    } catch (e) {
      if ((e as { name?: string }).name === 'AbortError') throw new BadGatewayException('The AI provider took too long to answer.');
      if ((e as { name?: string }).name?.endsWith('Exception')) throw e;
      throw new BadGatewayException('Could not reach the AI provider.');
    } finally { clearTimeout(timer); }
  }
}
