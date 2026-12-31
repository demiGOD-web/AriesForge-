import { randomUUID } from 'node:crypto';
import { BadRequestException, ForbiddenException, HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { AnthropicClient, AiBlock, AiMessage } from '../common/ai/anthropic.client';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { AssistantHelpService } from './help.service';
import { AssistantProposalsService } from './proposals.service';
import { ASSISTANT_SYSTEM_PROMPT, UNTRUSTED_NOTICE } from './prompt';
import { execute, toolsFor } from './tools/registry';

const MAX_ROUNDS = 6;
const MAX_TOOL_CHARS = 10000;
@Injectable()
export class AssistantService {
  constructor(private readonly db: TenantPrismaService, private readonly config: ConfigService, private readonly client: AnthropicClient, private readonly help: AssistantHelpService, private readonly proposals: AssistantProposalsService) {}

  private month() { return new Date().toISOString().slice(0, 7); }
  private allowance(edition: string, override: number | null) {
    if (override !== null && override !== undefined) return Math.max(0, override);
    const key = edition === 'FULL' ? 'ASSISTANT_MONTHLY_FULL' : edition === 'STANDARD' ? 'ASSISTANT_MONTHLY_STANDARD' : 'ASSISTANT_MONTHLY_LITE';
    const fallback = edition === 'FULL' ? 1500 : edition === 'STANDARD' ? 300 : 0;
    const configured = Number(this.config.get(key));
    return Number.isFinite(configured) && configured >= 0 ? configured : fallback;
  }
  private validate(messages: any[]) {
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > 30) throw new BadRequestException('Send between 1 and 30 messages');
    messages.forEach((message, index) => {
      if (!message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string' || !message.content.trim() || message.content.length > 4000 || message.role !== (index % 2 === 0 ? 'user' : 'assistant')) {
        throw new BadRequestException('Messages must alternate user and assistant; each message must contain 1 to 4000 characters');
      }
    });
    if (messages[messages.length - 1].role !== 'user') throw new BadRequestException('The last message must be from the user');
  }

  async status(principal: TenantPrincipal) {
    return this.db.run(principal.tenantId, async tx => {
      const tenant: any = await tx.tenant.findUnique({ where: { id: principal.tenantId }, select: { assistantEnabled: true, assistantOwnerEnabled: true, assistantMonthlyMessages: true, edition: true } });
      if (!tenant) throw new ForbiddenException('Company context is unavailable');
      const month = this.month();
      const usage: any = await (tx as any).tenantAiUsage.findUnique({ where: { tenantId_month: { tenantId: principal.tenantId, month } } });
      const limit = this.allowance(tenant.edition, tenant.assistantMonthlyMessages);
      let reasonIfDisabled: string | null = null;
      if (!this.client.isConfigured()) reasonIfDisabled = 'not_configured';
      else if (!tenant.assistantEnabled) reasonIfDisabled = 'platform_off';
      else if (!tenant.assistantOwnerEnabled) reasonIfDisabled = 'owner_off';
      else if (limit === 0) reasonIfDisabled = 'edition';
      else if ((usage?.messages || 0) >= limit) reasonIfDisabled = 'budget';
      return {
        enabled: !reasonIfDisabled, reasonIfDisabled,
        ownerEnabled: tenant.assistantOwnerEnabled, platformEnabled: tenant.assistantEnabled,
        messagesUsed: usage?.messages || 0, messagesLimit: limit,
        resetsAt: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString(),
        role: principal.role, capabilities: ['help', 'data', ...( ['OWNER','ADMIN','ACCOUNTANT'].includes(principal.role) ? ['finance'] : [])],
      };
    });
  }

  async chat(principal: TenantPrincipal, messages: any[]) {
    this.validate(messages);
    const status = await this.status(principal);
    if (!status.enabled) throw new HttpException(`Assistant unavailable: ${status.reasonIfDisabled}`, status.reasonIfDisabled === 'budget' ? 429 : 403);
    const month = this.month();
    const reserved: any = await this.db.run(principal.tenantId, tx => (tx as any).$queryRaw`
      INSERT INTO "TenantAiUsage" ("id","tenantId","month","messages","inputTokens","outputTokens","updatedAt")
      VALUES (${randomUUID()},${principal.tenantId},${month},1,0,0,NOW())
      ON CONFLICT ("tenantId","month") DO UPDATE
      SET "messages" = "TenantAiUsage"."messages" + 1, "updatedAt"=NOW()
      WHERE "TenantAiUsage"."messages" < ${status.messagesLimit}
      RETURNING "id"
    `);
    if (!reserved.length) throw new HttpException('The company monthly assistant allowance has been used up.', 429);

    const conversation: AiMessage[] = messages.map(message => ({ role: message.role, content: message.content }));
    const providerTools = toolsFor(principal.role);
    const used: Record<string, number> = {};
    const references: Array<{ type: string; id: string; label: string }> = [];
    const financeReviews: any[] = [];
    let reply = '', inputTokens = 0, outputTokens = 0, done = false;

    try {
      for (let round = 0; round < MAX_ROUNDS && !done; round++) {
        const response = await this.client.createMessage({ system: ASSISTANT_SYSTEM_PROMPT(principal.role), tools: providerTools, messages: conversation, max_tokens: 1200 });
        inputTokens += response.usage?.input_tokens || 0;
        outputTokens += response.usage?.output_tokens || 0;
        const blocks = response.content || [];
        const calls = blocks.filter(block => block.type === 'tool_use') as Array<AiBlock & { type: 'tool_use'; id: string; name: string; input: unknown }>;
        if (response.stop_reason !== 'tool_use' || !calls.length) {
          reply = blocks.filter(block => block.type === 'text').map(block => String(block.text || '')).join('\n').trim();
          done = true;
          break;
        }
        conversation.push({ role: 'assistant', content: blocks });
        const results: AiBlock[] = [];
        for (const call of calls) {
          try {
            const result = await execute(principal.role, call.name, call.input, {
              tenantId: principal.tenantId,
              userId: principal.userId,
              role: principal.role,
              db: <T>(work: (tx: any) => Promise<T>) => this.db.run(principal.tenantId, work),
              helpSearch: (query, role) => this.help.search(query, role),
              proposeCorrectingEntry: input => this.proposals.create(principal, input),
            });
            references.push(...result.references);
            if (call.name === 'run_finance_checks' && result.data) financeReviews.push(result.data);
            let content = JSON.stringify({ data: result.data, references: result.references, notice: UNTRUSTED_NOTICE });
            if (content.length > MAX_TOOL_CHARS) content = JSON.stringify({ data: { truncated: true, notice: 'The result exceeded the safe response size. Ask a narrower question.' }, references: result.references.slice(0, 25), notice: UNTRUSTED_NOTICE });
            results.push({ type: 'tool_result', tool_use_id: call.id, content });
            used[call.name] = (used[call.name] || 0) + 1;
          } catch (error) {
            const message = error instanceof HttpException ? error.message : 'Tool could not complete safely';
            results.push({ type: 'tool_result', tool_use_id: call.id, content: message, is_error: true });
          }
        }
        conversation.push({ role: 'user', content: results });
      }
      if (!done) reply = 'I could not finish that response. Please narrow the question and try again.';
    } finally {
      // Audit even provider failures, without ever persisting the user's prompt or the answer.
      await this.db.runAudited(principal.tenantId, principal.userId, async tx => {
        return (tx as any).tenantAiUsage.update({ where: { tenantId_month: { tenantId: principal.tenantId, month: this.month() } }, data: { inputTokens: { increment: inputTokens }, outputTokens: { increment: outputTokens } } });
      }, { action: 'ASSISTANT_CHAT', entityType: 'TenantAiUsage', entityId: row => row.id, metadata: () => ({ messages: 1, tools: used, inputTokens, outputTokens }) });
    }

    return { reply: reply || 'I could not find anything useful to add.', references: references.slice(0, 50), financeReviews, toolsUsed: Object.keys(used), usage: { inputTokens, outputTokens } };
  }
}
