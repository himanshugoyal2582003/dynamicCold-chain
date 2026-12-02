import { Global, Module, forwardRef } from '@nestjs/common';
import { NeonModule } from '../neon/neon.module';
import { IotModule } from '../iot/iot.module';
import { BrevoService } from './brevo.service';
import { CopilotToolsService } from './copilot-tools.service';
import { GeminiService } from './gemini.service';
import { StripeService } from './stripe.service';
import { IntegrationsController } from './integrations.controller';

@Global()
@Module({
  imports: [NeonModule, forwardRef(() => IotModule)],
  controllers: [IntegrationsController],
  providers: [BrevoService, CopilotToolsService, GeminiService, StripeService],
  exports: [BrevoService, GeminiService, StripeService],
})
export class IntegrationsModule {}
