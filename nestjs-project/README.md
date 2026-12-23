<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Ambiente local

Tudo roda em containers: execute os comandos `npm`/`npx` sempre dentro de `nestjs-api`, nunca no host. Os comandos `docker compose` rodam no host, a partir de `nestjs-project/`.

| Serviço | Função | Porta no host |
|---------|--------|---------------|
| `nestjs-api` | API (o container sobe ocioso) | 3000 |
| `nestjs-worker` | Processa os vídeos com `ffprobe`/`ffmpeg` | — |
| `db` | PostgreSQL 17 | 5432 |
| `redis` | Fila BullMQ (`maxmemory-policy noeviction`) | — |
| `minio` | Storage S3 local, buckets `video-originals` e `video-thumbnails` | 9000 |
| `mailpit` | SMTP de desenvolvimento | 1025 / 8025 (interface web) |

### Subir o ambiente e iniciar a API

```bash
cp .env.example .env                               # só na primeira vez
docker compose up -d                               # sobe todos os serviços, inclusive o worker
docker compose exec nestjs-api npm install         # só na primeira vez
docker compose exec nestjs-api npm run migration:run
docker compose exec nestjs-api npm run start:dev   # API em http://localhost:3000
```

Com `SWAGGER_ENABLED=true` no `.env`, a documentação fica em `http://localhost:3000/api/docs`. O contrato versionado é o `openapi.json`, regenerado com `npm run openapi:export`.

### Worker

O worker sobe com o `docker compose up -d`; não é preciso iniciá-lo à mão. Na primeira subida ele reinicia sozinho até as dependências npm estarem instaladas. Ele pode levar alguns minutos para ficar pronto, mesmo com o container já como `Up`: espere a mensagem `Connected to Redis`.

```bash
docker compose logs -f nestjs-worker      # acompanhar
docker compose restart nestjs-worker      # obrigatório após mudar o código (não há watch)
```

Cada job baixa o original para um diretório temporário do container, removido ao final: reserve até **10 GB de disco por job em execução**, mais a thumbnail. Se o processo for morto no meio de um job, o diretório temporário fica para trás.

### Upload e reprodução

Os bytes do vídeo não passam pela API: o cliente envia as partes (100 MiB cada, até 10.000.000.000 bytes no total) e reproduz ou baixa o arquivo direto do storage, por URLs pré-assinadas. As URLs são assinadas com `STORAGE_PUBLIC_ENDPOINT` (`http://localhost:9000`), o endereço que o cliente precisa alcançar; a API e o worker usam `STORAGE_ENDPOINT` (`http://minio:9000`). O host faz parte da assinatura, então a URL não pode ser reescrita depois.

No MinIO local, uploads multipart abandonados são removidos após 24h e o CORS é o padrão (qualquer origem), aceitável apenas em desenvolvimento.

Se a imagem `bitnamilegacy/minio` deixar de estar disponível, a alternativa local prevista é `rustfs/rustfs:1.1.0` (ainda não testada neste projeto).

## Testes

```bash
docker compose exec nestjs-api npm test -- --runInBand   # unitários e de integração
docker compose exec nestjs-api npm run test:e2e
```

As suítes compartilham o mesmo banco: rode um processo por vez. Elas precisam das migrations aplicadas e usam um prefixo de fila próprio, que o worker do Compose não consome.

## Produção: requisitos do S3

Em produção o storage é o S3, com os dois buckets privados. O projeto não provisiona essa infraestrutura; configure nela os itens abaixo.

**Lifecycle** no bucket dos originais, para remover uploads multipart abandonados (1 dia equivale às 24h do ambiente local):

```json
{
  "Rules": [
    {
      "ID": "abort-incomplete-uploads",
      "Status": "Enabled",
      "Filter": { "Prefix": "" },
      "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 1 }
    }
  ]
}
```

**BucketCORS** com as origins do frontend explícitas (nunca `*`), expondo `ETag` (o cliente o devolve na conclusão do upload) e os headers de Range:

```json
{
  "CORSRules": [
    {
      "AllowedOrigins": ["https://app.example.com"],
      "AllowedMethods": ["GET", "HEAD", "PUT"],
      "AllowedHeaders": ["Content-Type", "Range"],
      "ExposeHeaders": ["ETag", "Accept-Ranges", "Content-Range", "Content-Length"]
    }
  ]
}
```

Aplique com `aws s3api put-bucket-lifecycle-configuration` e `aws s3api put-bucket-cors`; cada comando substitui a configuração anterior do bucket. `STORAGE_PUBLIC_ENDPOINT` deve ser o endereço HTTPS público do storage.

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
