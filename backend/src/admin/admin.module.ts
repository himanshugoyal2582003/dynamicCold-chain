import { Module } from '@nestjs/common';
import { AdminService } from './admin.service';
import { AdminController } from './admin.controller';
import { NeonModule } from '../neon/neon.module';
import { MlopsService } from './mlops.service';

@Module({
  imports: [NeonModule],
  providers: [AdminService, MlopsService],
  controllers: [AdminController],
})
export class AdminModule {}
