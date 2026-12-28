import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { decryptBuffer, encryptBuffer } from '../common/crypto';
import { config } from '../config';

/** Stores uploads in S3-compatible object storage, or on local disk (development, or STORAGE_DRIVER=disk). */
@Injectable()
export class StorageService {
  private readonly log = new Logger('StorageService');
  private readonly s3 = config.storage.bucket
    ? new S3Client({
        region: config.storage.region,
        endpoint: config.storage.endpoint,
        forcePathStyle: !!config.storage.endpoint,
        credentials: { accessKeyId: config.storage.accessKeyId, secretAccessKey: config.storage.secretAccessKey },
      })
    : null;

  constructor() {
    if (!this.s3) {
      if (config.isProduction && !config.storage.onDisk) {
        throw new Error('Set S3_BUCKET (or MINIO_BUCKET) in production, or STORAGE_DRIVER=disk on a server with a permanent disk');
      }
      this.log.warn(`Storing uploads on local disk in ${this.localRoot}`);
    } else {
      this.log.log(`Storing uploads in bucket "${config.storage.bucket}" at ${config.storage.endpoint ?? 'AWS S3'}`);
    }
  }

  /** Logs the storage error for staff with server access and gives the user a clear, safe message. */
  private unavailable(action: string, err: unknown) {
    const e = err as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
    this.log.error(`File storage ${action} failed (bucket "${config.storage.bucket}"): ${e?.name} ${e?.$metadata?.httpStatusCode ?? ''} ${e?.message ?? ''}`);
    const hint =
      e?.name === 'InvalidBucketName' || e?.name === 'NoSuchBucket'
        ? ' The storage bucket is missing or its name is invalid; an administrator needs to check the storage settings.'
        : e?.name === 'AccessDenied' || e?.name === 'InvalidAccessKeyId' || e?.name === 'SignatureDoesNotMatch'
          ? ' The storage credentials were refused; an administrator needs to check them.'
          : ' Please try again in a moment.';
    return new ServiceUnavailableException(`File storage is not available, so the file could not be ${action === 'upload' ? 'uploaded' : action === 'download' ? 'opened' : 'deleted'}.${hint}`);
  }

  get localRoot() {
    return resolve(config.storage.uploadDir);
  }

  async put(key: string, body: Buffer, contentType: string): Promise<string> {
    if (this.s3) {
      try {
        await this.s3.send(
          new PutObjectCommand({
            Bucket: config.storage.bucket,
            Key: key,
            Body: body,
            ContentType: contentType,
            CacheControl: 'public, max-age=31536000, immutable',
          }),
        );
      } catch (err) {
        throw this.unavailable('upload', err);
      }
      return `${config.storage.publicUrl}/${key}`;
    }
    const path = join(this.localRoot, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
    return `${config.publicApiUrl}/uploads/${key}`;
  }

  /**
   * Private files (e.g. documents attached to applications). The bucket may be publicly readable,
   * so the bytes are encrypted before upload and only the API, after a permission check, decrypts them.
   */
  async putPrivate(key: string, body: Buffer): Promise<void> {
    const sealed = encryptBuffer(body);
    if (this.s3) {
      try {
        await this.s3.send(new PutObjectCommand({ Bucket: config.storage.bucket, Key: key, Body: sealed, ContentType: 'application/octet-stream', CacheControl: 'private, no-store' }));
      } catch (err) {
        throw this.unavailable('upload', err);
      }
      return;
    }
    const path = join(this.privateRoot, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, sealed);
  }

  async getPrivate(key: string): Promise<Buffer> {
    if (this.s3) {
      try {
        const res = await this.s3.send(new GetObjectCommand({ Bucket: config.storage.bucket, Key: key }));
        return decryptBuffer(Buffer.from(await res.Body!.transformToByteArray()));
      } catch (err) {
        throw this.unavailable('download', err);
      }
    }
    return decryptBuffer(await readFile(join(this.privateRoot, key)));
  }

  /** Local private files live outside the publicly served uploads folder. */
  get privateRoot() {
    return resolve(config.storage.uploadDir, '..', 'private-uploads');
  }

  async remove(key: string) {
    if (this.s3) {
      try {
        await this.s3.send(new DeleteObjectCommand({ Bucket: config.storage.bucket, Key: key }));
      } catch (err) {
        throw this.unavailable('delete', err);
      }
      return;
    }
    await rm(join(this.localRoot, key), { force: true });
  }
}
