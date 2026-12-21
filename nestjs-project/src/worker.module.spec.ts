import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile successfully', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      // Unit test: the real queue would open a Redis connection.
      .overrideProvider(getQueueToken('video-processing'))
      .useValue({})
      .compile();

    expect(module).toBeDefined();
    await module.close();
  });
});
