---
paths:
  - 'nestjs-project/**/*.dto.ts'
description: 'DTO conventions for input validation and data transfer'
---

# DTO Rules

## Validation

- Always use `class-validator` decorators on every field (`@IsString()`, `@IsEmail()`, `@IsNotEmpty()`, etc.)
- Apply `class-transformer` decorators when type coercion is needed (e.g., `@Type(() => Number)`)

## OpenAPI Documentation

DTOs are the source of request/response schemas in the exported `openapi.json`. Field-level documentation is the DTO's responsibility — controllers document operations (status codes, summaries), not schemas.

### Request DTOs: explicit `@ApiProperty` (exception to the Swagger CLI plugin)

The `@nestjs/swagger` CLI plugin is configured in `nestjs-project/nest-cli.json` (`classValidatorShim: true`, `introspectComments: true`), but `npm run openapi:export` runs with `ts-node`, which does not apply it. A request DTO that relies on the plugin is therefore exported with `properties: {}` in `openapi.json`.

Every new request DTO must annotate each field with `@ApiProperty`, next to its `class-validator` decorators, including `description` and `example` (JSDoc comments do not reach the export either). The annotation can drift from the validation rule, so take limits and allowed values from the same constants as the validators:

```typescript
@ApiProperty({ minLength: 1, maxLength: VIDEO_TITLE_MAX_LENGTH, example: 'My first video' })
@IsString()
@IsNotEmpty()
@MaxLength(VIDEO_TITLE_MAX_LENGTH)
title: string;
```

Canonical request DTO: `nestjs-project/src/videos/dto/create-video.dto.ts`.

The request DTOs in `nestjs-project/src/auth/dto/` are not annotated yet and are still exported with empty bodies. This is an open pending item, not a pattern to copy.

### Other cases that require `@ApiProperty`

These also need it, with or without the plugin:

- **Response DTOs** — shapes that are not validated input have no `class-validator` decorators, so the plugin has nothing to introspect. Every field needs `@ApiProperty`. Canonical example: `nestjs-project/src/common/openapi/api-error-envelope.dto.ts`.
- **Polymorphic / union types** (e.g., `string | string[]`, `oneOf`) — the plugin does not infer unions. Use `@ApiProperty({ oneOf: [...] })`.
- **Optional / nullable fields on a response DTO** — declare `@ApiProperty({ required: false, nullable: true })`.
- **Controlled `example`** that differs from the inferred type (UUID, ISO date, formatted slug, etc.).

### Reuse the shared error envelope

The error envelope is a single DTO across the project (`ApiErrorEnvelope`), referenced from controllers via `getSchemaPath(ApiErrorEnvelope)`. Do not create per-module error DTOs — extend or reuse the envelope instead.

## Separation of Concerns

- Create separate DTOs per operation: `CreateXDto`, `UpdateXDto`, `QueryXDto`
- Never use an entity class as a DTO — entities are database models, DTOs are API contracts
- For update DTOs, use `PartialType(CreateXDto)` from `@nestjs/mapped-types` to avoid duplication

## Naming

- File naming: `create-user.dto.ts`, `update-video.dto.ts`, `query-channel.dto.ts`
- Class naming: `CreateUserDto`, `UpdateVideoDto`, `QueryChannelDto`
