import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { VideoProcessor } from './video-processing/video.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with the video processor', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      // Unit test: the real queue would open a Redis connection.
      .overrideProvider(getQueueToken('video-processing'))
      .useValue({})
      .compile();

    expect(module.get(VideoProcessor)).toBeInstanceOf(VideoProcessor);
    await module.close();
  });
});
