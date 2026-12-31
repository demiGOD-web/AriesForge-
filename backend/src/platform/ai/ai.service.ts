import { BadRequestException, HttpException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformPrismaService } from '../../database/platform-prisma.service';
import { PlatformAuditService } from '../platform-audit.service';
import { PlatformTenantsService } from '../platform-tenants.service';
import { AiBlock, AiMessage, AnthropicClient } from '../../common/ai/anthropic.client';
import { PlatformAiProposalsService } from './ai-proposals.service';
import { SYSTEM_PROMPT, TOOLS, UNTRUSTED_NOTICE } from './ai-prompt';
import { AUDIT_ACTIONS, COMPANY_STATUSES, ID_RE, cleanText, validateLicense, validateReactivate, validateSuspend } from './validate';

export const MAX_STEPS = 6;
export const MAX_MESSAGES = 30;
export const MAX_CONTENT = 4000;
const MAX_TOOL_CHARS = 12_000;
const MAX_OUTPUT_TOKENS = 1500;
const DEFAULT_DAILY_TOKENS = 300_000;
const DAY = 86_400_000;

export type ChatMessage = { role: 'user' | 'assistant'; content: string };
type ToolOutcome = { content: string; isError?: boolean };

/**
 * The owner's assistant. It can READ platform data through a fixed set of tools and can PROPOSE changes;
 * it has no tool that changes anything, no database access of its own, and no access to code or servers.
 * Proposals only run when the signed-in admin approves them (PlatformAiProposalsService).
 */
@Injectable()
export class PlatformAiService {
  constructor(
    private readonly db: PlatformPrismaService,
    private readonly config: ConfigService,
    private readonly client: AnthropicClient,
    private readonly tenants: PlatformTenantsService,
    private readonly proposals: PlatformAiProposalsService,
    private readonly audit: PlatformAuditService,
  ) {}

  private today() { return new Date().toISOString().slice(0, 10); }
  private dailyLimit() { const n = Number(this.config.get<string>('PLATFORM_AI_DAILY_TOKENS')); return Number.isFinite(n) && n > 0 ? n : DEFAULT_DAILY_TOKENS; }
  private async usedToday(adminId: string) {
    const r = await this.db.platformAiUsage.findUnique({ where: { adminId_day: { adminId, day: this.today() } }, select: { inputTokens: true, outputTokens: true } });
    return r ? r.inputTokens + r.outputTokens : 0;
  }

  async status(adminId: string) {
    return { enabled: this.client.isConfigured(), model: this.client.model(), dailyTokenLimit: this.dailyLimit(), usedToday: await this.usedToday(adminId) };
  }

