import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import { ChannelsService } from './channels.service';
import { Channel } from './entities/channel.entity';

interface ManagerMock {
  findOne: jest.Mock<
    Promise<Channel | null>,
    [typeof Channel, { where: { nickname: string } }]
  >;
  create: jest.Mock<Channel, [typeof Channel, Partial<Channel>]>;
  save: jest.Mock<Promise<Channel>, [Channel]>;
}

const mockFindOne = () =>
  jest.fn<
    Promise<Channel | null>,
    [typeof Channel, { where: { nickname: string } }]
  >();
const mockCreate = () => jest.fn<Channel, [typeof Channel, Partial<Channel>]>();
const mockSave = () => jest.fn<Promise<Channel>, [Channel]>();

function makeManager(overrides: Partial<ManagerMock> = {}): ManagerMock {
  return {
    findOne: mockFindOne(),
    create: mockCreate(),
    save: mockSave(),
    ...overrides,
  };
}

function makeChannel(nickname: string): Channel {
  const channel = new Channel();
  channel.id = 'uuid';
  channel.nickname = nickname;
  channel.name = nickname;
  channel.user_id = 'user-id';
  channel.description = null;
  channel.created_at = new Date();
  channel.updated_at = new Date();
  return channel;
}

function makeUniqueError(): QueryFailedError {
  return Object.assign(new QueryFailedError('INSERT', [], new Error()), {
    code: '23505',
    detail: 'Key (nickname)=(abc) already exists.',
  });
}

function makeDataSource(manager: ManagerMock): DataSource {
  const transaction = jest.fn(
    (callback: (entityManager: EntityManager) => Promise<Channel>) =>
      callback(manager as unknown as EntityManager),
  );
  return { transaction } as unknown as DataSource;
}

describe('ChannelsService', () => {
  describe('createChannel', () => {
    it('derives nickname from email prefix and saves when no collision', async () => {
      const channel = makeChannel('test');
      const manager = makeManager({
        findOne: mockFindOne().mockResolvedValue(null),
        create: mockCreate().mockReturnValue(channel),
        save: mockSave().mockResolvedValue(channel),
      });
      const service = new ChannelsService(makeDataSource(manager));

      const result = await service.createChannel('user-id', 'test@example.com');

      expect(manager.findOne).toHaveBeenCalledWith(Channel, {
        where: { nickname: 'test' },
      });
      expect(manager.save).toHaveBeenCalledTimes(1);
      expect(result.nickname).toBe('test');
    });

    it('retries with suffix when pre-check finds existing nickname', async () => {
      const colliding = makeChannel('john');
      const resolved = makeChannel('john_abc');
      const manager = makeManager({
        findOne: mockFindOne()
          .mockResolvedValueOnce(colliding)
          .mockResolvedValueOnce(null),
        create: mockCreate().mockReturnValue(resolved),
        save: mockSave().mockResolvedValue(resolved),
      });
      const service = new ChannelsService(makeDataSource(manager));

      const result = await service.createChannel('user-id', 'john@example.com');

      expect(manager.findOne).toHaveBeenCalledTimes(2);
      expect(manager.save).toHaveBeenCalledTimes(1);
      expect(result.nickname).toMatch(/^john_[a-z0-9]{3}$/);
    });

    it('retries with suffix on concurrent unique constraint violation', async () => {
      const resolved = makeChannel('alice_abc');
      const manager = makeManager({
        findOne: mockFindOne()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null),
        create: mockCreate().mockReturnValue(resolved),
        save: mockSave()
          .mockRejectedValueOnce(makeUniqueError())
          .mockResolvedValueOnce(resolved),
      });
      const service = new ChannelsService(makeDataSource(manager));

      const result = await service.createChannel(
        'user-id',
        'alice@example.com',
      );

      expect(manager.save).toHaveBeenCalledTimes(2);
      expect(result.nickname).toMatch(/^alice/);
    });

    it('throws after exhausting max retries', async () => {
      const manager = makeManager({
        findOne: mockFindOne().mockResolvedValue(makeChannel('bob')),
        create: mockCreate(),
        save: mockSave(),
      });
      const service = new ChannelsService(makeDataSource(manager));

      await expect(
        service.createChannel('user-id', 'bob@example.com'),
      ).rejects.toThrow(
        'Nickname conflict could not be resolved after max retries',
      );
    });

    it('re-throws non-unique-constraint errors immediately', async () => {
      const unexpectedError = new Error('Connection lost');
      const channel = makeChannel('carol');
      const manager = makeManager({
        findOne: mockFindOne().mockResolvedValue(null),
        create: mockCreate().mockReturnValue(channel),
        save: mockSave().mockRejectedValue(unexpectedError),
      });
      const service = new ChannelsService(makeDataSource(manager));

      await expect(
        service.createChannel('user-id', 'carol@example.com'),
      ).rejects.toThrow('Connection lost');
      expect(manager.save).toHaveBeenCalledTimes(1);
    });
  });
});
