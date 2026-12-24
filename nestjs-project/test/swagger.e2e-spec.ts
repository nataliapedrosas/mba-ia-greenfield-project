import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SwaggerModule } from '@nestjs/swagger';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { buildSwaggerConfig } from '../src/swagger/swagger-document';

interface Operation {
  security?: Record<string, string[]>[];
  requestBody?: {
    required?: boolean;
    content: Record<string, { schema: { $ref: string } }>;
  };
  responses: Record<string, unknown>;
}

interface OpenApiBody {
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: Record<
      string,
      { properties: Record<string, unknown>; required?: string[] }
    >;
  };
}

const REQUIRED_TOKEN = [{ 'access-token': [] }];
// The empty requirement is what makes the token optional.
const OPTIONAL_TOKEN = [{ 'access-token': [] }, {}];

// The nine video routes of the plan, with every response they declare.
const VIDEO_ROUTES: [string, string, string[], object[]][] = [
  ['post', '/videos', ['201', '400', '401', '429', '503'], REQUIRED_TOKEN],
  [
    'post',
    '/videos/{id}/upload/part-urls',
    ['200', '400', '401', '404', '409', '410', '429', '503'],
    REQUIRED_TOKEN,
  ],
  [
    'get',
    '/videos/{id}/upload/parts',
    ['200', '401', '404', '409', '410', '429', '503'],
    REQUIRED_TOKEN,
  ],
  [
    'post',
    '/videos/{id}/upload/complete',
    ['202', '400', '401', '404', '410', '422', '429', '503'],
    REQUIRED_TOKEN,
  ],
  [
    'delete',
    '/videos/{id}/upload',
    ['204', '401', '404', '409', '429', '503'],
    REQUIRED_TOKEN,
  ],
  [
    'post',
    '/videos/{id}/reprocess',
    ['202', '401', '404', '409', '422', '429', '503'],
    REQUIRED_TOKEN,
  ],
  ['get', '/videos/{id}', ['200', '401', '404', '429'], OPTIONAL_TOKEN],
  ['get', '/videos/{id}/stream', ['200', '401', '404', '429'], OPTIONAL_TOKEN],
  [
    'get',
    '/videos/{id}/download',
    ['200', '401', '404', '429'],
    OPTIONAL_TOKEN,
  ],
];

const REQUEST_BODIES: [string, string, string[]][] = [
  ['/videos', 'CreateVideoDto', ['title', 'mimeType', 'sizeBytes']],
  ['/videos/{id}/upload/part-urls', 'PartUrlsDto', ['partNumbers']],
  ['/videos/{id}/upload/complete', 'CompleteUploadDto', ['parts']],
];

async function createApp(withSwagger: boolean): Promise<INestApplication<App>> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );

  if (withSwagger) {
    const document = SwaggerModule.createDocument(app, buildSwaggerConfig());
    SwaggerModule.setup('api/docs', app, document, {
      customSiteTitle: 'StreamTube API Docs',
      swaggerOptions: { persistAuthorization: true },
    });
  }

  await app.init();
  return app;
}

describe('Swagger endpoints (e2e)', () => {
  describe('when SWAGGER_ENABLED=true', () => {
    let app: INestApplication<App>;

    beforeAll(async () => {
      process.env.SWAGGER_ENABLED = 'true';
      app = await createApp(true);
    });

    afterAll(async () => {
      await app.close();
      delete process.env.SWAGGER_ENABLED;
    });

    it('GET /api/docs returns 200 with HTML containing the custom title', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/docs')
        .expect(200);
      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.text).toContain('StreamTube API Docs');
    });

    it('GET /api/docs-json returns 200 with valid OpenAPI JSON', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/docs-json')
        .expect(200);
      expect(res.headers['content-type']).toMatch(/application\/json/);
      const doc = res.body as Record<string, unknown>;
      expect((doc.info as Record<string, unknown>).title).toBe(
        'StreamTube API',
      );
      expect(
        (doc.components as Record<string, unknown>)?.securitySchemes as Record<
          string,
          unknown
        >,
      ).toMatchObject({
        'access-token': { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      });
    });

    it('documents no video route besides the nine of the plan', async () => {
      const res = await request(app.getHttpServer()).get('/api/docs-json');
      const { paths } = res.body as OpenApiBody;

      const documented = Object.entries(paths)
        .filter(([path]) => path.startsWith('/videos'))
        .flatMap(([path, operations]) =>
          Object.keys(operations).map((method) => `${method} ${path}`),
        );
      expect(documented.sort()).toEqual(
        VIDEO_ROUTES.map(([method, path]) => `${method} ${path}`).sort(),
      );
    });

    it.each(VIDEO_ROUTES)(
      'documents the responses and authentication of %s %s',
      async (method, path, statuses, security) => {
        const res = await request(app.getHttpServer()).get('/api/docs-json');

        const operation = (res.body as OpenApiBody).paths[path][method];
        expect(Object.keys(operation.responses).sort()).toEqual(statuses);
        expect(operation.security).toEqual(security);
      },
    );

    // Jest does not run the Swagger CLI plugin, just like `openapi:export`.
    it.each(REQUEST_BODIES)(
      'documents the request body of post %s',
      async (path, dto, fields) => {
        const res = await request(app.getHttpServer()).get('/api/docs-json');
        const { paths, components } = res.body as OpenApiBody;

        const body = paths[path].post.requestBody!;
        expect(body.required).toBe(true);
        expect(body.content['application/json'].schema.$ref).toBe(
          `#/components/schemas/${dto}`,
        );
        const schema = components.schemas[dto];
        expect(Object.keys(schema.properties)).toEqual(fields);
        expect(schema.required).toEqual(fields);
      },
    );

    it('GET /api/docs-yaml returns 200 with YAML content', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/docs-yaml')
        .expect(200);
      expect(res.headers['content-type']).toMatch(/yaml/);
    });
  });

  describe('when SWAGGER_ENABLED is not set', () => {
    let app: INestApplication<App>;

    beforeAll(async () => {
      delete process.env.SWAGGER_ENABLED;
      app = await createApp(false);
    });

    afterAll(async () => {
      await app.close();
    });

    it('GET /api/docs returns 404', async () => {
      await request(app.getHttpServer()).get('/api/docs').expect(404);
    });

    it('GET /api/docs-json returns 404', async () => {
      await request(app.getHttpServer()).get('/api/docs-json').expect(404);
    });

    it('GET /api/docs-yaml returns 404', async () => {
      await request(app.getHttpServer()).get('/api/docs-yaml').expect(404);
    });
  });
});
