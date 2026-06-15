import {
  CreateBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
  type _Object as S3Object,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import fs from 'fs';
import path from 'path';
import type { Readable } from 'stream';
import { getEnvNumber, getStorageConfig } from './config.js';
import { getAllFiles, runInBatches } from './utils.js';

export type OutpostS3Client = Pick<S3Client, 'send'>;

let cachedS3: S3Client | null = null;
let cachedClientKey = '';
let cachedBucket = '';
let bucketEnsured = false;
let ensureBucketPromise: Promise<void> | null = null;

export function isS3NotFoundError(err: unknown): boolean {
  const e = err as
    | {
        name?: string;
        code?: string;
        statusCode?: number;
        $metadata?: { httpStatusCode?: number };
      }
    | null
    | undefined;
  return (
    e?.name === 'NoSuchKey' ||
    e?.name === 'NoSuchBucket' ||
    e?.name === 'NotFound' ||
    e?.code === 'NoSuchKey' ||
    e?.code === 'NoSuchBucket' ||
    e?.code === 'NotFound' ||
    e?.statusCode === 404 ||
    e?.$metadata?.httpStatusCode === 404
  );
}

function getS3Client(): { s3: S3Client; bucket: string } {
  const cfg = getStorageConfig();
  const region = process.env.AWS_REGION || 'auto';
  const clientKey = `${cfg.endpoint}|${cfg.accessKeyId}|${cfg.secretAccessKey}|${region}`;

  if (!cachedS3 || cachedClientKey !== clientKey) {
    cachedS3 = new S3Client({
      region,
      endpoint: cfg.endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });
    cachedClientKey = clientKey;
    cachedBucket = cfg.bucket;
    bucketEnsured = false;
    ensureBucketPromise = null;
  } else if (cachedBucket !== cfg.bucket) {
    cachedBucket = cfg.bucket;
    bucketEnsured = false;
    ensureBucketPromise = null;
  }

  return { s3: cachedS3, bucket: cfg.bucket };
}

export async function ensureBucket(s3Override?: OutpostS3Client): Promise<void> {
  if (!s3Override && bucketEnsured) return;
  if (!s3Override && ensureBucketPromise) return ensureBucketPromise;

  const run = async () => {
    const { s3: defaultS3, bucket } = getS3Client();
    const s3 = s3Override ?? defaultS3;
    try {
      await s3.send(new HeadBucketCommand({ Bucket: bucket }));
      if (!s3Override) bucketEnsured = true;
    } catch (err: unknown) {
      if (isS3NotFoundError(err)) {
        console.log(`Bucket "${bucket}" does not exist. Creating it...`);
        await s3.send(new CreateBucketCommand({ Bucket: bucket }));
        if (!s3Override) bucketEnsured = true;
        console.log(`Bucket "${bucket}" created successfully.`);
      } else {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`Storage bucket check failed for "${bucket}": ${message}`);
      }
    }
  };

  if (s3Override) {
    await run();
    return;
  }

  ensureBucketPromise = run();

  try {
    await ensureBucketPromise;
  } catch (err) {
    ensureBucketPromise = null;
    throw err;
  }
}

function resetBucketCacheIfMissing(err: unknown, s3Override?: OutpostS3Client): void {
  if (s3Override) return;
  const e = err as { name?: string; code?: string } | null | undefined;
  if (e?.name === 'NoSuchBucket' || e?.code === 'NoSuchBucket') {
    bucketEnsured = false;
    ensureBucketPromise = null;
  }
}

async function withBucketCacheReset<T>(
  fn: () => Promise<T>,
  s3Override?: OutpostS3Client,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    resetBucketCacheIfMissing(err, s3Override);
    throw err;
  }
}

async function resolveS3(
  s3Override?: OutpostS3Client,
  shouldEnsure = true,
): Promise<{ s3: OutpostS3Client; bucket: string }> {
  if (!s3Override && shouldEnsure) {
    await ensureBucket();
  }
  const { s3: defaultS3, bucket } = getS3Client();
  return { s3: s3Override ?? defaultS3, bucket };
}

export async function uploadFile(
  fileName: string,
  localFilePath: string,
  s3Override?: OutpostS3Client,
): Promise<void> {
  const { s3, bucket } = await resolveS3(s3Override);
  const fileStream = fs.createReadStream(localFilePath);
  const normalizedKey = fileName.replace(/\\/g, '/');

  const upload = new Upload({
    client: s3 as S3Client,
    params: {
      Body: fileStream,
      Bucket: bucket,
      Key: normalizedKey,
    },
  });

  await withBucketCacheReset(() => upload.done(), s3Override);
  console.log(`Uploaded ${normalizedKey}`);
}

export interface S3ObjectMeta {
  ContentLength?: number;
  ETag?: string;
  LastModified?: Date;
}

