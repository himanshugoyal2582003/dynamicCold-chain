import { BadRequestException, HttpException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CopilotActor, CopilotToolsService } from './copilot-tools.service';

type Evidence = { tool: string; result: unknown };
const MAX_QUESTION_LENGTH = 2000;
const MAX_TOOL_CALLS = 6;
const MAX_CONCURRENT_REQUESTS = 8;

function iterationLimit() {
  const configured = Number(process.env.COPILOT_MAX_TOOL_ITERATIONS);
  return Number.isFinite(configured) ? Math.floor(Math.min(5, Math.max(1, configured))) : 4;
}

function requestDurationLimit() {
  const configured = Number(process.env.COPILOT_REQUEST_TIMEOUT_MS);
  return Number.isFinite(configured) ? Math.floor(Math.min(90000, Math.max(10000, configured))) : 45000;
}

@Injectable()
export class GeminiService {
  private readonly logger = new Logger(GeminiService.name);
  private inFlight = 0;

  constructor(private readonly tools: CopilotToolsService) {}

  private async generateContent(contents: unknown[], actor: CopilotActor, requestId: string, enableTools: boolean, timeoutMs = 15000) {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) throw new ServiceUnavailableException('GEMINI_API_KEY is not configured.');
    const model = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
    let response: Response;
    try {
      response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: [
            'You are the Dynamic Cold-Chain owner operations copilot.',
            'For current fleet, shipment, risk, telemetry, violation, priority, or rescue questions, use the approved operational tools. Do not answer those facts from general knowledge.',
            'Use only tool results as operational evidence. Never invent identifiers, measurements, model scores, ETA, causes, or available resources.',
            'Distinguish persisted sensor/model data from unavailable or stale data. Risk evidence does not prove causation.',
            'Rescue suggestions are advisory. Do not claim to have changed or dispatched anything.',
            `Authenticated actor scope is ${actor.role}. Tool data is already authorized and scoped by the backend. Do not request broader access.`,
            'Answer concisely and cite relevant truck/shipment identifiers and timestamps from tool results.',
          ].join(' ') }] },
          contents,
          ...(enableTools ? {
            tools: [{ functionDeclarations: this.tools.declarations() }],
            toolConfig: { functionCallingConfig: { mode: 'AUTO', allowedFunctionNames: this.tools.declarations().map(item => item.name) } },
          } : {}),
          generationConfig: { temperature: 0.2, maxOutputTokens: 700 },
        }),
        signal: AbortSignal.timeout(Math.max(1000, timeoutMs)),
      });
    } catch {
      this.logger.warn(JSON.stringify({ event: 'copilot_gemini_failure', requestId, userId: actor.sub, reason: 'network_or_timeout' }));
      throw new ServiceUnavailableException('Gemini AI service is temporarily unavailable.');
    }
    if (!response.ok) {
      this.logger.warn(JSON.stringify({ event: 'copilot_gemini_failure', requestId, userId: actor.sub, httpStatus: response.status }));
      throw new ServiceUnavailableException(`Gemini AI service unavailable (HTTP ${response.status}).`);
    }
    try {
      return await response.json() as any;
    } catch {
      throw new ServiceUnavailableException('Gemini AI returned an invalid response.');
    }
  }

  async askCopilot(question: string, actor: CopilotActor): Promise<{ answer: string; evidence: Evidence[]; requestId: string; toolCalls: number }> {
    if (typeof question !== 'string' || !question.trim() || question.length > MAX_QUESTION_LENGTH) {
      throw new BadRequestException(`Question must contain 1 to ${MAX_QUESTION_LENGTH} characters.`);
    }
    if (this.inFlight >= MAX_CONCURRENT_REQUESTS) throw new ServiceUnavailableException('Copilot is busy. Try again shortly.');
    this.inFlight++;
    const requestId = randomUUID();
    const requestStarted = Date.now();
    const maxIterations = iterationLimit();
    const deadline = requestStarted + requestDurationLimit();
    const evidence: Evidence[] = [];
    const contents: any[] = [{ role: 'user', parts: [{ text: question.trim() }] }];
    let calls = 0;
    let success = false;
    try {
      for (let iteration = 0; iteration <= maxIterations; iteration++) {
        const remainingMs = deadline - Date.now();
        if (remainingMs < 1000) {
          success = true;
          return { answer: this.fallbackAnswer(evidence), evidence, requestId, toolCalls: calls };
        }
        const response = await this.generateContent(contents, actor, requestId,
          iteration < maxIterations && calls < MAX_TOOL_CALLS, Math.min(15000, remainingMs));
        const candidate = response?.candidates?.[0]?.content;
        const parts: any[] = Array.isArray(candidate?.parts) ? candidate.parts : [];
        const functionCalls = parts.filter(part => part?.functionCall?.name).map(part => part.functionCall);
        const answer = parts.filter(part => typeof part?.text === 'string').map(part => part.text).join('\n').trim();
        if (!functionCalls.length) {
          success = true;
          if (!evidence.length && this.isOperationalQuestion(question)) {
            return { answer: 'I did not retrieve operational records for this question, so I cannot provide a current fleet or shipment conclusion.', evidence, requestId, toolCalls: calls };
          }
          if (evidence.length && evidence.every(item => this.hasNoUsableData(item.result))) {
            return { answer: 'No matching persisted operational data was available (or the required telemetry was missing). I cannot provide a current operational conclusion from this lookup.', evidence, requestId, toolCalls: calls };
          }
          return { answer: answer || this.fallbackAnswer(evidence), evidence, requestId, toolCalls: calls };
        }
        const approvedNames = new Set(this.tools.declarations().map(tool => tool.name));
        const unexpected = functionCalls.find(call => !approvedNames.has(call.name));
        if (unexpected) {
          const rejection = { status: 'rejected', message: 'Requested operational tool is not approved.' };
          evidence.push({ tool: String(unexpected.name).slice(0, 80), result: rejection });
          this.logger.warn(JSON.stringify({ event: 'copilot_tool_execution', requestId, userId: actor.sub,
            tool: 'unapproved_tool', durationMs: 0, success: false, callNumber: calls }));
          success = true;
          return { answer: 'That operational lookup is not available through the approved tools.', evidence, requestId, toolCalls: calls };
        }
        if (iteration >= maxIterations || calls + functionCalls.length > MAX_TOOL_CALLS) {
          success = true;
          return { answer: this.fallbackAnswer(evidence), evidence, requestId, toolCalls: calls };
        }
        contents.push(candidate);
        const responses = [];
        for (const call of functionCalls) {
          if (deadline - Date.now() < 1000) {
            success = true;
            return { answer: this.fallbackAnswer(evidence), evidence, requestId, toolCalls: calls };
          }
          calls++;
          const startedAt = Date.now();
          let result: unknown;
          let ok = true;
          try {
            result = await this.tools.execute(call.name, call.args ?? {}, actor);
          } catch (error) {
            ok = false;
            const status = error instanceof HttpException ? error.getStatus() : 503;
            result = { status: 'error', message: status === 400 ? 'Tool arguments were invalid.' : status === 404 ? 'No authorized matching record was found.' : 'Operational data is temporarily unavailable.' };
          }
          const serialized = JSON.stringify(result);
          if (serialized.length > 24_000) result = { status: 'truncated', message: 'Result exceeded the copilot evidence size limit. Refine filters or request fewer records.' };
          evidence.push({ tool: call.name, result });
          responses.push({ functionResponse: { name: call.name, response: { result } } });
          this.logger.log(JSON.stringify({ event: 'copilot_tool_execution', requestId, userId: actor.sub,
            tool: call.name, durationMs: Date.now()-startedAt, success: ok, callNumber: calls }));
        }
        contents.push({ role: 'user', parts: responses });
      }
      success = true;
      return { answer: this.fallbackAnswer(evidence), evidence, requestId, toolCalls: calls };
    } finally {
      this.inFlight--;
      this.logger.log(JSON.stringify({ event: 'copilot_request', requestId, userId: actor.sub, role: actor.role,
        toolCalls: calls, success, durationMs: Date.now() - requestStarted }));
    }
  }

  private fallbackAnswer(evidence: Evidence[]) {
    return evidence.length
      ? 'I retrieved current operational evidence, but could not complete a reliable summary. Review the evidence below; no operational changes were made.'
      : 'I could not retrieve operational evidence for this question. Please retry or provide a specific truck or shipment identifier.';
  }

  private isOperationalQuestion(question: string) {
    return /\b(truck|shipment|spoilage|telemetry|temperature|violation|delivery|rescue|insurance|shelf life|risk|eta|route)\b/i.test(question);
  }

  private hasNoUsableData(value: any): boolean {
    if (!value || typeof value !== 'object') return true;
    if (['error','rejected','not_found','no_persisted_risk','no_trucks','no_open_shipments','no_telemetry_in_window',
      'telemetry_unavailable','ambiguous_reference'].includes(value.status)) return true;
    if (Array.isArray(value.results)) return value.results.length === 0;
    if (Array.isArray(value.violations)) return value.violations.length === 0 && value.telemetryStatus === 'missing';
    if (value.status === 'available' && Array.isArray(value.evidence?.recentReadings)) {
      return value.evidence.recentReadings.length === 0;
    }
    return false;
  }

  async generateIncidentSummary(context: Record<string, unknown>): Promise<string> {
    const prompt = [
      'Generate a concise 4-bullet executive cold-chain incident & compliance summary for a Fleet Owner/Auditor.',
      'Use ONLY the verified JSON data below. Do not claim a feature caused an incident.',
      '', JSON.stringify(context, null, 2),
    ].join('\n');
    const response = await this.generateContent([{ role: 'user', parts: [{ text: prompt }] }], { sub: 'incident-summary', role: 'system' }, randomUUID(), false);
    const text = response?.candidates?.[0]?.content?.parts?.find((part: any) => typeof part?.text === 'string')?.text;
    if (!text) throw new ServiceUnavailableException('Gemini AI returned an empty response.');
    return String(text).trim();
  }
}
