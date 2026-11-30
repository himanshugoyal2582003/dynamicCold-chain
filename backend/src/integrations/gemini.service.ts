import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

@Injectable()
export class GeminiService {
  private readonly logger = new Logger(GeminiService.name);

  private async generateText(prompt: string): Promise<string> {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new ServiceUnavailableException('GEMINI_API_KEY is not configured.');
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.35, maxOutputTokens: 600 },
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      this.logger.warn(`Gemini API returned HTTP ${res.status}: ${detail.slice(0, 200)}`);
      throw new ServiceUnavailableException(`Gemini AI service unavailable (HTTP ${res.status}).`);
    }

    const data = (await res.json()) as any;
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      throw new ServiceUnavailableException('Gemini AI returned an empty response.');
    }
    return String(text).trim();
  }

  async askCopilot(question: string, context: Record<string, unknown>): Promise<string> {
    const prompt = [
      'You are the ColdChain Fleet AI Advisor.',
      'Give concise, actionable, plain-English guidance grounded ONLY in the fleet telemetry, LSTM spoilage/insurance data, and trip context below.',
      'Do not invent sensor readings or truck IDs not present in the context.',
      '',
      `Fleet Context:\n${JSON.stringify(context, null, 2)}`,
      '',
      `User Question: ${question}`,
    ].join('\n');
    return this.generateText(prompt);
  }

  async generateIncidentSummary(context: Record<string, unknown>): Promise<string> {
    const prompt = [
      'Generate a concise 4-bullet executive cold-chain incident & compliance summary for a Fleet Owner/Auditor.',
      'Cover: (1) thermal stability & SpoilageLSTM risk, (2) trip & door-seal compliance, (3) InsuranceLSTM premium impact in INR (₹), and (4) recommended next action.',
      'Use ONLY the verified JSON data below.',
      '',
      JSON.stringify(context, null, 2),
    ].join('\n');
    return this.generateText(prompt);
  }
}
