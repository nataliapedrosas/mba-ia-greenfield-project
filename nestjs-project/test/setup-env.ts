// Loaded after `dotenv/config`: overrides what differs when running tests.

// Inside a container `localhost` is the container itself.
process.env.STORAGE_PUBLIC_ENDPOINT = 'http://minio:9000';
// Keeps the always-on Compose worker from consuming jobs created by tests.
process.env.QUEUE_PREFIX = 'bull-test';
