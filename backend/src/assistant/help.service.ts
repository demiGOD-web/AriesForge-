import { Injectable } from '@nestjs/common';
import entries from './help/help.json';
const VALID = new Set(['OWNER','ADMIN','MANAGER','ACCOUNTANT','STAFF']);
@Injectable()
export class AssistantHelpService {
  search(query: string, role: string) {
    const q = query.toLowerCase().trim();
    const words = q.split(/\s+/).filter(Boolean);
    return (entries as any[]).filter(e => e.roles.includes(role) && e.steps?.length && e.roles.every((r: string) => VALID.has(r)))
      .map(e => ({ entry: e, score: (e.title.toLowerCase().includes(q) ? 8 : 0) + (e.keywords || []).reduce((n: number, k: string) => n + (words.some(w => k.includes(w) || w.includes(k)) ? 3 : 0), 0) }))
      .filter(x => x.score > 0).sort((a,b) => b.score-a.score).slice(0,3).map(x => x.entry);
  }
}