export async function headObject(key: string, s3Override?: OutpostS3Client): Promise<S3ObjectMeta> {
  const { s3, bucket } = await resolveS3(s3Override);
  const res = await withBucketCacheReset(
    () =>
      s3.send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: key.replace(/\\/g, '/'),
        }),
      ),
    s3Override,
  );
  return {
    ...(res.ContentLength !== undefined ? { ContentLength: res.ContentLength } : {}),
    ...(res.ETag !== undefined ? { ETag: res.ETag } : {}),
    ...(res.LastModified !== undefined ? { LastModified: res.LastModified } : {}),
  };
}

export async function getObjectStream(
  key: string,
  s3Override?: OutpostS3Client,
): Promise<Readable> {
  const { s3, bucket } = await resolveS3(s3Override);
  const res = await withBucketCacheReset(
    () =>
      s3.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: key.replace(/\\/g, '/'),
        }),
      ),
    s3Override,
  );
  if (!res.Body) {
    throw new Error(`Empty response body for storage key ${key}`);
  }
  return res.Body as Readable;
}

export async function listAllObjects(
  prefix: string,
  s3Override?: OutpostS3Client,
): Promise<S3Object[]> {
  const { s3, bucket } = await resolveS3(s3Override, false);
  const normalizedPrefix = prefix.replace(/\\/g, '/');
  let continuationToken: string | undefined;
  const contents: S3Object[] = [];

  do {
    const res = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: normalizedPrefix,
        ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
      }),
    );
    if (res.Contents) {
      contents.push(...res.Contents);
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (continuationToken);

  return contents;
}

export async function uploadDirectory(
  folderPath: string,
  buildKey: (relativePath: string) => string,
  s3Override?: OutpostS3Client,
  filter?: (relativePath: string) => boolean,
): Promise<number> {
  const files = getAllFiles(folderPath)
    .map((file) => ({
      file,
      relativePath: path.relative(folderPath, file).split(path.sep).join('/'),
    }))
    .filter(({ relativePath }) => (filter ? filter(relativePath) : true));
  const concurrency = getEnvNumber('S3_BATCH_CONCURRENCY', 15);
  await runInBatches(files, concurrency, async ({ file, relativePath }) => {
    await uploadFile(buildKey(relativePath), file, s3Override);
  });
  return files.length;
}

export async function deleteS3Prefix(prefix: string, s3Override?: OutpostS3Client): Promise<void> {
  const { s3, bucket } = await resolveS3(s3Override, false);
  const objects = await listAllObjects(prefix, s3);
  const keys = objects.map((obj) => obj.Key).filter((key): key is string => Boolean(key));

  const batchSize = 1000;
  for (let i = 0; i < keys.length; i += batchSize) {
    const chunk = keys.slice(i, i + batchSize);
    await s3.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
      }),
    );
  }
}

export async function downloadS3Folder(
  prefix: string,
  targetBaseDir: string,
  s3Override?: OutpostS3Client,
): Promise<void> {
  const { s3, bucket } = await resolveS3(s3Override);
  const normalizedPrefix = prefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalizedPrefix) {
    throw new Error('Storage prefix must not be empty');
  }
  const contents = await listAllObjects(`${normalizedPrefix}/`, s3);

  const concurrency = getEnvNumber('S3_BATCH_CONCURRENCY', 15);
  const allowedRoot = path.resolve(targetBaseDir, normalizedPrefix);
  console.log(
    `Downloading ${contents.length} file(s) for ${prefix} (concurrency=${concurrency})...`,
  );

  await runInBatches(contents, concurrency, async ({ Key }) => {
    if (!Key || Key.endsWith('/')) {
      return;
    }

    const normalizedKey = Key.replace(/\\/g, '/');
    const finalOutputPath = path.resolve(targetBaseDir, normalizedKey);
    if (!finalOutputPath.startsWith(allowedRoot + path.sep)) {
      throw new Error(`Security exception: Path traversal detected in storage key ${Key}`);
    }

    const dirName = path.dirname(finalOutputPath);
    if (!fs.existsSync(dirName)) {
      fs.mkdirSync(dirName, { recursive: true });
    }

    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key }));
    const readStream = res.Body as Readable | undefined;
    if (!readStream) {
      throw new Error(`Empty response body for storage key ${Key}`);
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const outputFile = fs.createWriteStream(finalOutputPath);

      const cleanupAndReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        readStream.destroy();
        outputFile.destroy();
        reject(err);
      };

      readStream.on('error', (err) => {
        console.error(`S3 download stream error for ${Key}:`, err);
        cleanupAndReject(err);
      });

      outputFile.on('error', (err) => {
        console.error(`Write stream error for ${finalOutputPath}:`, err);
        cleanupAndReject(err);
      });

      outputFile.on('finish', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      readStream.pipe(outputFile);
    });
  });

  console.log(`Downloaded all files for ${prefix}`);
}
