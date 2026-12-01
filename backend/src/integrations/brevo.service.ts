import { Injectable, Logger } from '@nestjs/common';

function escapeHtml(value: string): string {
  return String(value || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c] as string);
}

@Injectable()
export class BrevoService {
  private readonly logger = new Logger(BrevoService.name);
  private readonly criticalAlertCooldown = new Map<string, number>();
  private readonly ALERT_COOLDOWN_MS = 10 * 60 * 1000;

  isConfigured(): boolean {
    return Boolean(process.env.BREVO_API_KEY?.trim() && process.env.BREVO_FROM_EMAIL?.trim());
  }

  async sendEmail(params: { to: string; toName?: string; subject: string; html: string }): Promise<{ sent: boolean; messageId?: string; reason?: string }> {
    const apiKey = process.env.BREVO_API_KEY?.trim();
    const fromEmail = process.env.BREVO_FROM_EMAIL?.trim();
    const fromName = process.env.BREVO_FROM_NAME?.trim() || 'ColdChain Fleet Intelligence';

    if (!apiKey || !fromEmail) {
      return { sent: false, reason: 'Brevo API key or sender email not configured.' };
    }
    if (!params.to?.trim()) {
      return { sent: false, reason: 'Recipient email is missing.' };
    }

    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'accept': 'application/json',
          'content-type': 'application/json',
          'api-key': apiKey,
        },
        body: JSON.stringify({
          sender: { name: fromName, email: fromEmail },
          to: [{ email: params.to.trim(), ...(params.toName ? { name: params.toName } : {}) }],
          subject: params.subject,
          htmlContent: params.html,
        }),
        signal: AbortSignal.timeout(8000),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        this.logger.warn(`Brevo API returned HTTP ${res.status}: ${text.slice(0, 200)}`);
        return { sent: false, reason: `Brevo HTTP ${res.status}` };
      }

      const data = (await res.json().catch(() => ({}))) as any;
      return { sent: true, messageId: data?.messageId };
    } catch (err: any) {
      this.logger.warn(`Brevo email send failed: ${err?.message || err}`);
      return { sent: false, reason: err?.message || 'Network error' };
    }
  }

  async sendCriticalTempAlert(params: {
    ownerEmail: string;
    ownerName?: string;
    truckId: string;
    plateNumber: string;
    temperature: number;
    targetTemp: number;
    riskLevel: string;
    recommendation?: string | null;
  }) {
    const lastSent = this.criticalAlertCooldown.get(params.truckId) || 0;
    if (Date.now() - lastSent < this.ALERT_COOLDOWN_MS) return;
    this.criticalAlertCooldown.set(params.truckId, Date.now());

    const subject = `[CRITICAL ALERT] ${params.plateNumber} Cargo Temp ${params.temperature.toFixed(1)}°C`;
    const html = `
      <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e3e1dc;border-radius:8px;overflow:hidden">
        <div style="background:#14171c;color:#fff;padding:16px 20px">
          <strong style="color:#b08d3c;letter-spacing:1px">COLDCHAIN · CRITICAL THERMAL ALERT</strong>
        </div>
        <div style="padding:20px;background:#ffffff;color:#14171c">
          <p>Hello ${escapeHtml(params.ownerName || 'Fleet Manager')},</p>
          <p>Vehicle <strong>${escapeHtml(params.plateNumber)}</strong> triggered a <strong>${escapeHtml(params.riskLevel)}</strong> spoilage alert:</p>
          <ul>
            <li><strong>Current Temperature:</strong> ${params.temperature.toFixed(1)}°C</li>
            <li><strong>Target Setpoint:</strong> ${params.targetTemp.toFixed(1)}°C</li>
            <li><strong>AI Recommendation:</strong> ${escapeHtml(params.recommendation || 'Inspect compressor and reroute to nearest cold hub.')}</li>
          </ul>
          <p style="font-size:12px;color:#5b6470">Automated alert from ColdChain Fleet Intelligence.</p>
        </div>
      </div>
    `;
    await this.sendEmail({ to: params.ownerEmail, toName: params.ownerName, subject, html });
  }

  async sendTripAssignedEmail(params: {
    driverEmail: string;
    driverName?: string;
    plateNumber: string;
    origin: string;
    destination: string;
    cargoType: string;
  }) {
    const subject = `New Trip Assigned: ${params.origin} → ${params.destination} (${params.plateNumber})`;
    const html = `
      <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e3e1dc;border-radius:8px;overflow:hidden">
        <div style="background:#14171c;color:#fff;padding:16px 20px">
          <strong style="color:#b08d3c;letter-spacing:1px">COLDCHAIN · TRIP DISPATCHED</strong>
        </div>
        <div style="padding:20px;background:#ffffff;color:#14171c">
          <p>Hello ${escapeHtml(params.driverName || 'Driver')},</p>
          <p>A new cold-chain shipment has been assigned to your vehicle <strong>${escapeHtml(params.plateNumber)}</strong>:</p>
          <ul>
            <li><strong>Route:</strong> ${escapeHtml(params.origin)} &rarr; ${escapeHtml(params.destination)}</li>
            <li><strong>Cargo:</strong> ${escapeHtml(params.cargoType)}</li>
          </ul>
          <p>Open your Driver Control Panel and click <strong>Start Trip</strong> when ready to depart.</p>
        </div>
      </div>
    `;
    await this.sendEmail({ to: params.driverEmail, toName: params.driverName, subject, html });
  }

  async sendDriverAccountEmail(params: { email: string; name: string; truckPlate?: string | null }) {
    const appUrl = (process.env.APP_URL || process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/$/, '');
    const plate = params.truckPlate ? `<p>Your assigned truck is <strong>${escapeHtml(params.truckPlate)}</strong>.</p>` : '';
    return this.sendEmail({
      to: params.email, toName: params.name, subject: 'Your ColdChain driver account is ready',
      html: `<p>Hello ${escapeHtml(params.name)},</p><p>Your driver account (${escapeHtml(params.email)}) is ready. Use the password provided by your fleet owner to sign in.</p>${plate}<p><a href="${escapeHtml(appUrl)}/login?role=truckUser">Open your Driver Control Panel</a></p>`,
    });
  }

  async sendTruckAssignedEmail(params: { email: string; name: string; plateNumber: string }) {
    const appUrl = (process.env.APP_URL || process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/$/, '');
    return this.sendEmail({
      to: params.email, toName: params.name, subject: `Truck assigned: ${params.plateNumber}`,
      html: `<p>Hello ${escapeHtml(params.name)},</p><p>Truck <strong>${escapeHtml(params.plateNumber)}</strong> has been assigned to your account.</p><p><a href="${escapeHtml(appUrl)}/login">Open your Driver Control Panel</a></p>`,
    });
  }

  async sendIssueReportedEmail(params: {
    ownerEmail: string;
    ownerName?: string;
    driverName?: string;
    plateNumber: string;
    description: string;
  }) {
    const subject = `[ISSUE REPORTED] ${params.plateNumber} — Driver Alert`;
    const html = `
      <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e3e1dc;border-radius:8px;overflow:hidden">
        <div style="background:#14171c;color:#fff;padding:16px 20px">
          <strong style="color:#b08d3c;letter-spacing:1px">COLDCHAIN · DRIVER ISSUE REPORT</strong>
        </div>
        <div style="padding:20px;background:#ffffff;color:#14171c">
          <p>Hello ${escapeHtml(params.ownerName || 'Fleet Owner')},</p>
          <p>Driver <strong>${escapeHtml(params.driverName || 'Assigned Driver')}</strong> flagged an issue on <strong>${escapeHtml(params.plateNumber)}</strong>:</p>
          <blockquote style="background:#f7f6f3;border-left:3px solid #a3262a;padding:10px 14px;margin:12px 0">
            ${escapeHtml(params.description)}
          </blockquote>
        </div>
      </div>
    `;
    await this.sendEmail({ to: params.ownerEmail, toName: params.ownerName, subject, html });
  }

  async sendFleetSummaryEmail(params: {
    to: string;
    toName?: string;
    trucks: Array<{ plate_number: string; status: string; target_temp_c: number; current_insurance_price: number; insurance_risk_score: number }>;
  }) {
    const totalMonthly = params.trucks.reduce((sum, t) => sum + Number(t.current_insurance_price || 450), 0);
    const rowsHtml = params.trucks
      .map(
        (t) => `<tr>
          <td style="padding:6px 10px;border-bottom:1px solid #e3e1dc">${escapeHtml(t.plate_number)}</td>
          <td style="padding:6px 10px;border-bottom:1px solid #e3e1dc">${escapeHtml(t.status)}</td>
          <td style="padding:6px 10px;border-bottom:1px solid #e3e1dc">${Number(t.target_temp_c).toFixed(1)}°C</td>
          <td style="padding:6px 10px;border-bottom:1px solid #e3e1dc">₹${Number(t.current_insurance_price || 450).toFixed(0)}/mo</td>
          <td style="padding:6px 10px;border-bottom:1px solid #e3e1dc">${Number(t.insurance_risk_score || 15).toFixed(0)}/100</td>
        </tr>`,
      )
      .join('');

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;border:1px solid #e3e1dc;border-radius:8px;overflow:hidden">
        <div style="background:#14171c;color:#fff;padding:16px 20px">
          <strong style="color:#b08d3c;letter-spacing:1px">COLDCHAIN · FLEET &amp; INSURANCE SUMMARY</strong>
        </div>
        <div style="padding:20px;background:#ffffff;color:#14171c">
          <p>Hello ${escapeHtml(params.toName || 'Fleet Manager')},</p>
          <p>Here is your current fleet status across <strong>${params.trucks.length}</strong> vehicles (Total AI Insurance: <strong>₹${totalMonthly.toFixed(0)}/mo</strong>):</p>
          <table style="width:100%;border-collapse:collapse;font-size:13px">
            <thead>
              <tr style="background:#f7f6f3;text-align:left">
                <th style="padding:8px 10px">Plate</th>
                <th style="padding:8px 10px">Status</th>
                <th style="padding:8px 10px">Target</th>
                <th style="padding:8px 10px">Insurance</th>
                <th style="padding:8px 10px">Risk</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
    return this.sendEmail({
      to: params.to,
      toName: params.toName,
      subject: `ColdChain Fleet & Insurance Summary (${params.trucks.length} Trucks · ₹${totalMonthly.toFixed(0)}/mo)`,
      html,
    });
  }
}
