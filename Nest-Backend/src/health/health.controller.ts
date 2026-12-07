import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Public } from '../common/decorators/public.decorator';
import { runInTransaction } from '../common/db/transaction.helper';
import { RabbitmqService } from '../rabbitmq/rabbitmq.service';

@ApiTags('Health')
@Public()
@Controller('health')
export class HealthController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly rabbitmqService: RabbitmqService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Check PostgreSQL and RabbitMQ readiness' })
  async check() {
    let dbOk = false;
    try {
      await runInTransaction(this.dataSource, async (qr) => {
        await qr.query('SELECT 1');
      });
      dbOk = true;
    } catch {
      dbOk = false;
    }

    const rmqOk = this.rabbitmqService.isConnected();
    const body = {
      status: dbOk && rmqOk ? 'ok' : 'degraded',
      database: dbOk ? 'up' : 'down',
      rabbitmq: rmqOk ? 'up' : 'down',
    };

    if (!dbOk) {
      throw new ServiceUnavailableException(body);
    }

    return body;
  }
}
