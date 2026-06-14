import { S3 } from 'aws-sdk';
import fs from 'fs';
import 'dotenv/config';

const accessKeyId = process.env.ACCESS;
const secretAccessKey = process.env.SECRET;
const rawEndpoint = process.env.ENDPOINT;
const bucket = process.env.BUCKET || 'outpost';

if (!accessKeyId || !secretAccessKey || !rawEndpoint) {
  throw new Error('Missing required environment variables');
}

const isDocker = fs.existsSync('/.dockerenv') || process.env.IS_DOCKER === 'true';
const endpoint = isDocker
  ? rawEndpoint
      .replace('127.0.0.1', 'host.docker.internal')
      .replace('localhost', 'host.docker.internal')
  : rawEndpoint;

const s3 = new S3({
  accessKeyId,
  secretAccessKey,
  endpoint,
  s3ForcePathStyle: true,
  signatureVersion: 'v4',
});

let bucketEnsured = false;
export const ensureBucket = async () => {
  if (bucketEnsured) return;
  try {
    await s3.headBucket({ Bucket: bucket }).promise();
    bucketEnsured = true;
  } catch (err: any) {
    if (err.statusCode === 404 || err.code === 'NotFound' || err.code === 'NoSuchBucket') {
      try {
        console.log(`Bucket "${bucket}" does not exist. Creating it...`);
        await s3.createBucket({ Bucket: bucket }).promise();
        bucketEnsured = true;
        console.log(`Bucket "${bucket}" created successfully.`);
      } catch (createErr) {
        console.warn(`Could not auto-create bucket "${bucket}":`, createErr);
      }
    } else {
      console.warn(`headBucket check returned: ${err.message || err.code}`);
    }
  }
};

export const uploadFile = async (fileName: string, localFilePath: string) => {
  await ensureBucket();
  const fileContent = fs.readFileSync(localFilePath);
  const normalizedKey = fileName.replace(/\\/g, '/');
  const response = await s3
    .upload({
      Body: fileContent,
      Bucket: bucket,
      Key: normalizedKey,
    })
    .promise();

  console.log(`Uploaded ${normalizedKey}`);
  return response;
};
