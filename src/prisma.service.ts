import { Global, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { fieldEncryption } from './common/field-encryption';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Prisma');

  constructor() {
    super();
    // The same client, but private fields are encrypted on write and decrypted on read.
    return this.$extends(fieldEncryption) as unknown as this;
  }

  async onModuleInit() {
    await this.$connect();
    // Open several connections now (in the background) so the first visitors do not each pay for a
    // new database connection (TLS + authentication), which is slow when the database is far away.
    const size = Math.min(Number(/[?&]connection_limit=(\d+)/.exec(process.env.DATABASE_URL ?? '')?.[1] ?? 5), 15);
    const started = Date.now();
    void Promise.all(Array.from({ length: size }, () => this.$queryRaw`select 1`))
      .then(() => this.log.log(`Database ready: ${size} connections opened in ${Date.now() - started} ms`))
      .catch((e: Error) => this.log.warn(`Database warm-up failed: ${e.message}`));
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }
}

@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class PrismaModule {}
