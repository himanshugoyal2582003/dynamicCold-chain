import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { NeonService } from '../neon/neon.service';

@Injectable()
export class StripeService implements OnModuleInit {
  private readonly logger = new Logger(StripeService.name);

  constructor(private readonly neonService: NeonService) {}

  async onModuleInit() {
    if (process.env.NODE_ENV === 'production') return;
    const sql = this.neonService.getSql();
    if (!sql) return;
    try {
      await sql`
        CREATE TABLE IF NOT EXISTS insurance_payments (
          id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
          session_id VARCHAR(255) UNIQUE NOT NULL,
          owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          truck_id UUID NOT NULL REFERENCES trucks(id) ON DELETE CASCADE,
          plate_number VARCHAR(50),
          amount_inr NUMERIC(10,2) NOT NULL,
          currency VARCHAR(10) NOT NULL DEFAULT 'inr',
          status VARCHAR(30) NOT NULL DEFAULT 'pending',
          checkout_url TEXT,
          paid_at TIMESTAMP,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
      `;
    } catch (e: any) {
      this.logger.warn(`Could not ensure insurance_payments table: ${e.message}`);
    }
  }

  private getStripeKey(): string {
    const key = process.env.STRIPE_SECRET_KEY?.trim();
    if (!key) throw new ServiceUnavailableException('STRIPE_SECRET_KEY is not configured.');
    return key;
  }

  async createInsuranceCheckoutSession(params: {
    ownerId: string;
    ownerEmail: string;
    truckId: string;
    plateNumber: string;
    amountInr: number;
    originUrl: string;
  }) {
    const sql = this.neonService.getSql();
    if (!sql) throw new ServiceUnavailableException('Database unavailable.');
    const secretKey = this.getStripeKey();

    const amount = Math.max(50, Number(params.amountInr) || 450);
    const unitAmountPaise = Math.round(amount * 100);
    const base = params.originUrl.replace(/\/$/, '');

    const form = new URLSearchParams({
      mode: 'payment',
      'line_items[0][price_data][currency]': 'inr',
      'line_items[0][price_data][product_data][name]': `ColdChain AI Fleet Insurance — ${params.plateNumber}`,
      'line_items[0][price_data][product_data][description]': 'Monthly InsuranceLSTM dynamic cold-chain coverage',
      'line_items[0][price_data][unit_amount]': String(unitAmountPaise),
      'line_items[0][quantity]': '1',
      customer_email: params.ownerEmail,
      success_url: `${base}/owner?tab=insurance&stripe_session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${base}/owner?tab=insurance&stripe_cancelled=1`,
      'metadata[owner_id]': params.ownerId,
      'metadata[truck_id]': params.truckId,
      'metadata[plate_number]': params.plateNumber,
    });

    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(10000),
    });

    const data = (await res.json()) as any;
    if (!res.ok || !data?.id || !data?.url) {
      throw new BadRequestException(data?.error?.message || 'Failed to create Stripe Checkout session.');
    }

    await sql`
      INSERT INTO insurance_payments (session_id, owner_id, truck_id, plate_number, amount_inr, currency, status, checkout_url)
      VALUES (${data.id}, ${params.ownerId}::uuid, ${params.truckId}::uuid, ${params.plateNumber}, ${amount}, 'inr', 'pending', ${data.url})
      ON CONFLICT (session_id) DO NOTHING;
    `;

    return {
      success: true,
      sessionId: data.id,
      checkoutUrl: data.url,
      amountInr: amount,
    };
  }

  async verifyCheckoutSession(sessionId: string, ownerId: string) {
    const sql = this.neonService.getSql();
    if (!sql) throw new ServiceUnavailableException('Database unavailable.');
    const secretKey = this.getStripeKey();

    const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { Authorization: `Bearer ${secretKey}` },
      signal: AbortSignal.timeout(10000),
    });
    const session = (await res.json()) as any;
    if (!res.ok || !session?.id) {
      throw new BadRequestException(session?.error?.message || 'Could not verify Stripe session.');
    }
    if (session?.metadata?.owner_id && session.metadata.owner_id !== ownerId) {
      throw new BadRequestException('Stripe session does not belong to this account.');
    }

    const status = session.payment_status === 'paid' ? 'paid' : session.status || 'pending';
    await sql`
      UPDATE insurance_payments
      SET status = ${status},
          paid_at = CASE WHEN ${status} = 'paid' THEN COALESCE(paid_at, NOW()) ELSE paid_at END
      WHERE session_id = ${sessionId} AND owner_id = ${ownerId}::uuid;
    `;

    return { success: true, sessionId, status, paymentStatus: session.payment_status };
  }

  async listPayments(user: { sub: string; role: string }) {
    const sql = this.neonService.getSql();
    if (!sql) return [];
    if (user.role === 'admin') {
      return sql`
        SELECT p.*, u.name AS owner_name, u.email AS owner_email
        FROM insurance_payments p
        LEFT JOIN users u ON u.id = p.owner_id
        ORDER BY p.created_at DESC
        LIMIT 50;
      `;
    }
    return sql`
      SELECT * FROM insurance_payments
      WHERE owner_id = ${user.sub}::uuid
      ORDER BY created_at DESC
      LIMIT 50;
    `;
  }
}
