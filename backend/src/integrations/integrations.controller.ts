import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';
import { NeonService } from '../neon/neon.service';
import { IotService } from '../iot/iot.service';
import { BrevoService } from './brevo.service';
import { GeminiService } from './gemini.service';
import { StripeService } from './stripe.service';

@Controller('api/integrations')
export class IntegrationsController {
  constructor(
    private readonly neonService: NeonService,
    private readonly iotService: IotService,
    private readonly brevoService: BrevoService,
    private readonly geminiService: GeminiService,
    private readonly stripeService: StripeService,
  ) {}

  @Post('brevo/fleet-summary')
  async sendFleetSummary(@Req() req: Request) {
    if (!req.user) throw new UnauthorizedException('Authentication required.');
    if (!['admin', 'owner'].includes(req.user.role)) {
      throw new ForbiddenException('Only administrators and fleet owners can send fleet summaries.');
    }
    const sql = this.neonService.getSql();
    if (!sql) throw new BadRequestException('Database unavailable.');

    const trucks = req.user.role === 'admin'
      ? await sql`SELECT plate_number, status, target_temp_c, current_insurance_price, insurance_risk_score FROM trucks WHERE active = true ORDER BY plate_number`
      : await sql`SELECT plate_number, status, target_temp_c, current_insurance_price, insurance_risk_score FROM trucks WHERE owner_id = ${req.user.sub}::uuid AND active = true ORDER BY plate_number`;

    const result = await this.brevoService.sendFleetSummaryEmail({
      to: req.user.email,
      toName: req.user.name,
      trucks: trucks as any[],
    });
    if (!result.sent) {
      throw new BadRequestException(result.reason || 'Failed to send Brevo summary email.');
    }
    return { success: true, recipient: req.user.email, messageId: result.messageId };
  }

  @Post('gemini/copilot')
  async copilot(@Req() req: Request, @Body() body: { question?: string; truckId?: string }) {
    if (!req.user) throw new UnauthorizedException('Authentication required.');
    const question = body?.question?.trim();
    if (!question) throw new BadRequestException('question is required.');

    const sql = this.neonService.getSql();
    let trucks: any[] = [];
    if (sql) {
      if (body.truckId) {
        const hasAccess = await this.iotService.verifyTruckAccess(req.user, body.truckId);
        if (!hasAccess) throw new ForbiddenException('Access denied to this truck.');
        trucks = await sql`SELECT id, plate_number, type, status, target_temp_c, current_insurance_price, insurance_risk_score, insurance_status FROM trucks WHERE id = ${body.truckId}::uuid LIMIT 1`;
      } else if (req.user.role === 'admin') {
        trucks = await sql`SELECT id, plate_number, type, status, target_temp_c, current_insurance_price, insurance_risk_score, insurance_status FROM trucks WHERE active = true LIMIT 15`;
      } else if (req.user.role === 'owner') {
        trucks = await sql`SELECT id, plate_number, type, status, target_temp_c, current_insurance_price, insurance_risk_score, insurance_status FROM trucks WHERE owner_id = ${req.user.sub}::uuid AND active = true LIMIT 15`;
      } else if (req.user.truckId) {
        trucks = await sql`SELECT id, plate_number, type, status, target_temp_c, current_insurance_price, insurance_risk_score, insurance_status FROM trucks WHERE id = ${req.user.truckId}::uuid LIMIT 1`;
      }
    }

    const liveTelemetry = trucks.map((t) => ({
      plate_number: t.plate_number,
      telemetry: this.iotService.getTelemetryForTruck(t.id),
    }));

    const answer = await this.geminiService.askCopilot(question, {
      role: req.user.role,
      trucks,
      liveTelemetry,
    });
    return { success: true, answer };
  }

  @Post('gemini/summary/:truckId')
  async truckSummary(@Req() req: Request, @Param('truckId') truckId: string) {
    if (!req.user) throw new UnauthorizedException('Authentication required.');
    const hasAccess = await this.iotService.verifyTruckAccess(req.user, truckId);
    if (!hasAccess) throw new ForbiddenException('Access denied to this truck.');

    const sql = this.neonService.getSql();
    if (!sql) throw new BadRequestException('Database unavailable.');
    const [truckRows, trips, issues, history] = await Promise.all([
      sql`SELECT id, plate_number, type, status, target_temp_c, base_insurance_price, current_insurance_price, insurance_risk_score, insurance_status FROM trucks WHERE id = ${truckId}::uuid LIMIT 1`,
      sql`SELECT origin, destination, cargo_type, status, started_at, ended_at FROM trips WHERE truck_id = ${truckId}::uuid ORDER BY assigned_at DESC LIMIT 5`,
      sql`SELECT description, status, created_at FROM issues WHERE truck_id = ${truckId}::uuid ORDER BY created_at DESC LIMIT 5`,
      this.iotService.getTelemetryHistory(truckId, 10),
    ]);
    if (!truckRows.length) throw new BadRequestException('Truck not found.');

    const summary = await this.geminiService.generateIncidentSummary({
      truck: truckRows[0],
      recentTrips: trips,
      recentIssues: issues,
      recentTelemetrySnapshots: history,
    });
    return { success: true, truckId, summary };
  }

  @Post('stripe/checkout')
  async createCheckout(@Req() req: Request, @Body() body: { truckId?: string }) {
    if (!req.user) throw new UnauthorizedException('Authentication required.');
    if (!['owner', 'admin'].includes(req.user.role)) {
      throw new ForbiddenException('Only fleet owners and administrators can initiate insurance payments.');
    }
    if (!body?.truckId) throw new BadRequestException('truckId is required.');

    const hasAccess = await this.iotService.verifyTruckAccess(req.user, body.truckId);
    if (!hasAccess) throw new ForbiddenException('Access denied to this vehicle.');

    const sql = this.neonService.getSql();
    if (!sql) throw new BadRequestException('Database unavailable.');
    const rows = await sql`SELECT id, plate_number, current_insurance_price, base_insurance_price FROM trucks WHERE id = ${body.truckId}::uuid AND active = true LIMIT 1`;
    if (!rows.length) throw new BadRequestException('Truck not found.');
    const truck = rows[0];

    const originHeader = req.headers.origin || process.env.CORS_ORIGIN?.split(',')[0]?.trim() || 'http://localhost:3000';
    return this.stripeService.createInsuranceCheckoutSession({
      ownerId: req.user.sub,
      ownerEmail: req.user.email,
      truckId: truck.id,
      plateNumber: truck.plate_number,
      amountInr: Number(truck.current_insurance_price ?? truck.base_insurance_price ?? 450),
      originUrl: String(originHeader),
    });
  }

  @Post('stripe/verify')
  async verifyCheckout(@Req() req: Request, @Body() body: { sessionId?: string }) {
    if (!req.user) throw new UnauthorizedException('Authentication required.');
    if (!body?.sessionId) throw new BadRequestException('sessionId is required.');
    return this.stripeService.verifyCheckoutSession(body.sessionId, req.user.sub);
  }

  @Get('stripe/payments')
  async listPayments(@Req() req: Request) {
    if (!req.user) throw new UnauthorizedException('Authentication required.');
    if (!['owner', 'admin'].includes(req.user.role)) {
      throw new ForbiddenException('Access denied.');
    }
    return { success: true, payments: await this.stripeService.listPayments(req.user) };
  }
}