  private validateMessages(messages: ChatMessage[]) {
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > MAX_MESSAGES) throw new BadRequestException(`Send between 1 and ${MAX_MESSAGES} messages`);
    messages.forEach((m, i) => {
      if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string' || !m.content.trim() || m.content.length > MAX_CONTENT) throw new BadRequestException('Each message needs a role and 1 to 4000 characters');
      if (m.role !== (i % 2 === 0 ? 'user' : 'assistant')) throw new BadRequestException('Messages must alternate user, assistant, user, ...');
    });
    if (messages[messages.length - 1].role !== 'user') throw new BadRequestException('The last message must be from the user');
  }

  async chat(adminId: string, messages: ChatMessage[]) {
    if (!this.client.isConfigured()) throw new ServiceUnavailableException('The assistant is not configured. Set ANTHROPIC_API_KEY on the server.');
    this.validateMessages(messages);
    if ((await this.usedToday(adminId)) >= this.dailyLimit()) throw new HttpException('Today\'s assistant budget is used up. It resets at midnight UTC.', 429);

    const convo: AiMessage[] = messages.map(m => ({ role: m.role, content: m.content }));
    const toolCounts: Record<string, number> = {}; const proposalIds: string[] = [];
    let inputTokens = 0, outputTokens = 0, reply = '', finished = false;

    for (let step = 0; step < MAX_STEPS && !finished; step++) {
      const res = await this.client.createMessage({ system: SYSTEM_PROMPT, tools: TOOLS, messages: convo, max_tokens: MAX_OUTPUT_TOKENS });
      inputTokens += res.usage?.input_tokens ?? 0; outputTokens += res.usage?.output_tokens ?? 0;
      const blocks = res.content ?? [];
      const uses = blocks.filter(b => b.type === 'tool_use');
      if (res.stop_reason !== 'tool_use' || !uses.length) {
        reply = blocks.filter(b => b.type === 'text').map(b => String(b.text ?? '')).join('\n').trim(); finished = true; break;
      }
      convo.push({ role: 'assistant', content: blocks });
      const results: AiBlock[] = [];
      for (const u of uses) {
        const name = String(u.name); toolCounts[name] = (toolCounts[name] ?? 0) + 1;
        const out = await this.runTool(adminId, name, u.input, proposalIds);
        results.push({ type: 'tool_result', tool_use_id: u.id, content: out.content, ...(out.isError ? { is_error: true } : {}) });
      }
      convo.push({ role: 'user', content: results });
    }
    if (!finished) reply = 'I ran out of steps before finishing. Ask me to continue, or narrow the question.';

    await this.db.platformAiUsage.upsert({
      where: { adminId_day: { adminId, day: this.today() } },
      create: { adminId, day: this.today(), inputTokens, outputTokens },
      update: { inputTokens: { increment: inputTokens }, outputTokens: { increment: outputTokens } },
    });
    // Prompts and answers are not stored: only what was used.
    await this.audit.record(this.db, { adminId, action: 'AI_CHAT', metadata: { messages: messages.length, tools: toolCounts, proposals: proposalIds, inputTokens, outputTokens } });
    return {
      reply: reply || 'I have nothing to add.',
      proposals: proposalIds.length ? await this.proposals.getMany(adminId, proposalIds) : [],
      toolsUsed: Object.keys(toolCounts), usage: { inputTokens, outputTokens },
    };
  }

  /* ---------- tools ---------- */
  private data(value: unknown): ToolOutcome {
    let text = JSON.stringify({ data: value, notice: UNTRUSTED_NOTICE });
    if (text.length > MAX_TOOL_CHARS) text = text.slice(0, MAX_TOOL_CHARS) + ' ...[truncated]';
    return { content: text };
  }
  private err(message: string): ToolOutcome { return { content: JSON.stringify({ error: message }), isError: true }; }

  private compact(t: any) {
    const end = t.license?.endsAt ? new Date(t.license.endsAt) : null;
    return {
      id: t.id, name: t.name, slug: t.slug, status: t.status, edition: t.edition, licenceState: t.license?.state,
      endsAt: end ? end.toISOString().slice(0, 10) : null, daysLeft: end ? Math.ceil((end.getTime() - Date.now()) / DAY) : null,
      graceDays: t.graceDays, maxUsers: t.maxUsers, maxBranches: t.maxBranches,
      ...(t.counts ? { members: t.counts.members, branches: t.counts.branches } : {}),
    };
  }

  private async runTool(adminId: string, name: string, input: unknown, proposalIds: string[]): Promise<ToolOutcome> {
    try {
      const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      switch (name) {
        case 'list_companies': {
          if (o.status !== undefined && !(COMPANY_STATUSES as readonly string[]).includes(o.status as string)) return this.err('status must be TRIAL, ACTIVE, SUSPENDED or CANCELLED');
          const limit = typeof o.limit === 'number' ? Math.min(50, Math.max(1, Math.trunc(o.limit))) : 20;
          const q = o.search === undefined ? undefined : cleanText(o.search, 1, 100) ?? undefined;
          const r = await this.tenants.list({ status: o.status as never, q, take: limit });
          return this.data({ companies: r.items.map(t => this.compact(t)), moreAvailable: !!r.nextCursor });
        }
        case 'get_company': {
          if (typeof o.tenantId !== 'string' || !ID_RE.test(o.tenantId)) return this.err('tenantId is invalid');
          const t: any = await this.tenants.get(o.tenantId);
          // The owner's name and email are not needed to answer questions, so they are never sent to the model.
          return this.data({ ...this.compact(t), suspendedReason: t.suspendedReason, trialEndsAt: t.trialEndsAt, subscriptionEndsAt: t.subscriptionEndsAt, usage: t.usage, assistant: { enabled: !!t.assistant?.enabled, used: Number(t.assistant?.used || 0), limit: t.assistant?.limit ?? (t.edition === 'FULL' ? 1500 : t.edition === 'STANDARD' ? 300 : 0) }, countries: t.countries, createdAt: t.createdAt });
        }
        case 'get_platform_stats': return this.data(await this.tenants.stats());
        case 'get_audit_log': {
          if (o.action !== undefined && !(AUDIT_ACTIONS as readonly string[]).includes(o.action as string)) return this.err('unknown action');
          if (o.tenantId !== undefined && (typeof o.tenantId !== 'string' || !ID_RE.test(o.tenantId))) return this.err('tenantId is invalid');
          const take = typeof o.limit === 'number' ? Math.min(50, Math.max(1, Math.trunc(o.limit))) : 20;
          const rows: any[] = await this.tenants.auditLog({ tenantId: o.tenantId as string | undefined, action: o.action as string | undefined, take });
          return this.data(rows.map(r => ({ at: r.createdAt, action: r.action, by: r.admin?.name ?? null, tenantId: r.targetTenantId, details: r.metadata })));
        }
        case 'get_system_status': return this.data(await this.systemStatus());
        case 'propose_suspend_company': return await this.propose(adminId, 'SUSPEND_TENANT', validateSuspend(input), proposalIds);
        case 'propose_reactivate_company': return await this.propose(adminId, 'REACTIVATE_TENANT', validateReactivate(input), proposalIds);
        case 'propose_license_change': return await this.propose(adminId, 'UPDATE_LICENSE', validateLicense(input), proposalIds);
        default: return this.err('Unknown tool');
      }
    } catch (e) {
      const named = (e as { name?: string }).name?.endsWith('Exception');
      return this.err(named ? (e as Error).message : 'The tool failed');
    }
  }

  private async propose(adminId: string, kind: 'SUSPEND_TENANT' | 'REACTIVATE_TENANT' | 'UPDATE_LICENSE', v: any, proposalIds: string[]): Promise<ToolOutcome> {
    if (!v.ok) return this.err(v.error);
    const { params, rationale } = v.value;
    const tenant = await this.db.tenant.findUnique({ where: { id: params.tenantId }, select: { id: true, name: true, status: true } });
    if (!tenant) return this.err('No company has that id. Use list_companies to find it.');
    if (kind === 'SUSPEND_TENANT' && tenant.status === 'SUSPENDED') return this.err('That company is already suspended.');
    if (kind === 'REACTIVATE_TENANT' && tenant.status !== 'SUSPENDED') return this.err('Only a suspended company can be reactivated.');
    if (kind === 'UPDATE_LICENSE' && tenant.status === 'SUSPENDED' && params.fields.status !== undefined) return this.err('That company is suspended; propose reactivating it first.');
    const row = await this.proposals.create(adminId, kind, tenant, params, rationale);
    proposalIds.push(row.id);
    return this.data({ proposalId: row.id, status: 'PENDING', note: 'Waiting for the owner to approve it in the console. Nothing has changed yet.' });
  }

  private async systemStatus() {
    const t0 = Date.now(); let database: { ok: boolean; latencyMs?: number } = { ok: false };
    try { await this.db.$queryRaw`SELECT 1`; database = { ok: true, latencyMs: Date.now() - t0 }; } catch { database = { ok: false }; }
    return {
      serverTime: new Date().toISOString(), nodeVersion: process.version, uptimeSeconds: Math.round(process.uptime()),
      memoryMb: { rss: Math.round(process.memoryUsage().rss / 1048576), heapUsed: Math.round(process.memoryUsage().heapUsed / 1048576) },
      database,
      config: { environment: this.config.get<string>('NODE_ENV') ?? 'unknown', platformIpAllowList: !!this.config.get<string>('PLATFORM_ALLOWED_IPS'), assistantModel: this.client.model(), assistantDailyTokenLimit: this.dailyLimit() },
    };
  }
}
