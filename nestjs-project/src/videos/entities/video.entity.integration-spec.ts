import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'video_owner@example.com', password: 'hashed' });
    channel = await dataSource
      .getRepository(Channel)
      .save({ name: 'Owner', nickname: 'owner', user_id: user.id });
  });

  function buildVideo(overrides: Partial<Video> = {}): Video {
    return videoRepository.create({
      id: randomUUID(),
      public_id: 'abc123DEF_-',
      channel_id: channel.id,
      title: 'My video',
      upload_id: 'upload-1',
      declared_size_bytes: 1024,
      ...overrides,
    });
  }

  it('should keep the application-generated id and default to draft', async () => {
    const id = randomUUID();

    await videoRepository.save(buildVideo({ id }));
    const found = await videoRepository.findOneByOrFail({ id });

    expect(found.status).toBe(VideoStatus.DRAFT);
    expect(found.created_at).toBeInstanceOf(Date);
    expect(found.updated_at).toBeInstanceOf(Date);
  });

  it('should leave processing columns null on a new video', async () => {
    const { id } = await videoRepository.save(buildVideo());
    const found = await videoRepository.findOneByOrFail({ id });

    expect(found).toMatchObject({
      failure_code: null,
      failure_message: null,
      size_bytes: null,
      duration: null,
      width: null,
      height: null,
      video_codec: null,
      audio_codec: null,
      container: null,
    });
  });

  it('should read bigint columns as numbers', async () => {
    const { id } = await videoRepository.save(
      buildVideo({
        declared_size_bytes: 10_000_000_000,
        size_bytes: 10_000_000_000,
      }),
    );
    const found = await videoRepository.findOneByOrFail({ id });

    expect(found.declared_size_bytes).toBe(10_000_000_000);
    expect(found.size_bytes).toBe(10_000_000_000);
  });

  it('should reject a duplicate public_id', async () => {
    await videoRepository.save(buildVideo());

    await expect(videoRepository.save(buildVideo())).rejects.toMatchObject({
      driverError: { code: '23505' },
    });
  });

  it('should reject a title longer than 100 characters', async () => {
    await expect(
      videoRepository.save(buildVideo({ title: 'a'.repeat(101) })),
    ).rejects.toMatchObject({ driverError: { code: '22001' } });
  });

  it('should reject a status outside the enum', async () => {
    await expect(
      videoRepository.save(buildVideo({ status: 'deleted' as VideoStatus })),
    ).rejects.toMatchObject({ driverError: { code: '22P02' } });
  });

  it('should reject a channel_id that does not exist', async () => {
    await expect(
      videoRepository.save(buildVideo({ channel_id: randomUUID() })),
    ).rejects.toMatchObject({ driverError: { code: '23503' } });
  });

  it('should load the owning channel', async () => {
    const { id } = await videoRepository.save(buildVideo());

    const found = await videoRepository.findOneOrFail({
      where: { id },
      relations: ['channel'],
    });

    expect(found.channel.nickname).toBe('owner');
  });
});
